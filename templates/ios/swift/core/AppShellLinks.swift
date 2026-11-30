import Foundation

/// 系统交给 App 的链接（自定义 scheme、通用链接）的统一入口。AppDelegate / SceneDelegate 收到就交到这里，分两路：
///
/// 1. **原生订阅者**（能力组、业务扩展）用 `subscribe` 接。冷启动时链接可能先于订阅到达，所以没人订阅前先存着，
///    第一个订阅者订阅时补发。必须接住冷启动链接的能力组（如微信回调）在 didFinishLaunching 里订阅。
/// 2. **页面**：没被能力组认领（`claim`，如微信回调本身）的链接都进待取队列，由 `AppControl.takePendingLinks`
///    原样交给网页，网页自己解析成路由（解析规则是业务，不在原生）。能力组也可以用 `post` 放入非 URL 的消息
///    （如微信小程序回到 App 时带的 extMsg，kind = "wechat"）。
///
/// Capacitor 自己的 `appUrlOpen` 事件不受影响。
@MainActor
final class AppShellLinks {
    static let shared = AppShellLinks()
    /// 页面队列最多留几条、每条最长多少字节：页面长时间不取时只保留最近的，防止无界增长。
    static let pageLimit = 8
    static let valueLimit = 4096

    private var pendingURLs: [URL] = []
    private var pendingActivities: [NSUserActivity] = []
    private var urlHandlers: [(URL) -> Void] = []
    private var activityHandlers: [(NSUserActivity) -> Void] = []
    private var claims: [(URL) -> Bool] = []
    private var page: [[String: String]] = []
    /// 页面队列有新内容（AppControl 把它转成 appLinkPending 事件）。
    var onPagePending: (() -> Void)?

    func open(_ url: URL) {
        if self.urlHandlers.isEmpty {
            self.pendingURLs = Array((self.pendingURLs + [url]).suffix(8))
        } else {
            for handler in self.urlHandlers { handler(url) }
        }
        self.queue(url)
    }

    func resume(_ activity: NSUserActivity) {
        if self.activityHandlers.isEmpty {
            self.pendingActivities = Array((self.pendingActivities + [activity]).suffix(8))
        } else {
            for handler in self.activityHandlers { handler(activity) }
        }
        if activity.activityType == NSUserActivityTypeBrowsingWeb, let url = activity.webpageURL { self.queue(url) }
    }

    /// 订阅之后的链接实时送达；订阅之前攒下的立即补发一次。
    func subscribe(url: @escaping (URL) -> Void, activity: @escaping (NSUserActivity) -> Void) {
        self.urlHandlers.append(url)
        self.activityHandlers.append(activity)
        let urls = self.pendingURLs, activities = self.pendingActivities
        self.pendingURLs.removeAll()
        self.pendingActivities.removeAll()
        for item in urls { url(item) }
        for item in activities { activity(item) }
    }

    /// 能力组认领自己的回调链接（返回 true 的不进页面队列）。在 didFinishLaunching 里登记，冷启动链接也能认出来。
    func claim(_ predicate: @escaping (URL) -> Bool) {
        self.claims.append(predicate)
    }

    /// 放一条消息给页面：kind 说明来源（"url" 系统链接、"wechat" 微信带回的 extMsg），value 原样交给网页。
    func post(kind: String, value: String) {
        guard !value.isEmpty, value.utf8.count <= Self.valueLimit else { return }
        let item = ["kind": kind, "value": value]
        if self.page.last != item { self.page = Array((self.page + [item]).suffix(Self.pageLimit)) }
        self.onPagePending?()
    }

    /// 取走页面队列（取完即清空）。
    func takePage() -> [[String: String]] {
        let items = self.page
        self.page.removeAll()
        return items
    }

    private func queue(_ url: URL) {
        guard !self.claims.contains(where: { $0(url) }) else { return }
        self.post(kind: "url", value: url.absoluteString)
    }
}
