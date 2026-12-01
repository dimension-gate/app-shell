import Capacitor
import Foundation
import Security

/// 安全存储（与 Android 的 SecureStorage 同名同语义），iOS 用 Keychain 的通用密码项。
/// get({ key }) / set({ key, value }) / remove({ key }) / clear()
@objc(SecureStoragePlugin)
final class SecureStoragePlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "SecureStoragePlugin"
    let jsName = "SecureStorage"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "get", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "set", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "remove", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clear", returnType: CAPPluginReturnPromise),
    ]

    private static let service = "appshell.secureStorage"
    private let queue = DispatchQueue(label: "appshell.secureStorage")

    private func baseQuery(_ key: String?) -> [String: Any] {
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Self.service,
        ]
        if let key { query[kSecAttrAccount as String] = key }
        return query
    }

    private func validKey(_ call: CAPPluginCall) -> String? {
        guard let key = call.getString("key"), !key.isEmpty, key.count <= 128 else {
            call.reject("key must be 1-128 characters", "INVALID_ARGUMENT")
            return nil
        }
        return key
    }

    @objc func get(_ call: CAPPluginCall) {
        guard let key = self.validKey(call) else { return }
        self.queue.async {
            // SecItemCopyMatching 只有显式要求返回数据才会填充 result；否则成功也没有 Data。
            var query = self.baseQuery(key)
            query[kSecReturnData as String] = true
            query[kSecMatchLimit as String] = kSecMatchLimitOne
            var result: AnyObject?
            let status = SecItemCopyMatching(query as CFDictionary, &result)
            if status == errSecItemNotFound {
                call.resolve(["value": NSNull()])
            } else if status == errSecSuccess, let data = result as? Data,
                      let value = String(data: data, encoding: .utf8) {
                call.resolve(["value": value])
            } else {
                call.reject("secure storage read failed", "FAILED")
            }
        }
    }

    @objc func set(_ call: CAPPluginCall) {
        guard let key = self.validKey(call) else { return }
        guard let value = call.getString("value") else {
            call.reject("value is required", "INVALID_ARGUMENT")
            return
        }
        self.queue.async {
            let data = Data(value.utf8)
            let attributes: [String: Any] = [
                kSecValueData as String: data,
                kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            ]
            let update = SecItemUpdate(self.baseQuery(key) as CFDictionary, attributes as CFDictionary)
            if update == errSecSuccess {
                call.resolve(["ok": true])
                return
            }
            guard update == errSecItemNotFound else {
                call.reject("secure storage write failed", "FAILED")
                return
            }
            var insert = self.baseQuery(key)
            insert.merge(attributes) { _, new in new }
            let status = SecItemAdd(insert as CFDictionary, nil)
            if status == errSecSuccess {
                call.resolve(["ok": true])
            } else {
                call.reject("secure storage write failed", "FAILED")
            }
        }
    }

    @objc func remove(_ call: CAPPluginCall) {
        guard let key = self.validKey(call) else { return }
        self.queue.async {
            let status = SecItemDelete(self.baseQuery(key) as CFDictionary)
            if status == errSecSuccess || status == errSecItemNotFound {
                call.resolve(["ok": true])
            } else {
                call.reject("secure storage delete failed", "FAILED")
            }
        }
    }

    @objc func clear(_ call: CAPPluginCall) {
        self.queue.async {
            let status = SecItemDelete(self.baseQuery(nil) as CFDictionary)
            if status == errSecSuccess || status == errSecItemNotFound {
                call.resolve(["ok": true])
            } else {
                call.reject("secure storage clear failed", "FAILED")
            }
        }
    }
}
