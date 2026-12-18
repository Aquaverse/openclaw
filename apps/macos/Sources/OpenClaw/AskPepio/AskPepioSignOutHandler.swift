import AppKit
import OpenClawKit
import WebKit

@MainActor
final class AskPepioSignOutHandler: NSObject, WKScriptMessageHandler {
    weak var owner: ControlUIDocumentHost?
    private var isSigningOut = false

    static func install(on owner: ControlUIDocumentHost) {
        guard DesktopAccount.enabled, let host = owner.currentURL.host,
              LoopbackHost.isLoopbackHost(host) else { return }
        let handler = AskPepioSignOutHandler()
        handler.owner = owner
        owner.webView.configuration.userContentController.add(handler, name: "askPepioSignOut")
    }

    func userContentController(_: WKUserContentController, didReceive message: WKScriptMessage) {
        guard !self.isSigningOut, let owner, message.webView === owner.webView,
              message.frameInfo.isMainFrame, let host = owner.currentURL.host,
              LoopbackHost.isLoopbackHost(host), owner.hasCurrentBrowserSession,
              ControlUIDocumentHost.isTrustedLinkSource(message.frameInfo.request.url, dashboardURL: owner.currentURL),
              let window = owner.webView.window else { return }

        let language = (message.body as? [String: String])?["language"]
        self.isSigningOut = true
        Task { @MainActor in
            defer { self.isSigningOut = false }
            let alert = NSAlert()
            alert.messageText = AskPepioAccountText.string("Sign out of AskPepio?", language: language)
            alert.informativeText = AskPepioAccountText.string(
                "Signing out stops the local service for this account. Your conversations and tasks will be kept.",
                language: language)
            if let session = try? DesktopAccount.session(),
               session.ownsUnlockedWorkspace(in: DesktopAccount.loginDirectory(.current))
            {
                alert.informativeText = session.email + "\n\n" + alert.informativeText
            }
            alert.addButton(withTitle: AskPepioAccountText.string("Cancel", language: language))
            alert.addButton(withTitle: AskPepioAccountText.string("Sign out", language: language))
            guard await alert.beginSheetModal(for: window) == .alertSecondButtonReturn else { return }
            do {
                try await DesktopAccount.signOutAndReturnToLogin()
            } catch {
                let failure = NSAlert()
                failure.messageText = AskPepioAccountText.string(
                    "Could not sign out. Please try again.",
                    language: language)
                failure.informativeText = (error as? DesktopAccount.Failure)?.message(language: language) ?? error
                    .localizedDescription
                await failure.beginSheetModal(for: window)
            }
        }
    }
}
