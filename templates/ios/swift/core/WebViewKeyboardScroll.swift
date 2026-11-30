import UIKit
import WebKit

/// Fixed app shells already scroll their own editors. WebKit's focus reveal
/// must not additionally animate the outer UIScrollView underneath the page.
final class WebViewKeyboardScroll {
    private weak var webview: WKWebView?
    private var origin: CGPoint? {
        didSet {
            guard (origin == nil) != (oldValue == nil) else { return }
            // The page must not apply a second, delayed visualViewport pan.
            let reset = origin == nil ? "delete window.__appshellViewportHeight; delete window.__appshellLayoutHeight;" : ""
            webview?.evaluateJavaScript("\(reset) window.__appshellKeyboardScrollLocked = \(origin != nil); window.dispatchEvent(new Event('appshell-native-viewport'))")
        }
    }
    private var layoutSize = CGSize.zero
    private var restoring = false
    private var sweepPending = false
    private var offsetObservation: NSKeyValueObservation?
    private var loadingObservation: NSKeyValueObservation?
    private var observers: [NSObjectProtocol] = []

    init(_ webview: WKWebView) {
        self.webview = webview
        offsetObservation = webview.scrollView.observe(\.contentOffset, options: [.new]) { [weak self] scroll, _ in
            self?.restore(scroll)
        }
        loadingObservation = webview.observe(\.isLoading, options: [.new]) { [weak self] view, _ in
            if view.isLoading { self?.origin = nil }
        }
        for name in [UIResponder.keyboardWillChangeFrameNotification,
                     UIResponder.keyboardDidChangeFrameNotification, UIResponder.keyboardDidHideNotification,
                     UIApplication.willResignActiveNotification] {
            observers.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] note in
                self?.keyboardChanged(note)
            })
        }
    }

    deinit { observers.forEach(NotificationCenter.default.removeObserver) }

    private func keyboardChanged(_ note: Notification) {
        if note.name == UIApplication.willResignActiveNotification { origin = nil; return }
        guard let webview, let window = webview.window else { origin = nil; return }
        let scroll = webview.scrollView
        if note.name == UIResponder.keyboardDidHideNotification {
            restore(scroll)
            origin = nil
            return
        }
        guard let frame = (note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue else { return }
        let bounds = webview.bounds
        let predicted = webview.convert(window.convert(frame, from: window.screen.coordinateSpace), from: window)
        let guide = webview.keyboardLayoutGuide.layoutFrame
        let bottom = bounds.maxY - webview.safeAreaInsets.bottom
        // iPad can report an offscreen end frame while its docked keyboard is
        // visible. The layout guide is already in this WebView's coordinates.
        // Keep the predicted frame for the opening animation before it lays out.
        let guideDocked = abs(guide.width - bounds.width) < 1
            && guide.minY < bottom - 1 && guide.maxY >= bottom - 1
        let keyboard = guideDocked ? guide : predicted
        if layoutSize != bounds.size || abs(scroll.zoomScale - 1) >= 0.01 { origin = nil }
        let docked = keyboard.minX <= bounds.minX + 1 && keyboard.maxX >= bounds.maxX - 1
            && keyboard.minY < bottom - 1 && keyboard.maxY >= bottom - 1
        // Leave floating keyboards and zoomed pages to WebKit. The page itself
        // never pans for the keyboard (viewport.ts resets it), so a slightly
        // overflowing document must not fall back to WebKit's animated reveal.
        // Acquire once, before its keyboard animation.
        if docked && origin == nil && abs(scroll.zoomScale - 1) < 0.01 {
            origin = scroll.contentOffset
            layoutSize = bounds.size
        }
        restore(scroll)
        if docked, origin != nil, bounds.width > 0, bounds.height > 0 {
            // WebKit can keep reporting the full visual viewport. Supply the
            // actual docked geometry to the existing local editor
            // avoidance; keep the backgroundCall/whiteboard at its full layout height.
            let visibleHeight = max(0, min(bounds.height, keyboard.minY - bounds.minY))
            webview.evaluateJavaScript("""
                (() => {
                    const scale = window.innerWidth / \(bounds.width);
                    window.__appshellLayoutHeight = \(bounds.height) * scale;
                    window.__appshellViewportHeight = \(visibleHeight) * scale;
                    window.dispatchEvent(new Event('appshell-native-viewport'));
                })();
                """)
        }
        // Keep the anchor through the closing animation, including late reveal
        // callbacks. Releasing at willHide lets the entire page pan once more.
        if !docked && note.name == UIResponder.keyboardDidChangeFrameNotification { origin = nil }
    }

    private func restore(_ scroll: UIScrollView) {
        // Rotation, window resizing and zoom own their new coordinate system.
        if webview?.window == nil || webview?.bounds.size != layoutSize || abs(scroll.zoomScale - 1) >= 0.01 { origin = nil }
        guard let origin, !restoring, abs(scroll.contentOffset.y - origin.y) > 0.5 else { return }
        restoring = true
        UIView.performWithoutAnimation { scroll.setContentOffset(CGPoint(x: scroll.contentOffset.x, y: origin.y), animated: false) }
        // WebKit reveals the field inside the keyboard's animation block, so UIKit
        // has already queued an additive bounds animation for that pan. Resetting
        // only the model offset would replay it as a drop followed by a rise.
        removeBoundsAnimations(scroll.layer)
        // UIKit may attach the animation when the enclosing block ends; sweep
        // again before Core Animation commits this run loop's frame.
        if !sweepPending {
            sweepPending = true
            let sweep = CFRunLoopObserverCreateWithHandler(nil, CFRunLoopActivity.beforeWaiting.rawValue, false, 0) { [weak self, weak scroll] _, _ in
                self?.sweepPending = false
                if let scroll { self?.removeBoundsAnimations(scroll.layer) }
            }
            CFRunLoopAddObserver(CFRunLoopGetMain(), sweep, .commonModes)
        }
        restoring = false
    }

    private func removeBoundsAnimations(_ layer: CALayer) {
        guard origin != nil else { return }
        for key in layer.animationKeys() ?? [] {
            guard let path = (layer.animation(forKey: key) as? CAPropertyAnimation)?.keyPath,
                  path == "bounds" || path == "bounds.origin" || path == "bounds.origin.y" else { continue }
            layer.removeAnimation(forKey: key)
        }
    }
}
