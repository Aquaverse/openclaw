import AppKit
import OpenClawKit
import WebKit

/// Invoke the same Dictation action as the Edit menu. macOS owns capture,
/// language selection, permissions and insertion into WebKit's focused editor.
@MainActor
final class AskPepioDictationHandler: NSObject, WKScriptMessageHandler {
    weak var owner: ControlUIDocumentHost?

    private var buttonID: String?

    static func install(on owner: ControlUIDocumentHost) {
        guard let host = owner.currentURL.host, LoopbackHost.isLoopbackHost(host) else { return }
        let handler = AskPepioDictationHandler()
        handler.owner = owner
        // AppKit owns both the insertion-point microphone and the end of a session.
        // Only forward lifecycle events for Dictation requested by this dashboard.
        let center = NotificationCenter.default
        center.addObserver(
            handler, selector: #selector(didStart(_:)),
            name: Notification.Name("_NSTextInputContextDictationDidStartNotification"), object: nil)
        center.addObserver(
            handler, selector: #selector(didEnd(_:)),
            name: Notification.Name("_NSTextInputContextDictationDidEndNotification"), object: nil)
        owner.webView.configuration.userContentController.add(handler, name: "askPepioDictation")
    }

    func userContentController(_: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let owner, message.webView === owner.webView, message.frameInfo.isMainFrame,
              owner.hasCurrentBrowserSession,
              let host = owner.currentURL.host, LoopbackHost.isLoopbackHost(host),
              ControlUIDocumentHost.isTrustedLinkSource(message.frameInfo.request.url, dashboardURL: owner.currentURL),
              ControlUIDocumentHost.isTrustedLinkSource(owner.webView.url, dashboardURL: owner.currentURL),
              let window = owner.webView.window, window.isKeyWindow,
              let responder = window.firstResponder as? NSView,
              responder === owner.webView || responder.isDescendant(of: owner.webView)
        else { return }
        guard let body = message.body as? [String: Any], let action = body["type"] as? String else { return }
        let id = body["id"] as? String
        if action == "stop-dictation" {
            guard let id, id == self.buttonID else { return }
            NSApp.sendAction(NSSelectorFromString("stopDictation:"), to: nil, from: owner.webView)
            return
        }
        guard action == "start-dictation" else { return }
        self.buttonID = id
        if !NSApp.sendAction(NSSelectorFromString("startDictation:"), to: nil, from: owner.webView) {
            self.buttonID = nil
            let alert = NSAlert()
            alert.messageText = AskPepioAccountText.string("Enable Dictation in System Settings → Keyboard, then try again.")
            alert.beginSheetModal(for: window)
        }
    }

    @objc private func didStart(_: Notification) {
        guard self.owner?.webView.window?.isKeyWindow == true else { return }
        self.publish(active: true)
    }

    @objc private func didEnd(_: Notification) {
        self.publish(active: false)
        self.buttonID = nil
    }

    private func publish(active: Bool) {
        guard let owner, owner.hasCurrentBrowserSession, let id = self.buttonID else { return }
        let script = """
        window.dispatchEvent(new CustomEvent("askpepio-dictation", {
          detail: { id: \(WebViewJavaScriptSupport.jsValue(id)), active: \(active) }
        }));
        """
        owner.webView.evaluateJavaScript(
            ControlUIDocumentHost.scopedDashboardScript(script, url: owner.currentURL), completionHandler: nil)
    }
}
