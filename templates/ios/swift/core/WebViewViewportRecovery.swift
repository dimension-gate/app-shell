import UIKit
import WebKit

/// iPadOS 26.0 can retain a smaller layout viewport inside a full-size WKWebView.
/// Updating CSS height cannot repair its clipped WKContentView. Invalidate the
/// native size only when the page and the unobscured native bounds disagree.
final class WebViewViewportRecovery: NSObject, WKScriptMessageHandler {
    private static let handler = "appshellViewportLayout"
    private weak var webview: WKWebView?
    private var checking = false
    private var repairing = false
    private var lastRepair = Date.distantPast
    private var keyboardObserver: NSObjectProtocol?

    static func attach(to webview: WKWebView) -> WebViewViewportRecovery? {
        let version = ProcessInfo.processInfo.operatingSystemVersion
        guard UIDevice.current.userInterfaceIdiom == .pad,
              version.majorVersion == 26, version.minorVersion == 0 else { return nil }
        return WebViewViewportRecovery(webview)
    }

    private init(_ webview: WKWebView) {
        self.webview = webview
        super.init()
        let controller = webview.configuration.userContentController
        controller.add(self, name: Self.handler)
        controller.addUserScript(WKUserScript(source: """
            (() => {
                let timer;
                const request = () => {
                    clearTimeout(timer);
                    timer = setTimeout(() => window.webkit.messageHandlers.appshellViewportLayout.postMessage(null), 250);
                };
                for (const event of ['resize', 'pageshow', 'focusin', 'focusout', 'DOMContentLoaded'])
                    window.addEventListener(event, request, true);
                window.visualViewport?.addEventListener('resize', request);
                request();
            })();
            """, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        keyboardObserver = NotificationCenter.default.addObserver(
            forName: UIResponder.keyboardDidHideNotification, object: nil, queue: .main
        ) { [weak self] _ in self?.check() }
    }

    deinit {
        if let keyboardObserver { NotificationCenter.default.removeObserver(keyboardObserver) }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame else { return }
        check()
    }

    private func check() {
        guard !checking, !repairing, Date().timeIntervalSince(lastRepair) > 1,
              let webview, webview.window != nil else { return }
        checking = true
        webview.evaluateJavaScript("""
            ({height: innerHeight, root: document.documentElement.clientHeight, width: innerWidth,
              scale: window.visualViewport?.scale ?? 1,
              editing: !!document.activeElement?.matches('input, textarea, [contenteditable="true"]')})
            """) { [weak self, weak webview] result, _ in
            guard let self else { return }
            self.checking = false
            guard let webview, !self.repairing, let data = result as? [String: Any],
                  data["editing"] as? Bool == false,
                  let height = data["height"] as? Double, let root = data["root"] as? Double,
                  let width = data["width"] as? Double, let scale = data["scale"] as? Double,
                  height.isFinite, root.isFinite, abs(scale - 1) < 0.01,
                  abs(width - webview.bounds.width) < 1 else { return }
            let visibleHeight = min(height, root)
            let bounds = webview.bounds
            guard visibleHeight > bounds.height / 2, visibleHeight < bounds.height - 1 else { return }
            // A docked software keyboard legitimately reduces the visible viewport.
            let keyboardTop = webview.keyboardLayoutGuide.layoutFrame.minY
            guard keyboardTop >= bounds.maxY - webview.safeAreaInsets.bottom - 1 else { return }
            self.repairing = true
            self.lastRepair = Date()
            let original = webview.frame
            var invalidated = original
            invalidated.size.height -= 1
            UIView.performWithoutAnimation { webview.frame = invalidated }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [weak self, weak webview] in
                // Rotation or a window resize owns its new frame; never restore an old one.
                if let webview, webview.frame == invalidated {
                    UIView.performWithoutAnimation { webview.frame = original }
                }
                self?.repairing = false
            }
        }
    }
}
