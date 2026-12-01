import Capacitor
import UIKit

/// 剪贴板（与 Android 的 Clipboard 同名同语义）。
/// writeText({ text }) / readText() / writeImage({ data, mime }) / readImage()
/// iOS 的 UIPasteboard 统一存图片对象，读回时按 PNG 返回；写入时的 mime 仅作为校验提示。
@objc(ClipboardPlugin)
final class ClipboardPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "ClipboardPlugin"
    let jsName = "Clipboard"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "writeText", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "readText", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "writeImage", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "readImage", returnType: CAPPluginReturnPromise),
    ]

    @objc func writeText(_ call: CAPPluginCall) {
        guard let text = call.getString("text") else {
            call.reject("text is required", "INVALID_ARGUMENT")
            return
        }
        DispatchQueue.main.async {
            UIPasteboard.general.string = text
            call.resolve(["ok": true])
        }
    }

    @objc func readText(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            call.resolve(["text": UIPasteboard.general.string ?? ""])
        }
    }

    @objc func writeImage(_ call: CAPPluginCall) {
        guard let encoded = call.getString("data"), let data = Data(base64Encoded: encoded),
              let image = UIImage(data: data) else {
            call.reject("data must be a base64 encoded image", "INVALID_ARGUMENT")
            return
        }
        DispatchQueue.main.async {
            UIPasteboard.general.image = image
            call.resolve(["ok": true])
        }
    }

    @objc func readImage(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let image = UIPasteboard.general.image, let png = image.pngData() else {
                call.resolve(["data": NSNull(), "mime": NSNull()])
                return
            }
            call.resolve(["data": png.base64EncodedString(), "mime": "image/png"])
        }
    }
}
