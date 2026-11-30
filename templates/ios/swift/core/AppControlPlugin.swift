import Capacitor
import SafariServices
import UIKit

/// 与 Android 的 AppControl 同名同语义。iOS 提供：
/// - `takePendingLinks()` → `{ links: [{ kind, value }] }`：系统交给 App 的链接（kind = "url"）与能力组带回的消息
///   （如 kind = "wechat"），原样交给网页解析成路由；有新内容时发 `appLinkPending` 事件（无数据），网页收到再来取。
/// - `shareText({ title?, text })` → `{ cancelled }`：系统分享面板。
/// Android 专有的 saveImage / shareImage / exitApp 在 iOS 不暴露，网页按方法是否存在降级。
@objc(AppControlPlugin)
final class AppControlPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "AppControlPlugin"
    let jsName = "AppControl"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "takePendingLinks", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "shareText", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openUrl", returnType: CAPPluginReturnPromise),
    ]
    private var sharing = false

    override func load() {
        Task { @MainActor [weak self] in
            AppShellLinks.shared.onPagePending = { [weak self] in
                guard let self, self.hasListeners("appLinkPending") else { return }
                self.notifyListeners("appLinkPending", data: [:])
            }
        }
    }

    @objc func takePendingLinks(_ call: CAPPluginCall) {
        Task { @MainActor in
            call.resolve(["links": AppShellLinks.shared.takePage().map { item -> JSObject in
                ["kind": item["kind"] ?? "", "value": item["value"] ?? ""]
            }])
        }
    }

    @objc func shareText(_ call: CAPPluginCall) {
        Task { @MainActor in
            let title = call.getString("title") ?? AppShellConfig.appName
            guard !self.sharing, UIApplication.shared.applicationState == .active,
                  let presenter = self.bridge?.viewController, presenter.presentedViewController == nil,
                  let text = call.getString("text"), !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  text.utf8.count <= 64 * 1024, title.utf8.count <= 512
            else {
                call.reject("System sharing is unavailable", "SHARE_UNAVAILABLE")
                return
            }
            self.sharing = true
            let sheet = UIActivityViewController(activityItems: [text], applicationActivities: nil)
            sheet.title = title
            sheet.popoverPresentationController?.sourceView = presenter.view
            sheet.popoverPresentationController?.sourceRect = CGRect(x: presenter.view.bounds.midX, y: presenter.view.bounds.midY, width: 1, height: 1)
            sheet.completionWithItemsHandler = { [weak self] _, completed, _, error in
                Task { @MainActor in
                    self?.sharing = false
                    if error != nil { call.reject("Sharing did not complete", "SHARE_FAILED") }
                    else { call.resolve(["cancelled": !completed]) }
                }
            }
            presenter.present(sheet, animated: true)
        }
    }

    @objc func openUrl(_ call: CAPPluginCall) {
        guard let raw = call.getString("url"), raw.utf8.count <= 4096,
              let url = URL(string: raw), url.user == nil, url.password == nil,
              let scheme = url.scheme?.lowercased(), ["http", "https"].contains(scheme), url.host != nil else {
            call.reject("url must be an http(s) URL", "INVALID_URL")
            return
        }
        Task { @MainActor in
            var presenter = self.bridge?.viewController?.view.window?.rootViewController ?? self.bridge?.viewController
            while let next = presenter?.presentedViewController { presenter = next }
            guard let presenter else {
                call.resolve(["opened": await UIApplication.shared.open(url, options: [:])])
                return
            }
            let safari = SFSafariViewController(url: url)
            safari.modalPresentationStyle = .pageSheet
            presenter.present(safari, animated: true)
            call.resolve(["opened": true])
        }
    }
}
