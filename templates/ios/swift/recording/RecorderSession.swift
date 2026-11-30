import AVFAudio
import Foundation

/// 一次录音会话。所有方法只在插件的串行队列上调用；tap 回调在音频线程，只做转换后再派回队列。
final class RecorderSession: NativeRecordingEngine {
    let id: String
    let directory: URL
    private let sampleRate: Double
    private let chunkFrames: AVAudioFrameCount
    private let label: String
    private let startedAt: Date
    private let onChunk: ([String: Any]) -> Void
    private let queue = DispatchQueue(label: "cc.dimensiongate.appshell.native-recorder.session")

    private var engine = AVAudioEngine()
    private var storedState = "recording"
    private let targetFormat: AVAudioFormat
    private var pending = Data()
    private var pendingFrames: AVAudioFrameCount = 0
    /// 磁盘持续写不进去时最多保留 30 秒音频，避免无上限重试把进程撑爆。
    private var maxPendingFrames: AVAudioFrameCount { AVAudioFrameCount(self.sampleRate * 30) }
    /// 存储故障结束后不再自动重建引擎，交给恢复状态机收敛为 interrupted。
    private var storageFailed = false
    private var lastSeq = 0
    private var framesWritten: Int64 = 0
    private var interruptions = 0
    private var archive: AVAudioFile?
    private(set) var isRunning = false

    private init(id: String, directory: URL, sampleRate: Double, chunkMs: Int, label: String,
                 onChunk: @escaping ([String: Any]) -> Void) throws
    {
        self.id = id
        self.directory = directory
        self.sampleRate = sampleRate
        self.chunkFrames = AVAudioFrameCount(sampleRate * Double(chunkMs) / 1000)
        self.label = label
        self.startedAt = Date()
        self.onChunk = onChunk
        guard let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: sampleRate, channels: 1, interleaved: true)
        else { throw NSError(domain: "NativeRecorder", code: 3, userInfo: [NSLocalizedDescriptionKey: "bad target format"]) }
        self.targetFormat = format
        self.archive = try AVAudioFile(
            forWriting: directory.appendingPathComponent("recording.m4a"),
            settings: [
                AVFormatIDKey: kAudioFormatMPEG4AAC,
                AVSampleRateKey: sampleRate,
                AVNumberOfChannelsKey: 1,
                AVEncoderBitRateKey: sampleRate >= 24000 ? 64000 : 32000,
            ],
            commonFormat: .pcmFormatInt16, interleaved: true
        )
    }

    static func create(root: URL, sampleRate: Double, chunkMs: Int, label: String,
                       onChunk: @escaping ([String: Any]) -> Void) throws -> RecorderSession
    {
        let id = UUID().uuidString
        let directory = root.appendingPathComponent(id, isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        do {
            // 录音原件不进 iCloud 备份；数据保护到首次解锁后可读，锁屏时仍能写。
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            var mutable = root
            try? mutable.setResourceValues(values)
            try (directory as NSURL).setResourceValue(
                URLFileProtection.completeUntilFirstUserAuthentication, forKey: .fileProtectionKey
            )
            let session = try RecorderSession(id: id, directory: directory, sampleRate: sampleRate, chunkMs: chunkMs,
                                              label: label, onChunk: onChunk)
            try session.writeMeta(state: "recording")
            return session
        } catch {
            // 初始化失败时调用方不会清理，这里删掉刚建好的空目录，避免留下永久孤儿目录。
            try? FileManager.default.removeItem(at: directory)
            throw error
        }
    }

    /// 计数在会话队列上更新，读也经过它，避免和音频回调竞争。
    func describe() -> [String: Any] {
        self.queue.sync { self.snapshot() }
    }

    var lastSeqSnapshot: Int { self.queue.sync { self.lastSeq } }
    var capturedFrames: Int64 { self.queue.sync { self.framesWritten } }
    var isCapturing: Bool { self.isRunning && self.engine.isRunning }
    func ownsEngine(_ engine: AVAudioEngine) -> Bool { self.engine === engine }

    private func snapshot() -> [String: Any] {
        [
            "state": self.storedState,
            "sessionId": self.id,
            "lastSeq": self.lastSeq,
            "durationMs": Int(Double(self.framesWritten) / self.sampleRate * 1000),
            "sampleRate": Int(self.sampleRate),
            "interruptions": self.interruptions,
            "filePath": self.directory.appendingPathComponent("recording.m4a").path,
        ]
    }

    func startEngine() throws {
        guard !self.isRunning else { return }
        if self.storageFailed { throw NSError(domain: "NativeRecorder", code: 9, userInfo: [NSLocalizedDescriptionKey: "storage unavailable"]) }
        let input = self.engine.inputNode
        let inputFormat = input.outputFormat(forBus: 0)
        guard inputFormat.sampleRate > 0, inputFormat.channelCount > 0 else {
            throw NSError(domain: "NativeRecorder", code: 4, userInfo: [NSLocalizedDescriptionKey: "no audio input"])
        }
        guard let converter = AVAudioConverter(from: inputFormat, to: self.targetFormat) else {
            throw NSError(domain: "NativeRecorder", code: 8, userInfo: [NSLocalizedDescriptionKey: "unsupported input format"])
        }
        input.removeTap(onBus: 0)
        input.installTap(onBus: 0, bufferSize: 4096, format: inputFormat) { [weak self] buffer, _ in
            self?.convert(buffer, using: converter)
        }
        self.engine.prepare()
        try self.engine.start()
        self.isRunning = true
        self.queue.sync { try? self.writeMeta(state: "recording") }
    }

    func pauseEngine() {
        guard self.isRunning else { return }
        self.engine.inputNode.removeTap(onBus: 0)
        self.engine.stop()
        self.isRunning = false
        self.queue.sync {
            self.flush()
            try? self.writeMeta(state: "paused")
        }
    }

    func markInterrupted() {
        self.interruptions += 1
        if self.isRunning {
            self.engine.inputNode.removeTap(onBus: 0)
            self.engine.stop()
            self.isRunning = false
        }
        self.queue.sync {
            self.flush()
            try? self.writeMeta(state: "interrupted")
        }
    }

    func rebuildEngine() throws {
        if self.isRunning { self.pauseEngine() }
        self.engine = AVAudioEngine()
        try self.startEngine()
    }

    func finish() -> [String: Any] {
        self.pauseEngine()
        // AVAudioFile 释放时才写完 moov；置空让它析构，m4a 才能被播放器打开。
        self.queue.sync {
            self.flush()
            self.archive = nil
            try? self.writeMeta(state: "stopped")
        }
        let path = self.directory.appendingPathComponent("recording.m4a").path
        var summary = self.describe()
        summary["state"] = "stopped"
        summary["filePath"] = path
        return summary
    }

    // 音频线程 → 会话队列：转换成目标格式，凑满一段就落盘并推事件。
    private func convert(_ buffer: AVAudioPCMBuffer, using converter: AVAudioConverter) {
        let ratio = self.targetFormat.sampleRate / buffer.format.sampleRate
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 64
        guard let output = AVAudioPCMBuffer(pcmFormat: self.targetFormat, frameCapacity: capacity) else { return }
        var consumed = false
        var error: NSError?
        converter.convert(to: output, error: &error) { _, status in
            if consumed {
                status.pointee = .noDataNow
                return nil
            }
            consumed = true
            status.pointee = .haveData
            return buffer
        }
        guard error == nil, output.frameLength > 0, let samples = output.int16ChannelData else { return }
        let data = Data(bytes: samples[0], count: Int(output.frameLength) * 2)
        let frames = output.frameLength
        self.queue.async {
            try? self.archive?.write(from: output)
            self.framesWritten += Int64(frames)
            self.pending.append(data)
            self.pendingFrames += frames
            while self.pendingFrames >= self.chunkFrames {
                let bytes = Int(self.chunkFrames) * 2
                // 落盘失败时保留 pending，下一次缓冲连同新数据一起重试，seq 保持连续。
                guard self.publish(self.pending.prefix(bytes), frames: self.chunkFrames) else { break }
                self.pending.removeFirst(bytes)
                self.pendingFrames -= self.chunkFrames
            }
            // 连续 30 秒都写不进盘：丢掉积压并结束采集，状态记为 interrupted（存储故障）。
            if self.pendingFrames > self.maxPendingFrames { self.failForStorage() }
        }
    }

    private func flush() {
        guard self.pendingFrames > 0 else { return }
        // 写失败就保留 pending，下次 flush（或后续缓冲）再试，避免 seq 出现空洞卡死投递。
        guard self.publish(self.pending, frames: self.pendingFrames) else { return }
        self.pending.removeAll()
        self.pendingFrames = 0
    }

    /// 存储写不进去时的收尾：丢弃积压、停掉采集。这里已经在会话队列上，
    /// 不能调用 markInterrupted()（它会 queue.sync 回同一队列）。
    private func failForStorage() {
        self.pending.removeAll()
        self.pendingFrames = 0
        self.storageFailed = true
        if self.isRunning {
            self.engine.inputNode.removeTap(onBus: 0)
            self.engine.stop()
            self.isRunning = false
        }
        try? self.writeMeta(state: "interrupted")
    }

    private func publish(_ pcm: Data, frames: AVAudioFrameCount) -> Bool {
        let seq = self.lastSeq + 1
        let endFrames = self.framesWritten - Int64(self.pendingFrames) + Int64(frames)
        let durationMs = Int(Double(frames) / self.sampleRate * 1000)
        let startMs = Int(Double(endFrames - Int64(frames)) / self.sampleRate * 1000)
        let file = self.directory.appendingPathComponent(String(format: "chunk-%08d.pcm", seq))
        // 先落盘再推事件：Web 收不到（JS 被挂起）也能事后补拉。写失败时 seq 不前移，调用方保留数据重试。
        do { try pcm.write(to: file, options: .atomic) } catch { return false }
        self.lastSeq = seq
        try? self.writeMeta(state: self.storedState)
        self.onChunk([
            "sessionId": self.id, "seq": seq, "startMs": startMs, "durationMs": durationMs,
            "sampleRate": Int(self.sampleRate), "level": Self.level(pcm), "data": pcm.base64EncodedString(),
        ])
        return true
    }

    private func writeMeta(state: String) throws {
        self.storedState = state
        let meta: [String: Any] = [
            "sessionId": self.id, "label": self.label, "state": state, "lastSeq": self.lastSeq,
            "sampleRate": Int(self.sampleRate), "startedAt": ISO8601DateFormatter().string(from: self.startedAt),
            "durationMs": Int(Double(self.framesWritten) / self.sampleRate * 1000), "interruptions": self.interruptions,
        ]
        let data = try JSONSerialization.data(withJSONObject: meta)
        try data.write(to: self.directory.appendingPathComponent("session.json"), options: .atomic)
    }

    /// 峰值电平 0..1，给 Web 做「是否真在收音」的提示，不用解码 PCM。
    static func level(_ pcm: Data) -> Double {
        var peak: Int32 = 0
        pcm.withUnsafeBytes { raw in
            for sample in raw.bindMemory(to: Int16.self) { peak = max(peak, abs(Int32(sample))) }
        }
        return (Double(peak) / 32768 * 1000).rounded() / 1000
    }

    static func readChunks(directory: URL, after: Int, limit: Int) throws -> [String: Any] {
        let meta = try Self.meta(directory)
        let sampleRate = meta["sampleRate"] as? Int ?? 0
        var chunks: [[String: Any]] = []
        var seq = after + 1
        let lastSeq = meta["lastSeq"] as? Int ?? 0
        while seq <= lastSeq, chunks.count < limit {
            let file = directory.appendingPathComponent(String(format: "chunk-%08d.pcm", seq))
            if let pcm = try? Data(contentsOf: file) {
                chunks.append(["seq": seq, "sampleRate": sampleRate, "level": Self.level(pcm), "data": pcm.base64EncodedString()])
            }
            seq += 1
        }
        return ["sessionId": directory.lastPathComponent, "lastSeq": lastSeq, "chunks": chunks,
                "hasMore": seq <= lastSeq]
    }

    static func deleteChunks(directory: URL, upto: Int) throws -> Int {
        var removed = 0
        for name in try FileManager.default.contentsOfDirectory(atPath: directory.path)
            where name.hasPrefix("chunk-") && name.hasSuffix(".pcm")
        {
            if let seq = Int(name.dropFirst(6).dropLast(4)), seq <= upto {
                try FileManager.default.removeItem(at: directory.appendingPathComponent(name))
                removed += 1
            }
        }
        return removed
    }

    static func list(root: URL) -> [[String: Any]] {
        guard let names = try? FileManager.default.contentsOfDirectory(atPath: root.path) else { return [] }
        return names.compactMap { name in
            let directory = root.appendingPathComponent(name, isDirectory: true)
            guard var meta = try? Self.meta(directory) else { return nil }
            meta["filePath"] = directory.appendingPathComponent("recording.m4a").path
            return meta
        }
    }

    private static func meta(_ directory: URL) throws -> [String: Any] {
        let data = try Data(contentsOf: directory.appendingPathComponent("session.json"))
        guard let meta = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw NSError(domain: "NativeRecorder", code: 5, userInfo: [NSLocalizedDescriptionKey: "bad session.json"])
        }
        return meta
    }
}
