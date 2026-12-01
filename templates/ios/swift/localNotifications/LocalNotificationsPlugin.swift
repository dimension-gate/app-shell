import Capacitor
import UserNotifications
import UIKit

/// 本地通知（与 Android 的 LocalNotifications 同名同语义）。
/// request / schedule / cancel / cancelAll / list，事件 notification = { id, data }。
/// 通过 Capacitor 的 notificationRouter.localNotificationHandler 接住用户点击（与推送互不干扰）。
@objc(LocalNotificationsPlugin)
final class LocalNotificationsPlugin: CAPPlugin, CAPBridgedPlugin, NotificationHandlerProtocol {
    let identifier = "LocalNotificationsPlugin"
    let jsName = "LocalNotifications"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "request", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "schedule", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancel", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancelAll", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "list", returnType: CAPPluginReturnPromise),
    ]

    private static let metaKey = "appshellLocal"
    private static let idKey = "appshellLocalId"
    private static let atKey = "appshellLocalAt"
    private static let dataKey = "appshellLocalData"
    private static let maxScheduled = 64

    override func load() {
        self.bridge?.notificationRouter.localNotificationHandler = self
        // 冷启动时点击通知的那一下可能在 bridge 建好之前到达，由 LocalNotificationCenter 暂存后回放。
        LocalNotificationCenter.shared.drain { [weak self] event in
            self?.notifyListeners("notification", data: event, retainUntilConsumed: true)
        }
    }

    private static func statusName(_ status: UNAuthorizationStatus) -> String {
        switch status {
        case .authorized, .provisional, .ephemeral:
            return "granted"
        case .denied:
            return "denied"
        case .notDetermined:
            return "prompt"
        @unknown default:
            return "prompt"
        }
    }

    @objc func request(_ call: CAPPluginCall) {
        let center = UNUserNotificationCenter.current()
        center.getNotificationSettings { settings in
            let current = Self.statusName(settings.authorizationStatus)
            guard current == "prompt" else {
                call.resolve(["status": current])
                return
            }
            center.requestAuthorization(options: [.alert, .sound, .badge]) { _, error in
                guard error == nil else {
                    call.resolve(["status": "denied"])
                    return
                }
                center.getNotificationSettings { updated in
                    call.resolve(["status": Self.statusName(updated.authorizationStatus)])
                }
            }
        }
    }

    @objc func schedule(_ call: CAPPluginCall) {
        guard let id = call.getString("id"),
              id.range(of: "^[A-Za-z0-9._-]{1,128}$", options: .regularExpression) != nil else {
            call.reject("id must be 1-128 characters of [A-Za-z0-9._-]", "INVALID_ARGUMENT")
            return
        }
        guard let title = call.getString("title"), let body = call.getString("body") else {
            call.reject("title and body are required", "INVALID_ARGUMENT")
            return
        }
        guard let at = call.getDouble("at"), at > Date().timeIntervalSince1970 * 1000 else {
            call.reject("at must be an epoch millisecond timestamp in the future", "INVALID_ARGUMENT")
            return
        }
        let data = call.getObject("data") ?? [:]
        let center = UNUserNotificationCenter.current()
        center.getPendingNotificationRequests { requests in
            let ours = requests.filter { ($0.content.userInfo[Self.metaKey] as? Bool) == true }
            guard ours.count < Self.maxScheduled else {
                call.reject("at most \(Self.maxScheduled) scheduled notifications", "INVALID_ARGUMENT")
                return
            }
            let content = UNMutableNotificationContent()
            content.title = title
            content.body = body
            content.sound = .default
            content.userInfo = [
                Self.metaKey: true,
                Self.idKey: id,
                Self.atKey: at,
                Self.dataKey: data,
            ]
            let seconds = max(0.1, at / 1000 - Date().timeIntervalSince1970)
            let trigger = UNTimeIntervalNotificationTrigger(timeInterval: seconds, repeats: false)
            let request = UNNotificationRequest(identifier: id, content: content, trigger: trigger)
            center.add(request) { error in
                if let error {
                    call.reject("notification could not be scheduled: \(error.localizedDescription)", "FAILED")
                } else {
                    call.resolve(["id": id])
                }
            }
        }
    }

    @objc func cancel(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), !id.isEmpty else {
            call.reject("id is required", "INVALID_ARGUMENT")
            return
        }
        let center = UNUserNotificationCenter.current()
        center.removePendingNotificationRequests(withIdentifiers: [id])
        center.removeDeliveredNotifications(withIdentifiers: [id])
        call.resolve(["ok": true])
    }

    @objc func cancelAll(_ call: CAPPluginCall) {
        let center = UNUserNotificationCenter.current()
        center.getPendingNotificationRequests { requests in
            let ids = requests
                .filter { ($0.content.userInfo[Self.metaKey] as? Bool) == true }
                .map { $0.identifier }
            center.removePendingNotificationRequests(withIdentifiers: ids)
            center.removeDeliveredNotifications(withIdentifiers: ids)
            call.resolve(["ok": true])
        }
    }

    @objc func list(_ call: CAPPluginCall) {
        UNUserNotificationCenter.current().getPendingNotificationRequests { requests in
            let notifications: [[String: Any]] = requests.compactMap { request in
                let info = request.content.userInfo
                guard (info[Self.metaKey] as? Bool) == true else { return nil }
                var at = info[Self.atKey] as? Double ?? 0
                if at == 0, let trigger = request.trigger as? UNTimeIntervalNotificationTrigger {
                    at = (trigger.nextTriggerDate()?.timeIntervalSince1970 ?? 0) * 1000
                }
                let data = info[Self.dataKey] as? [String: Any] ?? [:]
                return [
                    "id": info[Self.idKey] as? String ?? request.identifier,
                    "title": request.content.title,
                    "body": request.content.body,
                    "at": at,
                    "data": data,
                ]
            }
            call.resolve(["notifications": notifications])
        }
    }

    // MARK: - NotificationHandlerProtocol

    func willPresent(notification _: UNNotification) -> UNNotificationPresentationOptions {
        [.banner, .list, .sound]
    }

    func didReceive(response: UNNotificationResponse) {
        guard response.actionIdentifier == UNNotificationDefaultActionIdentifier else { return }
        let content = response.notification.request.content
        guard (content.userInfo[Self.metaKey] as? Bool) == true else { return }
        let id = content.userInfo[Self.idKey] as? String ?? response.notification.request.identifier
        let data = content.userInfo[Self.dataKey] as? [String: Any] ?? [:]
        self.notifyListeners("notification", data: ["id": id, "data": data], retainUntilConsumed: true)
    }
}
