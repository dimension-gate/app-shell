import AVFoundation
import Capacitor
import UIKit
import WebKit

/// PiP background call controls. The page remains the media and signalling owner.
@objc(BackgroundCallPlugin)
final class BackgroundCallPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "BackgroundCallPlugin"
    let jsName = "BackgroundCall"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "permission", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "requestPermission", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openSettings", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setState", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
    ]

    @MainActor private var companion: BackgroundCallCompanion?
    private weak var hostWebView: WKWebView?

    override func load() {
        guard let webView = bridge?.webView else { return }
        hostWebView = webView
        Task { @MainActor [weak self, weak webView] in
            guard let self, let webView else { return }
            self.companion?.stop()
            self.companion = BackgroundCallCompanion(webview: webView) { [weak self] event, payload in
                self?.notifyListeners(event, data: payload)
            }
        }
    }

    private func decode<T: Decodable>(_ type: T.Type, _ call: CAPPluginCall, key: String) throws -> T {
        guard let object = call.getObject(key) else { throw URLError(.badURL) }
        return try JSONDecoder().decode(type, from: JSONSerialization.data(withJSONObject: object))
    }

    private func resolve<T: Encodable>(_ call: CAPPluginCall, _ value: T) {
        guard let data = try? JSONEncoder().encode(value),
              let object = try? JSONSerialization.jsonObject(with: data),
              let dictionary = object as? [String: Any] else {
            call.reject("Unable to encode native response")
            return
        }
        call.resolve(dictionary)
    }

    @objc func permission(_ call: CAPPluginCall) {
        Task { @MainActor in
            resolve(call, companion?.permission ?? .current(supported: false, enabled: false))
        }
    }

    @objc func requestPermission(_ call: CAPPluginCall) {
        Task { @MainActor in
            resolve(call, await companion?.request() ?? .current(supported: false, enabled: false))
        }
    }

    @objc func openSettings(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard let url = URL(string: UIApplication.openSettingsURLString), UIApplication.shared.canOpenURL(url) else {
                call.resolve(["opened": false])
                return
            }
            call.resolve(["opened": await UIApplication.shared.open(url, options: [:])])
        }
    }

    @objc func setState(_ call: CAPPluginCall) {
        guard let state = try? decode(BackgroundCallState.self, call, key: "state"), state.valid else {
            call.reject("Invalid background call state", "INVALID_ARGUMENT")
            return
        }
        Task { @MainActor in
            guard let companion else {
                call.reject("Background call is not ready", "BACKGROUND_CALL_UNAVAILABLE")
                return
            }
            if companion.update(state) {
                call.resolve(["ready": true])
            } else {
                call.reject("Background call is unavailable", "BACKGROUND_CALL_FAILED")
            }
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        Task { @MainActor in
            companion?.stop()
            call.resolve(["stopped": true])
        }
    }
}
