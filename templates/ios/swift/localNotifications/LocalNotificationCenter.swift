import Foundation
import UserNotifications

/// 冷启动时 Capacitor 的 NotificationRouter 还没建好：先把本地通知的点击接住并暂存，
/// 等 LocalNotificationsPlugin 装载后回放。bridge 建好后由 NotificationRouter 接管，
/// 本类不再参与（与 PushManager 的启动期代理思路一致）。
final class LocalNotificationCenter: NSObject, UNUserNotificationCenterDelegate {
    static let shared = LocalNotificationCenter()

    private var pending: [[String: Any]] = []
    private var onEvent: (([String: Any]) -> Void)?

    /// 只在系统还没有代理时接管，避免覆盖推送（PushManager）先装好的冷启动代理。
    func start() {
        if UNUserNotificationCenter.current().delegate == nil {
            UNUserNotificationCenter.current().delegate = self
        }
    }

    func drain(_ handler: @escaping ([String: Any]) -> Void) {
        self.onEvent = handler
        let events = self.pending
        self.pending.removeAll()
        for event in events { handler(event) }
    }

    func userNotificationCenter(_: UNUserNotificationCenter, willPresent _: UNNotification,
                                withCompletionHandler completion: @escaping (UNNotificationPresentationOptions) -> Void)
    {
        completion([.banner, .list, .sound])
    }

    func userNotificationCenter(_: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                withCompletionHandler completion: @escaping () -> Void)
    {
        let content = response.notification.request.content
        if response.actionIdentifier == UNNotificationDefaultActionIdentifier,
           (content.userInfo["appshellLocal"] as? Bool) == true
        {
            let id = content.userInfo["appshellLocalId"] as? String ?? response.notification.request.identifier
            let data = content.userInfo["appshellLocalData"] as? [String: Any] ?? [:]
            let event: [String: Any] = ["id": id, "data": data]
            if let onEvent {
                onEvent(event)
            } else {
                self.pending.append(event)
            }
        }
        completion()
    }
}
