import Capacitor
import LocalAuthentication
import UIKit

/// 生物识别（与 Android 的 Biometrics 同名同语义）。
/// available() -> { available, kind }；authenticate({ reason, cancelLabel? }) -> { success: true }。
/// 取消 reject CANCELLED，锁定 reject LOCKED_OUT，未录入 / 无硬件按 PERMISSION_DENIED / UNSUPPORTED 区分。
@objc(BiometricsPlugin)
final class BiometricsPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "BiometricsPlugin"
    let jsName = "Biometrics"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "available", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "authenticate", returnType: CAPPluginReturnPromise),
    ]

    private static func kind(_ type: LABiometryType) -> String {
        switch type {
        case .faceID:
            return "face"
        case .touchID:
            return "fingerprint"
        case .opticID:
            return "iris"
        case .none:
            return "none"
        @unknown default:
            return "none"
        }
    }

    @objc func available(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let context = LAContext()
            var error: NSError?
            let available = context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error)
            call.resolve(["available": available, "kind": Self.kind(context.biometryType)])
        }
    }

    @objc func authenticate(_ call: CAPPluginCall) {
        guard let reason = call.getString("reason"), !reason.isEmpty, reason.count <= 512 else {
            call.reject("reason is required", "INVALID_ARGUMENT")
            return
        }
        DispatchQueue.main.async {
            let context = LAContext()
            if let cancelLabel = call.getString("cancelLabel"), !cancelLabel.isEmpty {
                context.localizedCancelTitle = cancelLabel
            }
            var error: NSError?
            guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error) else {
                self.reject(call, error)
                return
            }
            context.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, localizedReason: reason) { success, error in
                DispatchQueue.main.async {
                    if success {
                        call.resolve(["success": true])
                    } else {
                        self.reject(call, error)
                    }
                }
            }
        }
    }

    private func reject(_ call: CAPPluginCall, _ error: Error?) {
        guard let laError = error as? LAError else {
            call.reject("biometric authentication failed", "FAILED")
            return
        }
        switch laError.code {
        case .userCancel, .systemCancel, .appCancel, .userFallback:
            call.reject("biometric authentication cancelled", "CANCELLED")
        case .biometryLockout:
            call.reject("biometric authentication is locked out", "LOCKED_OUT")
        case .biometryNotAvailable:
            call.reject("biometric authentication is unavailable", "UNSUPPORTED")
        case .biometryNotEnrolled, .passcodeNotSet:
            call.reject("biometric authentication is not enrolled", "PERMISSION_DENIED")
        default:
            call.reject("biometric authentication failed", "FAILED")
        }
    }
}
