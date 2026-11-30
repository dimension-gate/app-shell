import AVFoundation
import Capacitor
import WebKit

/// Web-facing adapter for BackgroundCamera. Frames are bounded JPEG data URLs;
/// the application decides whether and where to upload them.
@objc(BackgroundCameraPlugin)
final class BackgroundCameraPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "BackgroundCameraPlugin"
    let jsName = "BackgroundCamera"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "devices", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
    ]

    private var camera: BackgroundCamera?
    private weak var hostWebView: WKWebView?
    private var framePending = false
    private var latestFrame: (id: String, data: Data?, paused: Bool)?
    private let frameNotification = Notification.Name("appshell.backgroundCamera.frame")

    override func load() {
        hostWebView = bridge?.webView
        camera = BackgroundCamera { [weak self] id, data, paused in
            guard let self else { return }
            var info: [AnyHashable: Any] = ["id": id, "paused": paused]
            if let data { info["data"] = data }
            NotificationCenter.default.post(name: self.frameNotification, object: nil, userInfo: info)
            self.enqueueFrame(id: id, data: data, paused: paused)
        }
    }

    @objc func devices(_ call: CAPPluginCall) {
        guard let data = try? JSONEncoder().encode(BackgroundCamera.list()),
              let value = try? JSONSerialization.jsonObject(with: data) else {
            call.reject("Unable to encode camera list")
            return
        }
        call.resolve(["devices": value])
    }

    @objc func start(_ call: CAPPluginCall) {
        guard let object = call.getObject("request"),
              let data = try? JSONSerialization.data(withJSONObject: object),
              let request = try? JSONDecoder().decode(BackgroundCameraRequest.self, from: data), request.valid else {
            call.reject("Invalid camera request", "INVALID_ARGUMENT")
            return
        }
        Task { @MainActor in
            do {
                guard let camera else { return call.reject("Background camera is not ready") }
                let raw = hostWebView?.window?.windowScene?.interfaceOrientation.rawValue ?? 1
                try await camera.start(request, orientation: AVCaptureVideoOrientation(rawValue: raw) ?? .portrait)
                call.resolve(["active": true])
            } catch {
                call.reject(error.localizedDescription, "BACKGROUND_CAMERA_FAILED")
            }
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), !id.isEmpty else {
            call.reject("Invalid camera id", "INVALID_ARGUMENT")
            return
        }
        Task { @MainActor in
            await camera?.stop(id)
            call.resolve(["active": false])
        }
    }

    private func enqueueFrame(id: String, data: Data?, paused: Bool) {
        latestFrame = (id, data, paused)
        drainFrame()
    }

    private func drainFrame() {
        guard !framePending, let frame = latestFrame else { return }
        latestFrame = nil
        framePending = true
        let image: Any = frame.data.map { "data:image/jpeg;base64," + $0.base64EncodedString() } ?? NSNull()
        hostWebView?.callAsyncJavaScript(
            "window.__appshellNativeCameraFrame__?.(id, image, paused)",
            arguments: ["id": frame.id, "image": image, "paused": frame.paused],
            in: nil,
            in: .page
        ) { [weak self] _ in
            guard let self else { return }
            self.framePending = false
            self.drainFrame()
        }
        if hostWebView == nil { framePending = false }
    }
}
