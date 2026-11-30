import Capacitor
import UIKit

/// 与 Android 的 WechatAuth 同名同语义：isAvailable() → { available }；authorize() → { code } 或 { cancelled: true }。
@objc(WechatAuthPlugin)
final class WechatAuthPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "WechatAuthPlugin"
    let jsName = "WechatAuth"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "isAvailable", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "authorize", returnType: CAPPluginReturnPromise),
    ]

    @objc func isAvailable(_ call: CAPPluginCall) {
        Task { @MainActor in call.resolve(["available": WechatRuntime.shared.available]) }
    }

    @objc func authorize(_ call: CAPPluginCall) {
        Task { @MainActor in
            do {
                if let code = try await WechatRuntime.shared.authorize() { call.resolve(["code": code]) }
                else { call.resolve(["cancelled": true]) }
            } catch { rejectWechat(call, error) }
        }
    }
}

/// 与 Android 的 WechatShare 同名同语义：
/// isAvailable() → { available }；
/// shareMiniProgram({ userName, path, version, webpageUrl, title, description? }) → { status: "opened" }（微信界面已拉起）；
/// openMiniProgram({ userName, path, version }) → { launched: true }。version 为 release / trial / develop。
@objc(WechatSharePlugin)
final class WechatSharePlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "WechatSharePlugin"
    let jsName = "WechatShare"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "isAvailable", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "shareMiniProgram", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openMiniProgram", returnType: CAPPluginReturnPromise),
    ]

    @objc func isAvailable(_ call: CAPPluginCall) {
        Task { @MainActor in call.resolve(["available": WechatRuntime.shared.available]) }
    }

    @objc func shareMiniProgram(_ call: CAPPluginCall) {
        Task { @MainActor in
            do {
                try await WechatRuntime.shared.share(WechatMiniProgramRequest(call.options as? [String: Any] ?? [:], needsCard: true))
                call.resolve(["status": "opened"])
            } catch { rejectWechat(call, error) }
        }
    }

    @objc func openMiniProgram(_ call: CAPPluginCall) {
        Task { @MainActor in
            do {
                try await WechatRuntime.shared.open(WechatMiniProgramRequest(call.options as? [String: Any] ?? [:], needsCard: false))
                call.resolve(["launched": true])
            } catch { rejectWechat(call, error) }
        }
    }
}

@MainActor
private func rejectWechat(_ call: CAPPluginCall, _ error: Error) {
    let code = (error as? WechatFailure ?? .unavailable).rawValue
    call.reject("WeChat request did not complete", code)
}
