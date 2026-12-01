import Capacitor
import UIKit

/// 屏幕控制（与 Android 的 Screen 同名同语义）。
/// setKeepAwake({ enabled }) / setOrientation({ orientation })；iOS 没有全屏概念，setFullscreen 一律 reject UNSUPPORTED。
@objc(ScreenPlugin)
final class ScreenPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "ScreenPlugin"
    let jsName = "Screen"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "setKeepAwake", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setOrientation", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setFullscreen", returnType: CAPPluginReturnPromise),
    ]

    @objc func setKeepAwake(_ call: CAPPluginCall) {
        guard let enabled = call.getBool("enabled") else {
            call.reject("enabled is required", "INVALID_ARGUMENT")
            return
        }
        DispatchQueue.main.async {
            UIApplication.shared.isIdleTimerDisabled = enabled
            call.resolve(["ok": true])
        }
    }

    @objc func setOrientation(_ call: CAPPluginCall) {
        guard let orientation = call.getString("orientation"),
              ["portrait", "landscape", "auto"].contains(orientation) else {
            call.reject("orientation must be portrait, landscape or auto", "INVALID_ARGUMENT")
            return
        }
        DispatchQueue.main.async {
            let mask: UIInterfaceOrientationMask
            let values: [Int]
            switch orientation {
            case "portrait":
                mask = .portrait
                values = [UIInterfaceOrientation.portrait.rawValue]
            case "landscape":
                mask = .landscape
                values = [UIInterfaceOrientation.landscapeLeft.rawValue, UIInterfaceOrientation.landscapeRight.rawValue]
            default:
                mask = [.portrait, .landscapeLeft, .landscapeRight]
                values = [UIInterfaceOrientation.portrait.rawValue,
                          UIInterfaceOrientation.landscapeLeft.rawValue,
                          UIInterfaceOrientation.landscapeRight.rawValue]
            }
            // Capacitor 的桥接控制器用 supportedOrientations 决定返回值，运行时改它即可。
            (self.bridge?.viewController as? CAPBridgeViewController)?.supportedOrientations = values
            if #available(iOS 16.0, *) {
                self.bridge?.viewController?.setNeedsUpdateOfSupportedInterfaceOrientations()
                if let scene = UIApplication.shared.connectedScenes.first as? UIWindowScene {
                    scene.requestGeometryUpdate(.iOS(interfaceOrientations: mask), errorHandler: { _ in })
                }
            } else {
                UIViewController.attemptRotationToDeviceOrientation()
            }
            call.resolve(["ok": true])
        }
    }

    @objc func setFullscreen(_ call: CAPPluginCall) {
        call.reject("fullscreen is not supported on iOS", "UNSUPPORTED")
    }
}
