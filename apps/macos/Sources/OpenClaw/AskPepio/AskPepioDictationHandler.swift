import AppKit
import OpenClawKit
import WebKit

/// Invoke the same Dictation action as the Edit menu. macOS owns capture,
/// language selection, permissions and insertion into WebKit's focused editor.
@MainActor
final class AskPepioDictationHandler: NSObject, WKScriptMessageHandler {
    weak var owner: ControlUIDocumentHost?

    static func install(on owner: ControlUIDocumentHost) {
        guard let host = owner.currentURL.host, LoopbackHost.isLoopbackHost(host) else { return }
        let handler = AskPepioDictationHandler()
        handler.owner = owner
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
        if !NSApp.sendAction(NSSelectorFromString("startDictation:"), to: nil, from: owner.webView) {
            let alert = NSAlert()
            alert.messageText = AskPepioAccountText.string("Enable Dictation in System Settings → Keyboard, then try again.")
            alert.beginSheetModal(for: window)
        }
    }
}
