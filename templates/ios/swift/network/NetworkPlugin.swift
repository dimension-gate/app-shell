import Capacitor
import Network

/// 网络状态（与 Android 的 Network 同名同语义），用 NWPathMonitor 持续观察。
/// getStatus() -> { connected, type, metered }；事件 change = 同一结构。
@objc(NetworkPlugin)
final class NetworkPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "NetworkPlugin"
    let jsName = "Network"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getStatus", returnType: CAPPluginReturnPromise),
    ]

    private let monitor = NWPathMonitor()
    private let queue = DispatchQueue(label: "appshell.network")
    private var latest: [String: Any]?

    override func load() {
        self.monitor.pathUpdateHandler = { [weak self] path in
            guard let self else { return }
            let status = Self.describe(path)
            self.latest = status
            DispatchQueue.main.async {
                guard self.hasListeners("change") else { return }
                self.notifyListeners("change", data: status)
            }
        }
        self.monitor.start(queue: self.queue)
    }

    deinit {
        self.monitor.cancel()
    }

    private static func describe(_ path: NWPath) -> [String: Any] {
        guard path.status == .satisfied else {
            return ["connected": false, "type": "none", "metered": false]
        }
        let type: String
        if path.usesInterfaceType(.wifi) {
            type = "wifi"
        } else if path.usesInterfaceType(.cellular) {
            type = "cellular"
        } else if path.usesInterfaceType(.wiredEthernet) {
            type = "ethernet"
        } else {
            type = "unknown"
        }
        return ["connected": true, "type": type, "metered": path.isExpensive]
    }

    @objc func getStatus(_ call: CAPPluginCall) {
        if let latest {
            call.resolve(latest)
            return
        }
        let status = Self.describe(self.monitor.currentPath)
        call.resolve(status)
    }
}
