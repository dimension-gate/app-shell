import AVFoundation
import Capacitor
import MediaPlayer

/// 音频播放（与 Android 的 AudioPlayer 同名同语义）。iOS 用 AVPlayer + AVAudioSession(.playback)，
/// 生成工程时已把 audio 加进 UIBackgroundModes。
/// load / play / pause / seek / stop / setVolume / getStatus，事件 status = 同一状态对象（额外带 id）。
@objc(AudioPlayerPlugin)
final class AudioPlayerPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "AudioPlayerPlugin"
    let jsName = "AudioPlayer"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "load", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "play", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pause", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "seek", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setVolume", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getStatus", returnType: CAPPluginReturnPromise),
    ]

    private static let maxInstances = 4

    private final class AudioInstance {
        let id: String
        let player: AVPlayer
        let item: AVPlayerItem
        let loop: Bool
        var state: String
        var error: String?

        init(id: String, player: AVPlayer, item: AVPlayerItem, loop: Bool) {
            self.id = id
            self.player = player
            self.item = item
            self.loop = loop
            self.state = "loading"
        }
    }

    private var instances: [String: AudioInstance] = [:]
    private var timeObservers: [String: Any] = [:]
    private var endObservers: [String: NSObjectProtocol] = [:]

    @objc func load(_ call: CAPPluginCall) {
        guard let raw = call.getString("url"), raw.utf8.count <= 4096,
              let url = URL(string: raw), url.scheme?.lowercased() == "https", url.host != nil else {
            call.reject("url must be an https URL", "INVALID_ARGUMENT")
            return
        }
        var headers: [String: String] = [:]
        if let rawHeaders = call.getObject("headers") {
            for (key, value) in rawHeaders {
                guard let value = value as? String else {
                    call.reject("headers values must be strings", "INVALID_ARGUMENT")
                    return
                }
                headers[key] = value
            }
        }
        let autoplay = call.getBool("autoplay") ?? false
        let loop = call.getBool("loop") ?? false

        DispatchQueue.main.async {
            guard self.instances.count < Self.maxInstances else {
                call.reject("at most \(Self.maxInstances) audio instances", "INVALID_ARGUMENT")
                return
            }
            self.activateSession()
            // AVURLAssetHTTPHeaderFieldsKey 是 AVFoundation 的运行时键，用于给请求附加自定义头。
            let asset: AVURLAsset = headers.isEmpty
                ? AVURLAsset(url: url)
                : AVURLAsset(url: url, options: ["AVURLAssetHTTPHeaderFieldsKey": headers])
            let item = AVPlayerItem(asset: asset)
            let player = AVPlayer(playerItem: item)
            let id = UUID().uuidString
            let instance = AudioInstance(id: id, player: player, item: item, loop: loop)
            self.instances[id] = instance
            self.observe(id, instance: instance)
            self.updateNowPlaying(instance)
            if autoplay { self.start(id) }
            call.resolve(["id": id])
        }
    }

    @objc func play(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let instance = self.instance(call) else { return }
            self.activateSession()
            self.start(instance.id)
            self.updateNowPlaying(instance)
            call.resolve(["ok": true])
        }
    }

    @objc func pause(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let instance = self.instance(call) else { return }
            instance.player.pause()
            if instance.state != "ended" { instance.state = "paused" }
            self.emit(instance.id)
            self.updateNowPlaying(instance)
            call.resolve(["ok": true])
        }
    }

    @objc func seek(_ call: CAPPluginCall) {
        guard let position = call.getDouble("positionMs"), position.isFinite, position >= 0 else {
            call.reject("positionMs must be a non-negative number", "INVALID_ARGUMENT")
            return
        }
        DispatchQueue.main.async {
            guard let instance = self.instance(call) else { return }
            instance.player.seek(to: CMTime(seconds: position / 1000, preferredTimescale: 600))
            if instance.state == "ended" { instance.state = "paused" }
            self.emit(instance.id)
            self.updateNowPlaying(instance)
            call.resolve(["ok": true])
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let instance = self.instance(call) else { return }
            instance.player.pause()
            instance.player.seek(to: .zero)
            instance.state = "idle"
            instance.error = nil
            self.emit(instance.id)
            self.updateNowPlaying(instance)
            call.resolve(["ok": true])
        }
    }

    @objc func setVolume(_ call: CAPPluginCall) {
        guard let volume = call.getDouble("volume"), volume.isFinite, (0...1).contains(volume) else {
            call.reject("volume must be between 0 and 1", "INVALID_ARGUMENT")
            return
        }
        DispatchQueue.main.async {
            guard let instance = self.instance(call) else { return }
            instance.player.volume = Float(volume)
            call.resolve(["ok": true])
        }
    }

    @objc func getStatus(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let instance = self.instance(call) else { return }
            self.refresh(instance)
            call.resolve(self.payload(instance))
        }
    }

    // MARK: - Helpers

    private func instance(_ call: CAPPluginCall) -> AudioInstance? {
        guard let id = call.getString("id"), let instance = self.instances[id] else {
            call.reject("unknown audio id", "INVALID_ARGUMENT")
            return nil
        }
        return instance
    }

    private func start(_ id: String) {
        guard let instance = self.instances[id] else { return }
        instance.error = nil
        instance.player.play()
        instance.state = "playing"
        self.emit(id)
    }

    private func observe(_ id: String, instance: AudioInstance) {
        self.timeObservers[id] = instance.player.addPeriodicTimeObserver(
            forInterval: CMTime(seconds: 0.5, preferredTimescale: 600), queue: .main
        ) { [weak self] _ in
            self?.tick(id)
        }
        self.endObservers[id] = NotificationCenter.default.addObserver(
            forName: .AVPlayerItemDidPlayToEndTime, object: instance.item, queue: .main
        ) { [weak self] _ in
            self?.ended(id)
        }
    }

    private func tick(_ id: String) {
        guard let instance = self.instances[id] else { return }
        let previous = instance.state
        self.refresh(instance)
        if instance.state != previous || instance.state == "playing" {
            self.emit(id)
        }
    }

    private func refresh(_ instance: AudioInstance) {
        let item = instance.item
        if item.status == .failed {
            instance.state = "error"
            instance.error = item.error?.localizedDescription ?? "playback failed"
            return
        }
        guard item.status == .readyToPlay else { return }
        if instance.state == "loading" { instance.state = "idle" }
        if instance.player.timeControlStatus == .playing, instance.state != "ended" {
            instance.state = "playing"
        } else if instance.player.timeControlStatus == .paused, instance.state == "playing" {
            instance.state = "paused"
        }
    }

    private func ended(_ id: String) {
        guard let instance = self.instances[id] else { return }
        if instance.loop {
            instance.player.seek(to: .zero)
            instance.player.play()
            instance.state = "playing"
        } else {
            instance.player.pause()
            instance.state = "ended"
        }
        self.emit(id)
        self.updateNowPlaying(instance)
    }

    private func emit(_ id: String) {
        guard let instance = self.instances[id], self.hasListeners("status") else { return }
        var data = self.payload(instance)
        data["id"] = id
        self.notifyListeners("status", data: data)
    }

    private func payload(_ instance: AudioInstance) -> [String: Any] {
        var data: [String: Any] = [
            "state": instance.state,
            "positionMs": Self.positionMs(instance.player),
            "durationMs": Self.durationMs(instance.item, player: instance.player),
        ]
        if let error = instance.error { data["error"] = error }
        return data
    }

    private static func positionMs(_ player: AVPlayer) -> Double {
        let seconds = player.currentTime().seconds
        return seconds.isFinite && seconds >= 0 ? seconds * 1000 : 0
    }

    private static func durationMs(_ item: AVPlayerItem, player: AVPlayer) -> Double {
        let seconds = item.duration.seconds
        if seconds.isFinite && seconds > 0 { return seconds * 1000 }
        let current = player.currentItem?.duration.seconds ?? 0
        return current.isFinite && current > 0 ? current * 1000 : 0
    }

    private func activateSession() {
        let session = AVAudioSession.sharedInstance()
        try? session.setCategory(.playback, mode: .default, options: [])
        try? session.setActive(true)
    }

    private func updateNowPlaying(_ instance: AudioInstance) {
        var info: [String: Any] = [:]
        if let asset = instance.item.asset as? AVURLAsset {
            info[MPMediaItemPropertyTitle] = asset.url.lastPathComponent
        }
        info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = instance.player.currentTime().seconds
        info[MPNowPlayingInfoPropertyPlaybackRate] = instance.player.timeControlStatus == .playing ? 1.0 : 0.0
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
    }
}
