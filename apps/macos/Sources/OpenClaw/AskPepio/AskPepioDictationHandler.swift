import AppKit
import OpenClawKit
import WebKit

/// Invoke the same Dictation action as the Edit menu. macOS owns capture,
/// language selection, permissions and insertion into WebKit's focused editor.
@MainActor
final class AskPepioDictationHandler: NSObject, WKScriptMessageHandler {
    weak var owner: ControlUIDocumentHost?

    private weak var inputContext: NSTextInputContext?
    private var buttonID: String?
    private var pendingStart: Task<Void, Never>?
    private var requestedAt: TimeInterval?
    private var stopRequested = false
    private var pendingStop: Task<Void, Never>?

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
              let body = message.body as? [String: Any], let action = body["type"] as? String,
              let id = body["id"] as? String, !id.isEmpty
        else { return }
        if action == "stop-dictation" {
            // Switching chats can replace the editor. Only stop a session owned by this WebView.
            guard self.buttonID != nil else {
                self.publish(active: false, id: id)
                return
            }
            if self.pendingStart != nil {
                self.finish()
                return
            }
            self.stopRequested = true
            self.stop()
            return
        }
        guard action == "start-dictation" else { return }
        if let current = self.buttonID {
            self.publish(active: true, id: current)
            return
        }
        self.buttonID = id
        // WebKit posts the message before the newly focused history editor
        // necessarily exposes its NSTextInputContext to AppKit.
        if let context = self.editorContext {
            self.start(context)
            return
        }
        traceLog("[dictation] phase=start.waitForEditor")
        self.pendingStart = Task { @MainActor [weak self] in
            for _ in 0..<30 {
                try? await Task.sleep(for: .milliseconds(16))
                guard !Task.isCancelled, let self else { return }
                if let context = self.editorContext {
                    self.pendingStart = nil
                    self.start(context)
                    return
                }
            }
            traceLog("[dictation] phase=start.unfocused")
            self?.finish()
        }
    }

    private var editorContext: NSTextInputContext? {
        guard let view = self.owner?.webView, let window = view.window, window.isKeyWindow,
              let responder = window.firstResponder as? NSView,
              responder === view || responder.isDescendant(of: view)
        else { return nil }
        return responder.inputContext ?? view.inputContext
    }

    private func start(_ context: NSTextInputContext) {
        guard let owner, owner.hasCurrentBrowserSession, let window = owner.webView.window,
              ControlUIDocumentHost.isTrustedLinkSource(owner.webView.url, dashboardURL: owner.currentURL),
              let id = self.buttonID else {
            self.finish()
            return
        }
        self.inputContext = context
        // A history route can keep the WebView as first responder while its
        // replacement editor has not activated the text input context yet.
        // AppKit may accept startDictation: in that state but insert nowhere.
        let before = ProcessInfo.processInfo.systemUptime
        context.activate()
        let activated = ProcessInfo.processInfo.systemUptime
        traceLog("[dictation] phase=inputContext.activate elapsedMs=\(Int((activated - before) * 1000))")
        let requested = ProcessInfo.processInfo.systemUptime
        self.requestedAt = requested
        let delivered = NSApp.sendAction(NSSelectorFromString("startDictation:"), to: nil, from: owner.webView)
        let actionMs = Int((ProcessInfo.processInfo.systemUptime - requested) * 1000)
        traceLog("[dictation] phase=start.request delivered=\(delivered) actionMs=\(actionMs)")
        if !delivered {
            self.finish()
            let alert = NSAlert()
            alert.messageText = AskPepioAccountText.string("Enable Dictation in System Settings → Keyboard, then try again.")
            alert.beginSheetModal(for: window)
        } else if self.buttonID != nil, self.requestedAt != nil {
            // Some cycles deliver only DidEnd. Keep the stop control available until then.
            self.publish(active: true, id: id)
        }
    }

    private func stop() {
        guard let owner, self.pendingStop == nil else { return }
        let delivered = NSApp.sendAction(NSSelectorFromString("stopDictation:"), to: NSApp, from: owner.webView)
        traceLog("[dictation] phase=stop delivered=\(delivered)")
        guard self.buttonID != nil else { return }
        self.pendingStop = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(400))
            guard !Task.isCancelled, let self else { return }
            defer {
                if !Task.isCancelled { self.pendingStop = nil }
            }
            guard let owner = self.owner, owner.webView.window?.isKeyWindow == true,
                  owner.hasCurrentBrowserSession, self.buttonID != nil else { return }
            let selector = NSSelectorFromString("_stopDictation:")
            if let context = self.editorContext ?? self.inputContext, context.responds(to: selector) {
                traceLog("[dictation] phase=stop.inputContext")
                _ = context.perform(selector, with: owner.webView)
            } else {
                traceLog("[dictation] phase=stop.retry")
                NSApp.sendAction(NSSelectorFromString("stopDictation:"), to: NSApp, from: owner.webView)
            }
            // AppKit can accept both actions without sending either lifecycle event.
            // Give a late start time to arrive. Never infer an end for confirmed dictation.
            guard self.requestedAt != nil else { return }
            try? await Task.sleep(for: .seconds(5))
            guard !Task.isCancelled, self.stopRequested, self.requestedAt != nil else { return }
            traceLog("[dictation] phase=stop.unconfirmed")
            self.finish()
        }
    }

    @objc private func didStart(_: Notification) {
        guard self.owner?.webView.window?.isKeyWindow == true, self.pendingStart == nil,
              self.owner?.hasCurrentBrowserSession == true, let id = self.buttonID else { return }
        self.inputContext = self.editorContext ?? self.inputContext
        let elapsed = self.requestedAt.map { Int((ProcessInfo.processInfo.systemUptime - $0) * 1000) }
        self.requestedAt = nil
        traceLog("[dictation] phase=started stopRequested=\(self.stopRequested) requestMs=\(elapsed ?? -1)")
        if self.stopRequested {
            self.pendingStop?.cancel()
            self.pendingStop = nil
            self.stop()
            return
        }
        self.publish(active: true, id: id)
    }

    @objc private func didEnd(_: Notification) {
        guard self.pendingStart == nil else { return }
        self.finish()
    }

    private func finish() {
        guard let id = self.buttonID else { return }
        self.pendingStart?.cancel()
        self.pendingStart = nil
        self.requestedAt = nil
        self.stopRequested = false
        self.inputContext = nil
        self.pendingStop?.cancel()
        self.pendingStop = nil
        traceLog("[dictation] phase=ended")
        self.publish(active: false, id: id)
        self.buttonID = nil
    }

    private func publish(active: Bool, id: String) {
        guard let owner, owner.hasCurrentBrowserSession else { return }
        let script = """
        window.dispatchEvent(new CustomEvent("askpepio-dictation", {
          detail: { id: \(WebViewJavaScriptSupport.jsValue(id)), active: \(active), starting: \(self.requestedAt != nil) }
        }));
        """
        owner.webView.evaluateJavaScript(
            ControlUIDocumentHost.scopedDashboardScript(script, url: owner.currentURL), completionHandler: nil)
    }
}
