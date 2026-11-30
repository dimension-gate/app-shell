import AVFAudio
import Capacitor
import Foundation
import UIKit

/// 原生录音：采集、编码、落盘全在原生侧，锁屏 / 切后台不中断（需要 UIBackgroundModes=audio）。
///
/// WKWebView 进后台后 JS 可能被挂起，所以原生不依赖 Web 实时消费：
/// - 每 chunkMs 产出一段 16 位小端 PCM，先写进会话目录（spool），再在前台时以 `chunk` 事件推给 Web；
/// - Web 回到前台用 readChunks(afterSeq) 补拉漏掉的段，ack(uptoSeq) 之后原生才删除；
/// - 同时写一份完整的 AAC（.m4a）作为本地录音原件。
/// App 被杀后，会话目录还在：listSessions / readChunks / finalize 可以把它找回来。
@objc(NativeRecorderPlugin)
final class NativeRecorderPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "NativeRecorderPlugin"
    let jsName = "NativeRecorder"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pause", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "resume", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getStatus", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "readChunks", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "ack", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "listSessions", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "discard", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "listInputs", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setInput", returnType: CAPPluginReturnPromise),
    ]

    private let queue = DispatchQueue(label: "cc.dimensiongate.appshell.native-recorder")
    private var session: RecorderSession?
    private var recovery: NativeRecorderRecovery?
    private var watchdog: DispatchSourceTimer?
    private var pageActive = true
    private var observers: [NSObjectProtocol] = []

    override func load() {
        let center = NotificationCenter.default
        let audio = AVAudioSession.sharedInstance()
        self.observers = [
            center.addObserver(forName: AVAudioSession.interruptionNotification, object: audio, queue: nil) { [weak self] note in
                self?.queue.async { self?.handleInterruption(note) }
            },
            center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: audio, queue: nil) { [weak self] _ in
                self?.queue.async { self?.recovery?.recover("media-services-reset") }
            },
            center.addObserver(forName: AVAudioSession.routeChangeNotification, object: audio, queue: nil) { [weak self] note in
                self?.queue.async { self?.handleRouteChange(note) }
            },
            center.addObserver(forName: .AVAudioEngineConfigurationChange, object: nil, queue: nil) { [weak self] note in
                self?.queue.async {
                    guard let self, let engine = note.object as? AVAudioEngine,
                          self.session?.ownsEngine(engine) == true else { return }
                    self.recovery?.checkCapture()
                }
            },
            center.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: nil) { [weak self] _ in
                self?.queue.async { self?.pageActive = false }
            },
            center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: nil) { [weak self] _ in
                self?.queue.async { self?.pageActive = false }
            },
            center.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: nil) { [weak self] _ in
                self?.queue.async {
                    self?.pageActive = true
                    self?.recovery?.foreground()
                }
            },
        ]
    }

    deinit {
        self.watchdog?.cancel()
        self.observers.forEach { NotificationCenter.default.removeObserver($0) }
    }

    // MARK: - Web API

    @objc func start(_ call: CAPPluginCall) {
        guard let chunkMs = call.getInt("chunkMs"), (200 ... 5000).contains(chunkMs) else {
            call.reject("chunkMs must be 200..5000")
            return
        }
        guard let sampleRate = call.getInt("sampleRate"), [8000, 16000, 24000, 48000].contains(sampleRate) else {
            call.reject("sampleRate must be 8000, 16000, 24000 or 48000")
            return
        }
        let label = call.getString("label") ?? ""
        let inputId = call.getString("inputId")
        AVAudioApplication.requestRecordPermission { granted in
            guard granted else {
                call.reject("microphone permission denied", "PERMISSION_DENIED")
                return
            }
            self.queue.async {
                if self.session != nil {
                    call.reject("a recording is already active", "BUSY")
                    return
                }
                do {
                    // 先激活会话、选好输入，再建会话目录：输入无效时不留下空目录。
                    try Self.activateAudioSession()
                    try Self.applyInput(inputId)
                    let session = try RecorderSession.create(
                        root: Self.storageRoot(), sampleRate: Double(sampleRate), chunkMs: chunkMs, label: label
                    ) { [weak self] chunk in
                        self?.queue.async { self?.emit(chunk) }
                    }
                    do {
                        try session.startEngine()
                    } catch {
                        _ = session.finish()
                        try? FileManager.default.removeItem(at: session.directory)
                        throw error
                    }
                    self.session = session
                    self.recovery = NativeRecorderRecovery(engine: session, activate: Self.activateAudioSession) { [weak self] state, reason in
                        self?.notifyState(state, reason: reason)
                    }
                    let timer = DispatchSource.makeTimerSource(queue: self.queue)
                    timer.schedule(deadline: .now() + 1, repeating: 1)
                    timer.setEventHandler { [weak self] in self?.recovery?.checkCapture() }
                    self.watchdog = timer
                    timer.resume()
                    self.notifyState("recording", reason: "started")
                    call.resolve(session.describe())
                } catch {
                    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
                    call.reject("unable to start recording: \(error.localizedDescription)", "START_FAILED")
                }
            }
        }
    }

    @objc func pause(_ call: CAPPluginCall) {
        self.queue.async {
            guard let session = self.session else { return call.reject("no active recording", "IDLE") }
            self.recovery?.pause()
            call.resolve(session.describe())
        }
    }

    @objc func resume(_ call: CAPPluginCall) {
        self.queue.async {
            guard let session = self.session else { return call.reject("no active recording", "IDLE") }
            do {
                try self.recovery?.resume()
                call.resolve(session.describe())
            } catch {
                call.reject("unable to resume: \(error.localizedDescription)", "RESUME_FAILED")
            }
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        self.queue.async {
            guard let session = self.session else { return call.reject("no active recording", "IDLE") }
            self.watchdog?.cancel()
            self.watchdog = nil
            self.recovery = nil
            self.session = nil
            let summary = session.finish()
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            self.notifyState("idle", reason: "stopped")
            call.resolve(summary)
        }
    }

    @objc func getStatus(_ call: CAPPluginCall) {
        self.queue.async {
            var status = self.session?.describe() ?? ["state": "idle"]
            if let recovery = self.recovery {
                status["state"] = recovery.state
                status["reason"] = recovery.reason
            }
            status["microphone"] = Self.microphoneState()
            call.resolve(status)
        }
    }

    @objc func readChunks(_ call: CAPPluginCall) {
        guard let id = call.getString("sessionId"), let after = call.getInt("afterSeq"),
              let limit = call.getInt("limit"), (1 ... 120).contains(limit)
        else {
            call.reject("sessionId, afterSeq and limit (1..120) are required")
            return
        }
        self.queue.async {
            do {
                let directory = try Self.sessionDirectory(id)
                call.resolve(try RecorderSession.readChunks(directory: directory, after: after, limit: limit))
            } catch {
                call.reject(error.localizedDescription, "NOT_FOUND")
            }
        }
    }

    @objc func ack(_ call: CAPPluginCall) {
        guard let id = call.getString("sessionId"), let upto = call.getInt("uptoSeq") else {
            call.reject("sessionId and uptoSeq are required")
            return
        }
        self.queue.async {
            do {
                let removed = try RecorderSession.deleteChunks(directory: try Self.sessionDirectory(id), upto: upto)
                call.resolve(["removed": removed])
            } catch {
                call.reject(error.localizedDescription, "NOT_FOUND")
            }
        }
    }

    @objc func listSessions(_ call: CAPPluginCall) {
        self.queue.async {
            let active = self.session?.id
            let sessions = RecorderSession.list(root: Self.storageRoot()).map { info -> [String: Any] in
                var item = info
                item["active"] = (info["sessionId"] as? String) == active
                return item
            }
            call.resolve(["sessions": sessions])
        }
    }

    @objc func discard(_ call: CAPPluginCall) {
        guard let id = call.getString("sessionId") else { return call.reject("sessionId is required") }
        self.queue.async {
            if self.session?.id == id { return call.reject("stop the recording before discarding it", "BUSY") }
            do {
                try FileManager.default.removeItem(at: try Self.sessionDirectory(id))
                call.resolve()
            } catch {
                call.reject(error.localizedDescription, "NOT_FOUND")
            }
        }
    }

    // MARK: - 输入设备（内置 / 蓝牙 HFP / 有线 / USB）

    @objc func listInputs(_ call: CAPPluginCall) {
        self.queue.async {
            do {
                // availableInputs 需要已设置 playAndRecord 类别；不激活会话，不会打断别的 App。
                try AVAudioSession.sharedInstance().setCategory(.playAndRecord, mode: .default,
                                                                options: [.mixWithOthers, .allowBluetoothHFP, .defaultToSpeaker])
                call.resolve(["inputs": Self.inputs()])
            } catch {
                call.reject("unable to list inputs: \(error.localizedDescription)")
            }
        }
    }

    @objc func setInput(_ call: CAPPluginCall) {
        let inputId = call.getString("inputId")
        self.queue.async {
            guard let session = self.session else { return call.reject("no active recording", "IDLE") }
            do {
                try Self.applyInput(inputId)
                // 换了输入，硬件格式可能跟着变（蓝牙 HFP 常见 16k/8k），重建采集与转换器。
                if session.isRunning { self.recovery?.recover("input-changed") }
                guard self.recovery?.state != "interrupted" else {
                    return call.reject("unable to restart input", "INPUT_FAILED")
                }
                call.resolve(["inputs": Self.inputs()])
            } catch {
                call.reject("unable to switch input: \(error.localizedDescription)", "INPUT_FAILED")
            }
        }
    }

    static func inputType(_ port: AVAudioSession.Port) -> String {
        switch port {
        case .builtInMic: "builtin"
        case .bluetoothHFP, .bluetoothLE: "bluetooth"
        case .headsetMic: "wired"
        case .usbAudio: "usb"
        default: "other"
        }
    }

    static func inputs() -> [[String: Any]] {
        let audio = AVAudioSession.sharedInstance()
        let active = Set(audio.currentRoute.inputs.map(\.uid))
        return (audio.availableInputs ?? []).map { port in
            ["id": port.uid, "type": Self.inputType(port.portType), "name": port.portName, "active": active.contains(port.uid)]
        }
    }

    /// nil 表示交还系统默认路由。
    static func applyInput(_ inputId: String?) throws {
        let audio = AVAudioSession.sharedInstance()
        guard let inputId else {
            try audio.setPreferredInput(nil)
            return
        }
        guard let port = audio.availableInputs?.first(where: { $0.uid == inputId }) else {
            throw NSError(domain: "NativeRecorder", code: 6, userInfo: [NSLocalizedDescriptionKey: "unknown input \(inputId)"])
        }
        try audio.setPreferredInput(port)
    }

    // MARK: - 系统事件

    private func handleInterruption(_ note: Notification) {
        guard let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
              let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
        switch type {
        case .began:
            self.recovery?.interruptionBegan(
                wasSuspended: note.userInfo?[AVAudioSessionInterruptionWasSuspendedKey] as? Bool ?? false
            )
        case .ended:
            let options = AVAudioSession.InterruptionOptions(
                rawValue: note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
            )
            self.recovery?.interruptionEnded(shouldResume: options.contains(.shouldResume))
        @unknown default:
            break
        }
    }

    private func handleRouteChange(_ note: Notification) {
        // 设备增减时把新的输入列表推给 Web，界面据此刷新选择器。
        self.notifyListeners("inputs", data: ["inputs": Self.inputs()])
        // 换耳机 / 拔耳机后输入格式可能变化，重建 tap，采样率转换器跟着重配。
        guard let raw = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
              let reason = AVAudioSession.RouteChangeReason(rawValue: raw),
              [.newDeviceAvailable, .oldDeviceUnavailable, .override].contains(reason)
        else { return }
        self.recovery?.recover("route-changed")
    }

    // MARK: - 事件

    private func emit(_ chunk: [String: Any]) {
        // PCM is already on disk. Do not enqueue base64 messages into a suspended WKWebView.
        guard self.pageActive else { return }
        self.notifyListeners("chunk", data: chunk)
    }

    private func notifyState(_ state: String, reason: String) {
        var data: [String: Any] = ["state": state, "reason": reason]
        if let session = self.session { data["sessionId"] = session.id; data["lastSeq"] = session.lastSeqSnapshot }
        self.notifyListeners("state", data: data)
    }

    // MARK: - 工具

    static func activateAudioSession() throws {
        let audio = AVAudioSession.sharedInstance()
        // playAndRecord + mixWithOthers：不打断用户正在放的音乐，也不被其他 App 的播放顶掉。
        try audio.setCategory(.playAndRecord, mode: .default,
                              options: [.mixWithOthers, .allowBluetoothHFP, .defaultToSpeaker])
        try audio.setActive(true)
    }

    static func microphoneState() -> String {
        switch AVAudioApplication.shared.recordPermission {
        case .granted: "granted"
        case .undetermined: "prompt"
        case .denied: "denied"
        @unknown default: "unknown"
        }
    }

    static func storageRoot() -> URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return base.appendingPathComponent("appshell-recordings", isDirectory: true)
    }

    static func sessionDirectory(_ id: String) throws -> URL {
        guard UUID(uuidString: id) != nil else {
            throw NSError(domain: "NativeRecorder", code: 1, userInfo: [NSLocalizedDescriptionKey: "invalid sessionId"])
        }
        let directory = Self.storageRoot().appendingPathComponent(id, isDirectory: true)
        guard FileManager.default.fileExists(atPath: directory.path) else {
            throw NSError(domain: "NativeRecorder", code: 2, userInfo: [NSLocalizedDescriptionKey: "unknown session \(id)"])
        }
        return directory
    }
}
