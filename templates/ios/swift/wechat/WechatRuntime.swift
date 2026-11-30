import UIKit
import WechatOpenSDK

enum WechatFailure: String, Error {
    case unavailable = "WECHAT_UNAVAILABLE"
    case notInstalled = "WECHAT_NOT_INSTALLED"
    case busy = "WECHAT_BUSY"
    case invalid = "WECHAT_INVALID_REQUEST"
    case authorization = "WECHAT_AUTH_FAILED"
    case sharing = "WECHAT_SHARE_FAILED"
    case timeout = "WECHAT_TIMEOUT"
}

/// 小程序卡片 / 拉起小程序的参数。只校验格式，不限定是哪个小程序——发什么由网页（业务）决定。
struct WechatMiniProgramRequest {
    let userName: String
    let path: String
    let type: WXMiniProgramType
    let webpageURL: URL?
    let title: String
    let summary: String

    init(_ values: [String: Any], needsCard: Bool) throws {
        guard let userName = values["userName"] as? String,
              userName.range(of: "^gh_[A-Za-z0-9_]{1,61}$", options: .regularExpression) != nil,
              let path = values["path"] as? String, path.range(of: "^[\\x21-\\x7E]{1,1024}$", options: .regularExpression) != nil,
              let type = Self.type(values["version"] as? String)
        else { throw WechatFailure.invalid }
        self.userName = userName
        self.path = path
        self.type = type
        if needsCard {
            guard let raw = values["webpageUrl"] as? String, raw.utf8.count <= 1024,
                  let parts = URLComponents(string: raw), parts.scheme == "https", parts.host?.isEmpty == false,
                  parts.user == nil, parts.password == nil, let url = parts.url
            else { throw WechatFailure.invalid }
            self.webpageURL = url
        } else {
            self.webpageURL = nil
        }
        let title = Self.bounded((values["title"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines), bytes: 512)
        self.title = title.isEmpty ? AppShellConfig.appName : title
        self.summary = Self.bounded((values["description"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines), bytes: 1024)
    }

    private static func type(_ version: String?) -> WXMiniProgramType? {
        switch version {
        case "release": .release
        case "develop": .test
        case "trial": .preview
        default: nil
        }
    }

    private static func bounded(_ value: String, bytes limit: Int) -> String {
        var result = ""
        var bytes = 0
        for character in value {
            let size = String(character).utf8.count
            guard bytes + size <= limit else { break }
            result.append(character)
            bytes += size
        }
        return result
    }

    /// 卡片封面：App 名 + 标题，JPEG 不超过微信要求的 128 KiB。
    @MainActor
    func thumbnail() throws -> Data {
        let renderer = UIGraphicsImageRenderer(size: CGSize(width: 500, height: 400))
        let image = renderer.image { context in
            UIColor.systemBackground.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 500, height: 400))
            (AppShellConfig.appName as NSString).draw(at: CGPoint(x: 32, y: 30), withAttributes: [
                .font: UIFont.systemFont(ofSize: 24, weight: .semibold), .foregroundColor: UIColor.secondaryLabel,
            ])
            (self.title as NSString).draw(in: CGRect(x: 32, y: 100, width: 436, height: 230), withAttributes: [
                .font: UIFont.systemFont(ofSize: 34, weight: .semibold), .foregroundColor: UIColor.label,
            ])
        }
        for quality in [0.85, 0.65, 0.4] {
            if let data = image.jpegData(compressionQuality: quality), data.count <= 128 * 1024 { return data }
        }
        throw WechatFailure.invalid
    }
}

/// 微信开放 SDK 的唯一入口。启动时（AppShellHooks.didFinishLaunching）注册：AppID 与通用链接来自
/// appshell.config.json 的 wechat；认领并处理系统交回的微信回调（scheme = AppID，通用链接下的 /<AppID>/ 路径）；
/// 授权结果交回等待中的 authorize 调用；小程序 / 微信消息带回的 extMsg 放进页面待取队列（kind = "wechat"），由网页解析。
@MainActor
final class WechatRuntime: NSObject, WXApiDelegate {
    static let shared = WechatRuntime()
    private static let authorizationTimeout: Duration = .seconds(600)
    private var registered = false
    private var authState: String?
    private var authContinuation: CheckedContinuation<String?, Error>?
    private var authTimeout: Task<Void, Never>?
    private var sending = false

    private var universalLink: URL? { URL(string: AppShellConfig.wechatUniversalLink) }

    func start() {
        _ = self.register()
        AppShellLinks.shared.claim { [weak self] url in self?.isCallback(url) ?? false }
        AppShellLinks.shared.subscribe(url: { [weak self] url in _ = self?.handle(url) },
                                       activity: { [weak self] activity in _ = self?.handle(activity) })
    }

    private func register() -> Bool {
        if self.registered { return true }
        self.registered = WXApi.registerApp(AppShellConfig.wechatAppId, universalLink: AppShellConfig.wechatUniversalLink)
        return self.registered
    }

    var available: Bool { self.register() && WXApi.isWXAppInstalled() }

    private func requireReady() throws {
        guard UIApplication.shared.applicationState == .active, self.register() else { throw WechatFailure.unavailable }
        guard WXApi.isWXAppInstalled() else { throw WechatFailure.notInstalled }
        guard self.authContinuation == nil, !self.sending else { throw WechatFailure.busy }
    }

    /// 微信授权登录：返回 code；用户在微信里取消返回 nil。
    func authorize() async throws -> String? {
        try self.requireReady()
        let state = "as_" + UUID().uuidString
        return try await withCheckedThrowingContinuation { continuation in
            self.authState = state
            self.authContinuation = continuation
            self.authTimeout = Task { [weak self] in
                do { try await Task.sleep(for: Self.authorizationTimeout) } catch { return }
                self?.finishAuthorization(.failure(WechatFailure.timeout), state: state)
            }
            let request = SendAuthReq()
            request.scope = "snsapi_userinfo"
            request.state = state
            // 与 Android 一致：登录与绑定都要用户在微信里手动确认，已授权过的账号也不直接回 code。
            request.nonautomatic = true
            WXApi.send(request) { sent in
                Task { @MainActor [weak self] in
                    if !sent { self?.finishAuthorization(.failure(WechatFailure.authorization), state: state) }
                }
            }
        }
    }

    /// 发小程序卡片到微信会话。微信不再回传可信的最终结果，这里只表示微信界面已拉起（与 Android 一致）。
    func share(_ request: WechatMiniProgramRequest) async throws {
        try self.requireReady()
        let object = WXMiniProgramObject()
        object.webpageUrl = request.webpageURL?.absoluteString ?? ""
        object.userName = request.userName
        object.path = request.path
        object.hdImageData = try request.thumbnail()
        object.miniProgramType = request.type
        let message = WXMediaMessage()
        message.title = request.title
        message.description = request.summary
        message.mediaObject = object
        let send = SendMessageToWXReq()
        send.bText = false
        send.scene = Int32(WXSceneSession.rawValue)
        send.message = message
        try await self.send(send, failure: .sharing)
    }

    /// 从 App 拉起小程序。
    func open(_ request: WechatMiniProgramRequest) async throws {
        try self.requireReady()
        let send = WXLaunchMiniProgramReq()
        send.userName = request.userName
        send.path = request.path
        send.miniProgramType = request.type
        try await self.send(send, failure: .sharing)
    }

    private func send(_ request: BaseReq, failure: WechatFailure) async throws {
        self.sending = true
        defer { self.sending = false }
        let sent = await withCheckedContinuation { continuation in
            WXApi.send(request) { continuation.resume(returning: $0) }
        }
        if !sent { throw failure }
    }

    private func isCallback(_ url: URL) -> Bool {
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false), parts.user == nil, parts.password == nil else { return false }
        if parts.scheme == AppShellConfig.wechatAppId { return true }
        guard let link = self.universalLink, parts.scheme == "https", parts.host == link.host else { return false }
        return parts.path.hasPrefix(link.path + AppShellConfig.wechatAppId + "/")
    }

    @discardableResult
    func handle(_ url: URL) -> Bool {
        guard self.register(), let parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return false }
        if parts.scheme == AppShellConfig.wechatAppId { return WXApi.handleOpen(url, delegate: self) }
        guard let link = self.universalLink, parts.scheme == "https", parts.host == link.host, parts.path.hasPrefix(link.path) else { return false }
        let activity = NSUserActivity(activityType: NSUserActivityTypeBrowsingWeb)
        activity.webpageURL = url
        return WXApi.handleOpenUniversalLink(activity, delegate: self)
    }

    @discardableResult
    func handle(_ activity: NSUserActivity) -> Bool {
        guard activity.activityType == NSUserActivityTypeBrowsingWeb, let url = activity.webpageURL else { return false }
        return self.handle(url)
    }

    private func finishAuthorization(_ result: Result<String?, Error>, state: String) {
        guard self.authState == state else { return }
        self.authState = nil
        self.authTimeout?.cancel()
        self.authTimeout = nil
        let continuation = self.authContinuation
        self.authContinuation = nil
        continuation?.resume(with: result)
    }

    private func receiveAuthorization(state: String?, code: String?, error: Int32) {
        guard let state, state == self.authState else { return }
        switch error {
        case 0:
            guard let code, !code.isEmpty, code.utf8.count <= 4096 else {
                self.finishAuthorization(.failure(WechatFailure.authorization), state: state)
                return
            }
            self.finishAuthorization(.success(code), state: state)
        case -2: self.finishAuthorization(.success(nil), state: state)
        default: self.finishAuthorization(.failure(WechatFailure.authorization), state: state)
        }
    }

    nonisolated func onResp(_ response: BaseResp) {
        let error = response.errCode
        if let auth = response as? SendAuthResp {
            let state = auth.state, code = auth.code
            Task { @MainActor [weak self] in self?.receiveAuthorization(state: state, code: code, error: error) }
        } else if let launch = response as? WXLaunchMiniProgramResp, let message = launch.extMsg, error == 0 {
            Task { @MainActor in AppShellLinks.shared.post(kind: "wechat", value: message) }
        }
    }

    nonisolated func onReq(_ request: BaseReq) {
        let message = (request as? LaunchFromWXReq)?.message.messageExt
            ?? (request as? ShowMessageFromWXReq)?.message.messageExt
        guard let message else { return }
        Task { @MainActor in AppShellLinks.shared.post(kind: "wechat", value: message) }
    }
}
