import Capacitor
import Foundation

/// App Store 内购（StoreKit 2）。只有 iOS；接口见 docs/ios-capabilities.md。
/// getInfo() → { bundleId, canMakePayments, storefront }
/// products({ productIds }) → { products, invalidProductIds }
/// purchase({ productId, appAccountToken }) → { status: "purchased", transaction } | { status: "cancelled" | "pending" }
/// transactions() → { unfinished, current }；finish({ transactionId }) → { finished }
/// restore()（AppStore.sync）；manageSubscriptions()；事件 transactionUpdated → { transaction }
@objc(InAppPurchasePlugin)
final class InAppPurchasePlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "InAppPurchasePlugin"
    let jsName = "InAppPurchase"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getInfo", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "products", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "purchase", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "transactions", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "finish", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "restore", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "manageSubscriptions", returnType: CAPPluginReturnPromise),
    ]

    override func load() {
        Task { @MainActor [weak self] in
            InAppPurchaseStore.shared.attach { [weak self] event in
                self?.notifyListeners("transactionUpdated", data: event, retainUntilConsumed: true)
            }
        }
    }

    @objc func getInfo(_ call: CAPPluginCall) {
        self.perform(call) { await InAppPurchaseStore.shared.info() }
    }

    @objc func products(_ call: CAPPluginCall) {
        self.perform(call) {
            guard let ids = call.getArray("productIds", String.self), !ids.isEmpty, ids.count <= 100,
                  ids.allSatisfy({ !$0.isEmpty && $0.utf8.count <= 256 })
            else { throw InAppPurchaseFailure.invalid }
            return try await InAppPurchaseStore.shared.products(Array(Set(ids)).sorted())
        }
    }

    @objc func purchase(_ call: CAPPluginCall) {
        self.perform(call) {
            guard let id = call.getString("productId"), !id.isEmpty, id.utf8.count <= 256,
                  let raw = call.getString("appAccountToken"), let token = UUID(uuidString: raw)
            else { throw InAppPurchaseFailure.invalid }
            return try await InAppPurchaseStore.shared.purchase(id, accountToken: token)
        }
    }

    @objc func transactions(_ call: CAPPluginCall) {
        self.perform(call) { await InAppPurchaseStore.shared.transactions() }
    }

    @objc func finish(_ call: CAPPluginCall) {
        self.perform(call) {
            guard let raw = call.getString("transactionId"), let id = UInt64(raw) else { throw InAppPurchaseFailure.invalid }
            return ["finished": await InAppPurchaseStore.shared.finish(id)]
        }
    }

    @objc func restore(_ call: CAPPluginCall) {
        self.perform(call) { try await InAppPurchaseStore.shared.restore(); return [:] }
    }

    @objc func manageSubscriptions(_ call: CAPPluginCall) {
        self.perform(call) { try await InAppPurchaseStore.shared.manageSubscriptions(); return [:] }
    }

    private func perform(_ call: CAPPluginCall, _ operation: @escaping @MainActor () async throws -> JSObject) {
        Task { @MainActor in
            do { try await call.resolve(operation()) }
            catch { call.reject("App Store request did not complete", InAppPurchaseStore.failure(error).rawValue) }
        }
    }
}
