import Foundation

struct BackgroundCameraRequest: Decodable {
    let id: String
    let deviceId: String?
    var valid: Bool { !id.isEmpty && id.utf8.count <= 256 && (deviceId?.utf8.count ?? 0) <= 256 }
}
struct BackgroundCameraId: Decodable { let id: String }
struct BackgroundCameraDevice: Encodable { let id: String; let name: String }

func backgroundCameraFrameExpired(interrupted: Bool, lastFrameAt: TimeInterval, now: TimeInterval) -> Bool {
    !interrupted && now - lastFrameAt > 3
}

/** One scheduled consumer and one latest frame, even when the UI queue is blocked. */
final class CameraFrameMailbox<Frame>: @unchecked Sendable {
    private let lock = NSLock()
    private var latest: Frame?
    private var scheduled = false

    func offer(_ frame: Frame) -> Bool {
        lock.lock(); defer { lock.unlock() }
        latest = frame
        guard !scheduled else { return false }
        scheduled = true
        return true
    }
    func take() -> Frame? {
        lock.lock(); defer { lock.unlock() }
        let frame = latest
        latest = nil; scheduled = false
        return frame
    }
    func clear() {
        lock.lock(); defer { lock.unlock() }
        latest = nil
    }
}

#if canImport(UIKit)
import AVFoundation
import CoreImage
import ImageIO

/** One camera owner for backgroundCall publishing and AVKit PiP, including background capture. */
// Capture/session state is confined to queue; only the immutable callback crosses to MainActor.
final class BackgroundCamera: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate, @unchecked Sendable {
    private let session = AVCaptureSession()
    private let queue = DispatchQueue(label: "appshell.background.camera")
    private let context = CIContext(options: [.cacheIntermediates: false])
    private let frames = CameraFrameMailbox<(String, Data)>()
    private var sourceId: String?
    private var desiredId: String?
    private var lastFrame = 0.0
    private var interruption: NSObjectProtocol?
    private var interruptionEnded: NSObjectProtocol?
    private var interrupted = false
    private var failure: NSObjectProtocol?
    private var watchdog: DispatchSourceTimer?
    private var lastFrameAt = 0.0
    private let onFrame: @MainActor (String, Data?, Bool) -> Void

    static var supported: Bool {
        if #available(iOS 16.0, *) { return AVCaptureSession().isMultitaskingCameraAccessSupported }
        return false
    }
    private static var devices: [AVCaptureDevice] {
        AVCaptureDevice.DiscoverySession(deviceTypes: [.builtInWideAngleCamera, .builtInUltraWideCamera], mediaType: .video, position: .unspecified).devices
    }
    static func list() -> [BackgroundCameraDevice] {
        guard supported else { return [] }
        return devices.map { .init(id: $0.uniqueID, name: $0.localizedName) }
    }
    init(onFrame: @escaping @MainActor (String, Data?, Bool) -> Void) {
        self.onFrame = onFrame
        super.init()
        interruption = NotificationCenter.default.addObserver(forName: AVCaptureSession.wasInterruptedNotification, object: session, queue: nil) { [weak self] _ in
            guard let self else { return }
            self.queue.async {
                guard self.session.isInterrupted, let id = self.sourceId else { return }
                self.interrupted = true
                // AVKit stashing temporarily interrupts camera access; keep the user's camera on.
                DispatchQueue.main.async { self.onFrame(id, nil, true) }
            }
        }
        interruptionEnded = NotificationCenter.default.addObserver(forName: AVCaptureSession.interruptionEndedNotification, object: session, queue: nil) { [weak self] _ in
            guard let self else { return }
            self.queue.async {
                guard !self.session.isInterrupted, let id = self.sourceId, self.desiredId == id else { return }
                self.lastFrameAt = ProcessInfo.processInfo.systemUptime
                self.interrupted = false
                if !self.session.isRunning { self.session.startRunning() }
            }
        }
        failure = NotificationCenter.default.addObserver(forName: AVCaptureSession.runtimeErrorNotification, object: session, queue: nil) { [weak self] _ in
            guard let self else { return }
            self.queue.async { if let id = self.sourceId { self.finish(id) } }
        }
    }
    deinit {
        if let interruption { NotificationCenter.default.removeObserver(interruption) }
        if let interruptionEnded { NotificationCenter.default.removeObserver(interruptionEnded) }
        if let failure { NotificationCenter.default.removeObserver(failure) }
        watchdog?.cancel()
        session.stopRunning()
    }
    func start(_ request: BackgroundCameraRequest, orientation: AVCaptureVideoOrientation) async throws {
        guard request.valid, Self.supported else { throw CameraError.unsupported }
        await withCheckedContinuation { continuation in
            queue.async { self.desiredId = request.id; continuation.resume() }
        }
        var authorized = AVCaptureDevice.authorizationStatus(for: .video) == .authorized
        if AVCaptureDevice.authorizationStatus(for: .video) == .notDetermined { authorized = await AVCaptureDevice.requestAccess(for: .video) }
        guard authorized else { throw CameraError.denied }
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            queue.async { [self] in
                do {
                    guard self.desiredId == request.id else { throw CancellationError() }
                    guard #available(iOS 16.0, *), self.session.isMultitaskingCameraAccessSupported else { throw CameraError.unsupported }
                    let device = request.deviceId.flatMap { id in Self.devices.first { $0.uniqueID == id } }
                        ?? (request.deviceId == nil ? Self.devices.first { $0.position == .front } ?? Self.devices.first : nil)
                    guard let device else { throw CameraError.unavailable }
                    let input = try AVCaptureDeviceInput(device: device)
                    self.session.beginConfiguration()
                    let old = self.session.inputs
                    old.forEach { self.session.removeInput($0) }
                    guard self.session.canAddInput(input) else {
                        old.forEach { self.session.addInput($0) }; self.session.commitConfiguration()
                        throw CameraError.unavailable
                    }
                    self.session.addInput(input)
                    self.session.automaticallyConfiguresApplicationAudioSession = false
                    if self.session.canSetSessionPreset(.hd1280x720) { self.session.sessionPreset = .hd1280x720 }
                    if self.session.outputs.isEmpty {
                        let output = AVCaptureVideoDataOutput()
                        output.alwaysDiscardsLateVideoFrames = true
                        output.setSampleBufferDelegate(self, queue: self.queue)
                        guard self.session.canAddOutput(output) else {
                            self.session.removeInput(input); old.forEach { self.session.addInput($0) }
                            self.session.commitConfiguration(); throw CameraError.unavailable
                        }
                        self.session.addOutput(output)
                    }
                    self.session.outputs.first?.connection(with: .video)?.videoOrientation = orientation
                    self.session.isMultitaskingCameraAccessEnabled = true
                    self.session.commitConfiguration()
                    self.sourceId = request.id; self.lastFrame = 0
                    self.interrupted = self.session.isInterrupted
                    self.lastFrameAt = ProcessInfo.processInfo.systemUptime
                    if self.watchdog == nil {
                        let timer = DispatchSource.makeTimerSource(queue: self.queue)
                        timer.schedule(deadline: .now() + 1, repeating: 1)
                        timer.setEventHandler { [weak self] in
                            guard let self, let id = self.sourceId else { return }
                            if backgroundCameraFrameExpired(interrupted: self.interrupted || self.session.isInterrupted, lastFrameAt: self.lastFrameAt, now: ProcessInfo.processInfo.systemUptime) { self.finish(id) }
                        }
                        self.watchdog = timer; timer.resume()
                    }
                    if !self.session.isRunning { self.session.startRunning() }
                    continuation.resume()
                } catch { continuation.resume(throwing: error) }
            }
        }
    }
    func stop(_ id: String) async {
        await withCheckedContinuation { continuation in
            queue.async {
                if self.desiredId == id { self.desiredId = nil }
                if self.sourceId == id { self.finish(id) }
                continuation.resume()
            }
        }
    }
    private func finish(_ id: String) {
        sourceId = nil
        frames.clear()
        interrupted = false
        watchdog?.cancel(); watchdog = nil
        if desiredId == id { desiredId = nil }
        session.stopRunning()
        DispatchQueue.main.async { self.onFrame(id, nil, false) }
    }
    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        guard let id = sourceId, let buffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        let time = CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(sampleBuffer))
        // ponytail: bounded 720p/15fps JPEG bridge; use native RTC textures if profiling requires more.
        guard time - lastFrame >= 1.0 / 15 else { return }
        lastFrame = time
        guard let data = context.jpegRepresentation(of: CIImage(cvPixelBuffer: buffer), colorSpace: CGColorSpaceCreateDeviceRGB(), options: [CIImageRepresentationOption(rawValue: kCGImageDestinationLossyCompressionQuality as String): 0.75]) else { return }
        lastFrameAt = ProcessInfo.processInfo.systemUptime
        interrupted = false
        guard frames.offer((id, data)) else { return }
        DispatchQueue.main.async { [weak self] in
            guard let self, let (id, data) = self.frames.take() else { return }
            self.onFrame(id, data, false)
        }
    }
    private enum CameraError: LocalizedError {
        case unsupported, denied, unavailable
        var errorDescription: String? {
            switch self {
            case .unsupported: "Background camera is unsupported on this device"
            case .denied: "Camera permission was denied"
            case .unavailable: "The selected camera is unavailable"
            }
        }
    }
}
#endif
