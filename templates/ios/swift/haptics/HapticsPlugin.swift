import AudioToolbox
import Capacitor
import UIKit

/// 触感反馈（与 Android 的 Haptics 同名同语义，仅 Android / iOS）。
/// impact({ style }) / notification({ type }) / vibrate({ durationMs })。
/// iOS 的系统振动不支持自定义时长，vibrate 只触发一次标准振动。
@objc(HapticsPlugin)
final class HapticsPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "HapticsPlugin"
    let jsName = "Haptics"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "impact", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "notification", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "vibrate", returnType: CAPPluginReturnPromise),
    ]

    @objc func impact(_ call: CAPPluginCall) {
        guard let style = call.getString("style"), ["light", "medium", "heavy"].contains(style) else {
            call.reject("style must be light, medium or heavy", "INVALID_ARGUMENT")
            return
        }
        DispatchQueue.main.async {
            let generator: UIImpactFeedbackGenerator
            switch style {
            case "light": generator = UIImpactFeedbackGenerator(style: .light)
            case "heavy": generator = UIImpactFeedbackGenerator(style: .heavy)
            default: generator = UIImpactFeedbackGenerator(style: .medium)
            }
            generator.prepare()
            generator.impactOccurred()
            call.resolve(["ok": true])
        }
    }

    @objc func notification(_ call: CAPPluginCall) {
        guard let type = call.getString("type"), ["success", "warning", "error"].contains(type) else {
            call.reject("type must be success, warning or error", "INVALID_ARGUMENT")
            return
        }
        DispatchQueue.main.async {
            let generator = UINotificationFeedbackGenerator()
            generator.prepare()
            switch type {
            case "success": generator.notificationOccurred(.success)
            case "warning": generator.notificationOccurred(.warning)
            default: generator.notificationOccurred(.error)
            }
            call.resolve(["ok": true])
        }
    }

    @objc func vibrate(_ call: CAPPluginCall) {
        guard let durationMs = call.getInt("durationMs"), (1...2000).contains(durationMs) else {
            call.reject("durationMs must be between 1 and 2000", "INVALID_ARGUMENT")
            return
        }
        DispatchQueue.main.async {
            AudioServicesPlaySystemSound(kSystemSoundID_Vibrate)
            call.resolve(["ok": true])
        }
    }
}
