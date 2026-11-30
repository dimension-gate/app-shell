import Foundation

struct BackgroundCallState: Decodable {
    let active: Bool
    let micOn: Bool
    let micEnabled: Bool
    let micLabel: String
    let avatar: String?
    let name: String
    var avatarColor: String? = nil
    var cameraId: String? = nil
    var labels: [String: String]? = nil

    private enum CodingKeys: String, CodingKey { case active, micOn, micEnabled, micLabel, avatar, name, avatarColor, cameraId, labels }
    private static let labelKeys: Set<String> = ["card", "restore", "expand", "self", "micOn", "micOff", "tooFrequent", "switching"]

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        active = try container.decode(Bool.self, forKey: .active)
        micOn = try container.decode(Bool.self, forKey: .micOn)
        micEnabled = try container.decode(Bool.self, forKey: .micEnabled)
        micLabel = try container.decode(String.self, forKey: .micLabel)
        avatar = try container.decodeIfPresent(String.self, forKey: .avatar)
        name = try container.decode(String.self, forKey: .name)
        avatarColor = try container.decodeIfPresent(String.self, forKey: .avatarColor)
        cameraId = try container.decodeIfPresent(String.self, forKey: .cameraId)
        labels = try container.decodeIfPresent([String: String].self, forKey: .labels)?.filter { Self.labelKeys.contains($0.key) }
    }

    var valid: Bool {
        guard name.unicodeScalars.count <= 128, micLabel.unicodeScalars.count <= 64 else { return false }
        if let cameraId, cameraId.isEmpty || cameraId.utf8.count > 256 { return false }
        if let avatarColor, avatarColor.range(of: "^#[0-9a-fA-F]{6}$", options: .regularExpression) == nil { return false }
        guard let avatar else { return true }
        return avatar.utf8.count <= 512 * 1024 && (avatar.hasPrefix("data:image/png;base64,") || avatar.hasPrefix("data:image/jpeg;base64,"))
    }
}

struct BackgroundCallPermission: Encodable {
    let status: String
    let denials = 0
    let platform = "ios"
    let kind = "pip"

    static func current(supported: Bool, enabled _: Bool) -> Self {
        // iOS has no runtime PiP permission; AVKit reports actual start failures.
        Self(status: supported ? "granted" : "unsupported")
    }
}

#if canImport(UIKit)
import AVFoundation
import AVKit
import ImageIO
import UIKit
import WebKit

/** AVKit owns dragging, stashing, closing and restoring this system window. */
@MainActor final class BackgroundCallCompanion: NSObject, AVPictureInPictureControllerDelegate {
    private weak var webview: WKWebView?
    private var state: BackgroundCallState?
    private var pip: AVPictureInPictureController?
    private var video: CompanionVideoView?
    private var stopping = false
    private var restoring = false
    private var restoreImage: UIImage?
    private var cameraImage: UIImage?
    private var backgroundObserver: NSObjectProtocol?
    private var foregroundObserver: NSObjectProtocol?
    private var activeObserver: NSObjectProtocol?
    private var cameraFrameObserver: NSObjectProtocol?
    private let event: (String, [String: String]) -> Void
    private let cameraFrameNotification = Notification.Name("appshell.backgroundCamera.frame")

    init(webview: WKWebView, event: @escaping (String, [String: String]) -> Void) {
        self.webview = webview
        self.event = event
        super.init()
        foregroundObserver = NotificationCenter.default.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in
                guard let self else { return }
                self.prepareRestoration()
                self.pip?.stopPictureInPicture()
            }
        }
        backgroundObserver = NotificationCenter.default.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in self?.captureRestorationImage() }
        }
        activeObserver = NotificationCenter.default.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in self?.pip?.stopPictureInPicture() }
        }
        cameraFrameObserver = NotificationCenter.default.addObserver(forName: cameraFrameNotification, object: nil, queue: .main) { [weak self] note in
            guard let id = note.userInfo?["id"] as? String else { return }
            let data = note.userInfo?["data"] as? Data
            Task { @MainActor [weak self] in self?.displayCamera(id: id, data: data) }
        }
    }

    deinit {
        if let foregroundObserver { NotificationCenter.default.removeObserver(foregroundObserver) }
        if let backgroundObserver { NotificationCenter.default.removeObserver(backgroundObserver) }
        if let activeObserver { NotificationCenter.default.removeObserver(activeObserver) }
        if let cameraFrameObserver { NotificationCenter.default.removeObserver(cameraFrameObserver) }
    }

    var permission: BackgroundCallPermission {
        .current(supported: AVPictureInPictureController.isPictureInPictureSupported(), enabled: true)
    }

    func request() async -> BackgroundCallPermission {
        guard AVPictureInPictureController.isPictureInPictureSupported() else { return permission }
        // Older clients may still call this command; prepare without opening PiP in the foreground.
        if let state, state.active { _ = update(state) }
        return permission
    }

    func update(_ next: BackgroundCallState) -> Bool {
        guard next.valid else { return false }
        if state?.cameraId != next.cameraId {
            cameraImage = nil
        }
        state = next
        guard next.active else { stop(); return true }
        guard !stopping, AVPictureInPictureController.isPictureInPictureSupported(), let webview, webview.window != nil else { return false }
        if pip == nil {
            let size = UIDevice.current.userInterfaceIdiom == .pad ? CGSize(width: 160, height: 120) : CGSize(width: 128, height: 96)
            let view = CompanionVideoView(frame: CGRect(origin: .zero, size: size))
            let controller = AVPictureInPictureVideoCallViewController()
            controller.preferredContentSize = size
            controller.view.addSubview(view)
            view.translatesAutoresizingMaskIntoConstraints = false
            NSLayoutConstraint.activate([
                view.leadingAnchor.constraint(equalTo: controller.view.leadingAnchor),
                view.trailingAnchor.constraint(equalTo: controller.view.trailingAnchor),
                view.topAnchor.constraint(equalTo: controller.view.topAnchor),
                view.bottomAnchor.constraint(equalTo: controller.view.bottomAnchor),
            ])
            // The existing backgroundCall WebView is the visible source and restore target.
            let source = AVPictureInPictureController.ContentSource(activeVideoCallSourceView: webview, contentViewController: controller)
            let picture = AVPictureInPictureController(contentSource: source)
            picture.delegate = self
            picture.canStartPictureInPictureAutomaticallyFromInline = true
            video = view
            pip = picture
            captureRestorationImage()
        }
        guard let pip else { return false }
        if !restoring && video?.display(next, camera: cameraImage) != true { return false }
        pip.canStartPictureInPictureAutomaticallyFromInline = true
        // AVKit starts when the app leaves the foreground; source readiness is not PiP activity.
        return true
    }

    func displayCamera(id: String, data: Data?) {
        guard let state, state.active, state.cameraId == id, !stopping else { return }
        cameraImage = data.flatMap { UIImage(data: $0) }
        if !restoring { _ = video?.display(state, camera: cameraImage) }
    }

    func waitUntilReady() async -> Bool {
        guard permission.status == "granted" else { return false }
        for _ in 0..<20 {
            guard let state, state.active else { return false }
            if update(state) { return true }
            try? await Task.sleep(nanoseconds: 100_000_000)
        }
        return false
    }

    func stop() {
        cameraImage = nil
        state = nil
        pip?.canStartPictureInPictureAutomaticallyFromInline = false
        if stopping { return }
        if let pip, pip.isPictureInPictureActive || pip.isPictureInPictureSuspended {
            stopping = true
            pip.stopPictureInPicture()
            return
        }
        releaseController()
    }

    private func releaseController() {
        cameraImage = nil
        pip?.contentSource = nil
        pip?.delegate = nil
        pip = nil
        video?.displayLayer.flushAndRemoveImage()
        video = nil
        stopping = false
        restoring = false
        restoreImage = nil
    }

    private func captureRestorationImage() {
        guard let webview, let picture = pip, !restoring else { return }
        let configuration = WKSnapshotConfiguration()
        configuration.snapshotWidth = NSNumber(value: webview.bounds.width)
        webview.takeSnapshot(with: configuration) { [weak self] image, _ in
            guard let self, self.pip === picture, !self.restoring else { return }
            if let image { self.restoreImage = image }
        }
    }

    private func prepareRestoration() {
        guard let pip, pip.isPictureInPictureActive || pip.isPictureInPictureSuspended,
            let restoreImage, video?.displayImage(restoreImage) == true else { return }
        restoring = true
        // AVKit expands its content on return; show the backgroundCall immediately, not an enlarged avatar.
    }

    nonisolated func pictureInPictureControllerDidStartPictureInPicture(_ pictureInPictureController: AVPictureInPictureController) {
        Task { @MainActor [weak self] in
            guard let self, pictureInPictureController === pip else { return }
            if state?.active != true || UIApplication.shared.applicationState == .active {
                pictureInPictureController.stopPictureInPicture()
            }
        }
    }

    nonisolated func pictureInPictureControllerDidStopPictureInPicture(_ pictureInPictureController: AVPictureInPictureController) {
        Task { @MainActor [weak self] in
            guard let self, pictureInPictureController === pip else { return }
            if stopping {
                let pending = state
                releaseController()
                if let pending, pending.active { _ = update(pending) }
            } else {
                restoring = false
                if let state, state.active { _ = update(state) }
            }
        }
    }

    nonisolated func pictureInPictureController(_ pictureInPictureController: AVPictureInPictureController,
        restoreUserInterfaceForPictureInPictureStopWithCompletionHandler completionHandler: @escaping (Bool) -> Void) {
        Task { @MainActor [weak self] in
            guard let self, pictureInPictureController === pip, webview?.window != nil else {
                completionHandler(false)
                return
            }
            prepareRestoration()
            event("action", ["action": "restore"])
            completionHandler(true)
        }
    }

    nonisolated func pictureInPictureController(_ pictureInPictureController: AVPictureInPictureController,
        failedToStartPictureInPictureWithError error: Error) {
        Task { @MainActor [weak self] in
            guard let self, pictureInPictureController === pip else { return }
            event("error", ["message": "Picture-in-picture failed to start:\(error.localizedDescription)"])
        }
    }
}

/** The backgroundCall's camera frames or avatar, with the same name and mic footer. */
@MainActor private final class CompanionVideoView: UIView {
    override class var layerClass: AnyClass { AVSampleBufferDisplayLayer.self }
    var displayLayer: AVSampleBufferDisplayLayer { layer as! AVSampleBufferDisplayLayer }

    func display(_ state: BackgroundCallState, camera: UIImage? = nil) -> Bool {
        let size = CGSize(width: 384, height: 288)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let image = UIGraphicsImageRenderer(size: size, format: format).image { context in
            UIColor(red: 237 / 255, green: 243 / 255, blue: 241 / 255, alpha: 1).setFill()
            context.fill(CGRect(origin: .zero, size: size))
            let paragraph = NSMutableParagraphStyle()
            paragraph.alignment = .center
            paragraph.lineBreakMode = .byTruncatingTail
            if let camera {
                let scale = max(size.width / camera.size.width, size.height / camera.size.height)
                let drawn = CGSize(width: camera.size.width * scale, height: camera.size.height * scale)
                camera.draw(in: CGRect(x: (size.width - drawn.width) / 2, y: (size.height - drawn.height) / 2, width: drawn.width, height: drawn.height))
            } else {
                let avatarRect = CGRect(x: 126, y: 60, width: 132, height: 132)
                UIColor.white.setFill()
                UIBezierPath(ovalIn: avatarRect.insetBy(dx: -9, dy: -9)).fill()
                let tint = UInt32((state.avatarColor ?? "#5b8def").dropFirst(), radix: 16) ?? 0x5b8def
                let red = CGFloat((tint >> 16) & 255) / 255
                let green = CGFloat((tint >> 8) & 255) / 255
                let blue = CGFloat(tint & 255) / 255
                context.cgContext.saveGState()
                UIBezierPath(ovalIn: avatarRect).addClip()
                if let avatar = Self.image(state.avatar) {
                    let scale = max(avatarRect.width / avatar.size.width, avatarRect.height / avatar.size.height)
                    let drawn = CGSize(width: avatar.size.width * scale, height: avatar.size.height * scale)
                    avatar.draw(in: CGRect(x: avatarRect.midX - drawn.width / 2, y: avatarRect.midY - drawn.height / 2, width: drawn.width, height: drawn.height))
                } else {
                    UIColor(red: 0.84 + red * 0.16, green: 0.84 + green * 0.16, blue: 0.84 + blue * 0.16, alpha: 1).setFill()
                    UIBezierPath(ovalIn: avatarRect).fill()
                    let name = state.name.trimmingCharacters(in: .whitespacesAndNewlines)
                    let initials = String(String.UnicodeScalarView(name.unicodeScalars.suffix(2)))
                    let font = UIFont.systemFont(ofSize: 48, weight: .semibold)
                    let textColor = UIColor(red: 27 / 255 * 0.4 + red * 0.6, green: 33 / 255 * 0.4 + green * 0.6, blue: 38 / 255 * 0.4 + blue * 0.6, alpha: 1)
                    ((initials.isEmpty ? "?" : initials) as NSString).draw(in: CGRect(x: 126, y: avatarRect.midY - font.lineHeight / 2, width: 132, height: font.lineHeight), withAttributes: [
                        .font: font, .foregroundColor: textColor, .paragraphStyle: paragraph,
                    ])
                }
                context.cgContext.restoreGState()
            }
            UIColor(red: 17 / 255, green: 24 / 255, blue: 39 / 255, alpha: 0.58).setFill()
            UIBezierPath(roundedRect: CGRect(x: 21, y: 195, width: 342, height: 72), cornerRadius: 18).fill()
            // AVKit owns PiP controls; this footer displays state without a fake touch target.
            let symbol = state.micOn ? "mic" : "mic.slash"
            let color = state.micOn ? UIColor.white : UIColor(red: 1, green: 122 / 255, blue: 122 / 255, alpha: 1)
            context.cgContext.saveGState()
            context.cgContext.setAlpha(state.micEnabled ? 1 : 0.5)
            UIImage(systemName: symbol)?.withTintColor(color, renderingMode: .alwaysOriginal).draw(in: CGRect(x: 39, y: 210, width: 42, height: 42))
            context.cgContext.restoreGState()
            let font = UIFont.systemFont(ofSize: 36)
            ((state.name.isEmpty ? (state.labels?["self"] ?? "You") : state.name) as NSString).draw(in: CGRect(x: 96, y: 231 - font.lineHeight / 2, width: 192, height: font.lineHeight), withAttributes: [
                .font: font, .foregroundColor: UIColor.white, .paragraphStyle: paragraph,
            ])
        }
        return displayImage(image)
    }

    func displayImage(_ source: UIImage) -> Bool {
        guard source.size.width > 0, source.size.height > 0, let cgImage = source.cgImage else { return false }
        let width = min(source.size.width, 1280)
        let size = CGSize(width: width, height: (width * source.size.height / source.size.width).rounded())
        var pixelBuffer: CVPixelBuffer?
        let attributes = [kCVPixelBufferCGImageCompatibilityKey: true, kCVPixelBufferCGBitmapContextCompatibilityKey: true,
            kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary
        guard CVPixelBufferCreate(kCFAllocatorDefault, Int(size.width), Int(size.height), kCVPixelFormatType_32BGRA, attributes, &pixelBuffer) == kCVReturnSuccess,
            let pixelBuffer else { return false }
        CVPixelBufferLockBaseAddress(pixelBuffer, [])
        defer { CVPixelBufferUnlockBaseAddress(pixelBuffer, []) }
        guard let drawing = CGContext(data: CVPixelBufferGetBaseAddress(pixelBuffer), width: Int(size.width), height: Int(size.height),
            bitsPerComponent: 8, bytesPerRow: CVPixelBufferGetBytesPerRow(pixelBuffer), space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue) else { return false }
        drawing.draw(cgImage, in: CGRect(origin: .zero, size: size))
        var description: CMVideoFormatDescription?
        guard CMVideoFormatDescriptionCreateForImageBuffer(allocator: kCFAllocatorDefault, imageBuffer: pixelBuffer, formatDescriptionOut: &description) == noErr,
            let description else { return false }
        var timing = CMSampleTimingInfo(duration: CMTime(value: 1, timescale: 30), presentationTimeStamp: CMClockGetTime(CMClockGetHostTimeClock()), decodeTimeStamp: .invalid)
        var sample: CMSampleBuffer?
        guard CMSampleBufferCreateReadyWithImageBuffer(allocator: kCFAllocatorDefault, imageBuffer: pixelBuffer,
            formatDescription: description, sampleTiming: &timing, sampleBufferOut: &sample) == noErr, let sample else { return false }
        if let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: true) as? [NSMutableDictionary] {
            attachments.first?[kCMSampleAttachmentKey_DisplayImmediately] = true
        }
        if displayLayer.status == .failed { displayLayer.flushAndRemoveImage() }
        displayLayer.videoGravity = .resizeAspect
        displayLayer.enqueue(sample)
        return true
    }

    static func image(_ source: String?) -> UIImage? {
        guard let source, source.hasPrefix("data:image/"), let separator = source.range(of: ";base64,"),
            let data = Data(base64Encoded: String(source[separator.upperBound...])), data.count <= 512 * 1024 else { return nil }
        guard let imageSource = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
            let image = CGImageSourceCreateThumbnailAtIndex(imageSource, 0, [
                kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: 512,
            ] as CFDictionary) else { return nil }
        return UIImage(cgImage: image)
    }
}
#endif
