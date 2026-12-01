import Capacitor
import UIKit

/// 防截屏 / 录屏（与 Android 的 PrivacyScreen 同名同语义）。
/// iOS 没有 FLAG_SECURE，只能检测系统录制并盖一层黑色视图遮住内容。
/// setEnabled({ enabled })；事件 captureChanged = { captured }。
@objc(PrivacyScreenPlugin)
final class PrivacyScreenPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "PrivacyScreenPlugin"
    let jsName = "PrivacyScreen"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "setEnabled", returnType: CAPPluginReturnPromise),
    ]

    private var enabled = false
    private var overlay: UIView?

    override func load() {
        NotificationCenter.default.addObserver(
            self, selector: #selector(self.capturedChanged),
            name: UIScreen.capturedDidChangeNotification, object: nil
        )
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
    }

    @objc func setEnabled(_ call: CAPPluginCall) {
        guard let enabled = call.getBool("enabled") else {
            call.reject("enabled is required", "INVALID_ARGUMENT")
            return
        }
        DispatchQueue.main.async {
            self.enabled = enabled
            self.update()
            call.resolve(["ok": true])
        }
    }

    @objc private func capturedChanged() {
        DispatchQueue.main.async {
            self.update()
            guard self.hasListeners("captureChanged") else { return }
            self.notifyListeners("captureChanged", data: ["captured": UIScreen.main.isCaptured])
        }
    }

    private func update() {
        guard let root = self.bridge?.viewController?.view else { return }
        if self.enabled, UIScreen.main.isCaptured {
            guard self.overlay == nil else { return }
            let cover = UIView(frame: root.bounds)
            cover.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            cover.backgroundColor = .black
            root.addSubview(cover)
            self.overlay = cover
        } else {
            self.overlay?.removeFromSuperview()
            self.overlay = nil
        }
    }
}
