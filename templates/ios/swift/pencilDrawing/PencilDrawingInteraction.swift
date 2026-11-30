import UIKit
import WebKit

/// The public per-location delegate does not prevent WKWebView rapid-contact loss.
/// Suspend its indirect Scribble interaction only while a drawing surface owns input.
final class PencilDrawingInteraction: NSObject {
    private weak var webview: WKWebView?
    private var policy = PencilDrawingPolicy()
    private let suspension = PencilScribbleSuspension()
    private var handler: PencilDrawingMessageHandler?
    private var loading: NSKeyValueObservation?
    private var observers: [NSObjectProtocol] = []

    static func attach(to webview: WKWebView) -> PencilDrawingInteraction {
        let owner = PencilDrawingInteraction()
        owner.webview = webview
        let handler = PencilDrawingMessageHandler(owner)
        owner.handler = handler
        owner.loading = webview.observe(\.isLoading, options: [.new]) { [weak owner] webview, _ in
            if webview.isLoading { owner?.reset() }
        }
        let center = NotificationCenter.default
        owner.observers = [
            center.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { [weak owner] _ in owner?.reset() },
            center.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak owner] _ in owner?.apply() },
        ]
        webview.configuration.userContentController.add(handler, name: "appshellPencilDrawing")
        return owner
    }
    deinit {
        if let webview { suspension.restore(in: webview) }
        webview?.configuration.userContentController.removeScriptMessageHandler(forName: "appshellPencilDrawing")
        for observer in observers { NotificationCenter.default.removeObserver(observer) }
    }
    private func reset() {
        policy = PencilDrawingPolicy()
        if let webview { suspension.restore(in: webview) }
    }
    fileprivate func receive(_ message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame else { return }
        guard let body = message.body as? [String: Any] else { reset(); return }
        policy.update(body)
        apply()
    }
    private func apply() {
        guard let webview else { return }
        if policy.suspendsScribble && webview.window != nil && UIApplication.shared.applicationState == .active {
            suspension.suspend(in: webview)
        } else { suspension.restore(in: webview) }
    }
}

private final class PencilDrawingMessageHandler: NSObject, WKScriptMessageHandler {
    private weak var owner: PencilDrawingInteraction?
    init(_ owner: PencilDrawingInteraction) { self.owner = owner }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        owner?.receive(message)
    }
}
