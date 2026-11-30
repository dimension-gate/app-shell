import Capacitor
import Foundation
import StoreKit
import UIKit

enum InAppPurchaseFailure: String, Error {
    case busy = "IAP_BUSY"
    case invalid = "IAP_INVALID_ARGUMENT"
    case productUnavailable = "IAP_PRODUCT_UNAVAILABLE"
    case unavailable = "IAP_UNAVAILABLE"
    case cancelled = "IAP_CANCELLED"
    case failed = "IAP_FAILED"
}

/// App Store 内购的 StoreKit 2 原语。**原生不接任何后端**：交易交给网页，网页拿 transactionId / jws 去自己的服务端
/// 校验、发货，成功后再调 finish。没 finish 的交易就是持久的补发队列，App 重启、页面重载都不会丢。
///
/// Transaction.updates（续订、家长批准、其他设备上的购买、退款）在 App 启动时就开始监听（Apple 的要求），
/// 页面订阅前收到的先缓存，插件加载后交给 `transactionUpdated` 事件（retainUntilConsumed，页面加监听时补发）。
/// 购买 / 恢复 / 管理订阅进行中时挡住外壳的下拉刷新。
@MainActor
final class InAppPurchaseStore {
    static let shared = InAppPurchaseStore()
    private var updates: Task<Void, Never>?
    private var known: [UInt64: Transaction] = [:]
    private var buffered: [JSObject] = []
    private var sink: ((JSObject) -> Void)?
    private var busy = false {
        didSet { NotificationCenter.default.post(name: ShellPageRefreshController.busyChanged, object: self.busy) }
    }

    func start() {
        guard self.updates == nil else { return }
        self.updates = Task { [weak self] in
            for await result in Transaction.updates {
                self?.receive(result)
            }
        }
    }

    /// 插件加载后接上事件出口，把之前缓存的更新补发出去。
    func attach(_ sink: @escaping (JSObject) -> Void) {
        self.sink = sink
        let items = self.buffered
        self.buffered.removeAll()
        for item in items { sink(item) }
    }

    private func receive(_ result: VerificationResult<Transaction>) {
        let transaction = result.unsafePayloadValue
        self.known[transaction.id] = transaction
        let event: JSObject = ["transaction": Self.json(result)]
        if let sink = self.sink { sink(event) } else { self.buffered = Array((self.buffered + [event]).suffix(32)) }
    }

    func info() async -> JSObject {
        let storefront = await Storefront.current
        return [
            "bundleId": Bundle.main.bundleIdentifier ?? "",
            "canMakePayments": AppStore.canMakePayments,
            "storefront": storefront.map { $0.countryCode as JSValue } ?? NSNull(),
        ]
    }

    func products(_ ids: [String]) async throws -> JSObject {
        let products = try await Product.products(for: ids)
        let found = Set(products.map(\.id))
        return [
            "products": products.map { Self.json($0) },
            "invalidProductIds": ids.filter { !found.contains($0) },
        ]
    }

    func purchase(_ id: String, accountToken: UUID) async throws -> JSObject {
        try await self.exclusive {
            guard let product = try await Product.products(for: [id]).first else { throw InAppPurchaseFailure.productUnavailable }
            let options: Set<Product.PurchaseOption> = [.appAccountToken(accountToken)]
            let result: Product.PurchaseResult
            if #available(iOS 18.2, *), let scene = Self.scene() {
                result = try await product.purchase(confirmIn: scene, options: options)
            } else {
                result = try await product.purchase(options: options)
            }
            switch result {
            case let .success(verification):
                self.known[verification.unsafePayloadValue.id] = verification.unsafePayloadValue
                return ["status": "purchased", "transaction": Self.json(verification)]
            case .userCancelled: return ["status": "cancelled"]
            case .pending: return ["status": "pending"]
            @unknown default: return ["status": "pending"]
            }
        }
    }

    /// 未完成的交易（待发货）与当前有效的权益（订阅 / 非消耗型）。
    func transactions() async -> JSObject {
        var unfinished: [JSObject] = []
        for await result in Transaction.unfinished {
            self.known[result.unsafePayloadValue.id] = result.unsafePayloadValue
            unfinished.append(Self.json(result))
        }
        var current: [JSObject] = []
        for await result in Transaction.currentEntitlements {
            current.append(Self.json(result))
        }
        return ["unfinished": unfinished, "current": current]
    }

    /// 服务端确认发货后由网页调用。找不到（已经 finish 过或不是本机交易）返回 false。
    func finish(_ id: UInt64) async -> Bool {
        if let transaction = self.known.removeValue(forKey: id) {
            await transaction.finish()
            return true
        }
        for await result in Transaction.unfinished where result.unsafePayloadValue.id == id {
            await result.unsafePayloadValue.finish()
            return true
        }
        return false
    }

    func restore() async throws {
        try await self.exclusive { try await AppStore.sync() }
    }

    func manageSubscriptions() async throws {
        try await self.exclusive {
            guard let scene = Self.scene() else { throw InAppPurchaseFailure.unavailable }
            try await AppStore.showManageSubscriptions(in: scene)
        }
    }

    private func exclusive<T>(_ operation: () async throws -> T) async throws -> T {
        guard !self.busy else { throw InAppPurchaseFailure.busy }
        self.busy = true
        defer { self.busy = false }
        return try await operation()
    }

    private static func scene() -> UIWindowScene? {
        UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            .first { $0.activationState == .foregroundActive }
    }

    static func failure(_ error: Error) -> InAppPurchaseFailure {
        if let failure = error as? InAppPurchaseFailure { return failure }
        if let error = error as? StoreKitError {
            switch error {
            case .userCancelled: return .cancelled
            case .networkError, .notAvailableInStorefront, .notEntitled: return .unavailable
            default: return .failed
            }
        }
        if let error = error as? Product.PurchaseError {
            switch error {
            case .productUnavailable: return .productUnavailable
            case .purchaseNotAllowed: return .unavailable
            default: return .failed
            }
        }
        return .failed
    }

    private static func millis(_ date: Date) -> Double { (date.timeIntervalSince1970 * 1000).rounded() }

    private static func type(_ value: Product.ProductType) -> String {
        switch value {
        case .autoRenewable: "autoRenewable"
        case .nonRenewable: "nonRenewable"
        case .consumable: "consumable"
        case .nonConsumable: "nonConsumable"
        default: "unknown"
        }
    }

    static func json(_ product: Product) -> JSObject {
        var subscription: JSValue = NSNull()
        if let info = product.subscription {
            let unit = switch info.subscriptionPeriod.unit {
            case .day: "day"
            case .week: "week"
            case .month: "month"
            case .year: "year"
            @unknown default: "unknown"
            }
            subscription = ["periodUnit": unit, "periodValue": info.subscriptionPeriod.value, "groupId": info.subscriptionGroupID] as JSObject
        }
        return [
            "id": product.id,
            "type": Self.type(product.type),
            "displayName": product.displayName,
            "description": product.description,
            "displayPrice": product.displayPrice,
            "price": NSDecimalNumber(decimal: product.price).stringValue,
            "currency": product.priceFormatStyle.currencyCode,
            "subscription": subscription,
        ]
    }

    /// 交易：verified 表示 StoreKit 本机验签通过（服务端仍应用 transactionId / jws 向 Apple 复核）。
    static func json(_ result: VerificationResult<Transaction>) -> JSObject {
        let transaction = result.unsafePayloadValue
        var verified = false
        if case .verified = result { verified = true }
        var environment = transaction.environmentStringRepresentation
        if #available(iOS 16.0, *) { environment = transaction.environment.rawValue }
        return [
            "transactionId": String(transaction.id),
            "originalTransactionId": String(transaction.originalID),
            "productId": transaction.productID,
            "productType": Self.type(transaction.productType),
            "appAccountToken": transaction.appAccountToken.map { $0.uuidString.lowercased() as JSValue } ?? NSNull(),
            "environment": environment,
            "purchaseDate": Self.millis(transaction.purchaseDate),
            "expirationDate": transaction.expirationDate.map { Self.millis($0) as JSValue } ?? NSNull(),
            "revocationDate": transaction.revocationDate.map { Self.millis($0) as JSValue } ?? NSNull(),
            "isUpgraded": transaction.isUpgraded,
            "ownershipType": transaction.ownershipType == .familyShared ? "familyShared" : "purchased",
            "verified": verified,
            "jws": result.jwsRepresentation,
        ]
    }
}
