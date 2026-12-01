import Capacitor
import Foundation
import SafariServices
import UIKit

/// 与 Android 的 AppControl 同名同语义。iOS 提供：
/// - `takePendingLinks()` → `{ links: [{ kind, value }] }`：系统交给 App 的链接（kind = "url"）与能力组带回的消息
///   （如 kind = "wechat"），原样交给网页解析成路由；有新内容时发 `appLinkPending` 事件（无数据），网页收到再来取。
/// - `shareText({ title?, text })` → `{ cancelled }`：系统分享面板。
/// - `getInfo()` → 应用与设备信息；`share({ text?, url?, files? })` → `{ shared }`：通用分享。
/// - `openUrl({ url })`：只允许 http / https / tel / mailto；http(s) 在应用内用 Safari 视图打开，
///   tel / mailto 交给系统（电话 / 邮件 App）。其它协议、带账号密码或过长 URL reject INVALID_ARGUMENT。
/// Android 专有的 saveImage / shareImage / exitApp 在 iOS 不暴露，网页按方法是否存在降级。
@objc(AppControlPlugin)
final class AppControlPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "AppControlPlugin"
    let jsName = "AppControl"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "takePendingLinks", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "shareText", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openUrl", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getInfo", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "share", returnType: CAPPluginReturnPromise),
    ]
    private static let allowedSchemes: Set<String> = ["http", "https", "tel", "mailto"]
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
              let scheme = url.scheme?.lowercased(), Self.allowedSchemes.contains(scheme),
              !["http", "https"].contains(scheme) || url.host != nil else {
            call.reject("url must be an http(s), tel or mailto URL", "INVALID_ARGUMENT")
            return
        }
        Task { @MainActor in
            // tel / mailto 交给系统（电话 / 邮件 App）；http(s) 仍用应用内 Safari 视图。
            guard ["http", "https"].contains(scheme) else {
                call.resolve(["opened": await UIApplication.shared.open(url, options: [:])])
                return
            }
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

    @objc func getInfo(_ call: CAPPluginCall) {
        var model = "unknown"
        var systemInfo = utsname()
        if uname(&systemInfo) == 0 {
            model = withUnsafePointer(to: &systemInfo.machine) {
                $0.withMemoryRebound(to: CChar.self, capacity: 1) { String(cString: $0) }
            }
        }
        let arch: String
        #if arch(arm64)
            arch = "arm64"
        #elseif arch(x86_64)
            arch = "x86_64"
        #else
            arch = "unknown"
        #endif
        call.resolve([
            "appVersion": AppShellConfig.appVersion,
            "build": AppShellConfig.appBuild,
            "platform": "ios",
            "osVersion": UIDevice.current.systemVersion,
            "arch": arch,
            "deviceModel": model,
        ])
    }

    @objc func share(_ call: CAPPluginCall) {
        let text = call.getString("text")
        let rawURL = call.getString("url")
        let rawFiles = call.getArray("files") ?? []
        guard rawFiles.count <= 10 else {
            call.reject("at most 10 files", "INVALID_ARGUMENT")
            return
        }
        var items: [Any] = []
        if let text, !text.isEmpty { items.append(text) }
        if let rawURL, !rawURL.isEmpty {
            guard let url = URL(string: rawURL) else {
                call.reject("url is invalid", "INVALID_ARGUMENT")
                return
            }
            items.append(url)
        }
        var fileURLs: [URL] = []
        var directory: URL?
        for case let file as JSObject in rawFiles {
            guard let name = file["name"] as? String, !name.isEmpty,
                  let encoded = file["data"] as? String, let data = Data(base64Encoded: encoded) else {
                if let directory { try? FileManager.default.removeItem(at: directory) }
                call.reject("files need name and base64 data", "INVALID_ARGUMENT")
                return
            }
            let safeName = URL(fileURLWithPath: name).lastPathComponent
            guard !safeName.isEmpty, safeName != "/", safeName != "." else {
                if let directory { try? FileManager.default.removeItem(at: directory) }
                call.reject("file name is invalid", "INVALID_ARGUMENT")
                return
            }
            do {
                let dir: URL
                if let directory {
                    dir = directory
                } else {
                    let created = FileManager.default.temporaryDirectory
                        .appendingPathComponent("appshell-share/\(UUID().uuidString)", isDirectory: true)
                    try FileManager.default.createDirectory(at: created, withIntermediateDirectories: true)
                    directory = created
                    dir = created
                }
                let fileURL = dir.appendingPathComponent(safeName)
                try data.write(to: fileURL, options: .atomic)
                fileURLs.append(fileURL)
            } catch {
                if let directory { try? FileManager.default.removeItem(at: directory) }
                call.reject("share files could not be written", "FAILED")
                return
            }
        }
        items.append(contentsOf: fileURLs)
        guard !items.isEmpty else {
            call.reject("text, url or files is required", "INVALID_ARGUMENT")
            return
        }
        DispatchQueue.main.async {
            let cleanup = {
                if let directory { try? FileManager.default.removeItem(at: directory) }
            }
            guard !self.sharing, UIApplication.shared.applicationState == .active,
                  let presenter = self.bridge?.viewController, presenter.presentedViewController == nil else {
                cleanup()
                call.reject("system sharing is unavailable", "FAILED")
                return
            }
            self.sharing = true
            let sheet = UIActivityViewController(activityItems: items, applicationActivities: nil)
            sheet.popoverPresentationController?.sourceView = presenter.view
            sheet.popoverPresentationController?.sourceRect = CGRect(
                x: presenter.view.bounds.midX, y: presenter.view.bounds.midY, width: 1, height: 1
            )
            sheet.completionWithItemsHandler = { [weak self] _, completed, _, error in
                DispatchQueue.main.async {
                    self?.sharing = false
                    cleanup()
                    if error != nil {
                        call.reject("sharing did not complete", "FAILED")
                    } else {
                        call.resolve(["shared": completed])
                    }
                }
            }
            presenter.present(sheet, animated: true)
        }
    }
}
