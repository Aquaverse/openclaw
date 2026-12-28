import AppKit
import Foundation
import OpenClawKit
import WebKit

/// Document lifetime and trust belong here; each presentation installs only its own capabilities.
@MainActor
final class ControlUIDocumentHost {
    let webView: DashboardWebView
    var currentURL: URL
    var auth: DashboardWindowAuth {
        didSet {
            if self.auth != oldValue { self.installNativeAuthScript() }
        }
    }

    var nativeGatewayAuthProvider: DashboardNativeGatewayAuth.Provider? {
        didSet { self.nativeGatewayAuthRevision &+= 1 }
    }

    var legacyNativeCredentials: DashboardNativeGatewayAuth.LegacyCredentials? {
        didSet { self.observeNativeStartupCredentials() }
    }

    private(set) var nativeStartupObservation: Task<Void, Never>?
    var nativeAuthScript: WKUserScript?
    private(set) var nativeGatewayAuthRevision: UInt64 = 0
    let tlsParams: GatewayTLSParams?
    let browserSessionLease: DashboardBrowserSessionStore.Lease?
    private(set) var generation: UInt64 = 0
    var sourceID = UUID().uuidString
    var hasLiveContent = false {
        didSet { if self.hasLiveContent { self.endDesktopLoad() } }
    }

    var isShowingFailurePage = false {
        didSet { if self.isShowingFailurePage { self.endDesktopLoad() } }
    }

    private var loadDelay: Task<Void, Never>?
    private var loadIndicator: NSProgressIndicator?
    private var loadStarted: ContinuousClock.Instant?

    private func endDesktopLoad() {
        self.loadDelay?.cancel()
        self.loadDelay = nil
        self.loadIndicator?.stopAnimation(nil)
        self.loadIndicator?.removeFromSuperview()
        self.loadIndicator = nil
        if let start = self.loadStarted {
            let elapsed = start.duration(to: .now) / .milliseconds(1)
            traceLog("[dashboard] desktopLoad elapsedMs=\(Int(elapsed)) ready=\(self.hasLiveContent)")
            self.loadStarted = nil
        }
    }

    // A signed navigation can wait for Gateway admission after wake. Never
    // display a snapshot from a previous account or replay pending commands.
    private func monitorDesktopLoad() {
        self.loadStarted = .now
        self.loadDelay = Task { @MainActor [weak self] in
            do { try await Task.sleep(for: .milliseconds(800)) } catch { return }
            guard let self, !Task.isCancelled, self.isAvailable(), !self.hasLiveContent,
                  !self.isShowingFailurePage else { return }
            let indicator = NSProgressIndicator()
            indicator.style = .spinning
            indicator.controlSize = .regular
            indicator.translatesAutoresizingMaskIntoConstraints = false
            self.webView.addSubview(indicator)
            NSLayoutConstraint.activate([
                indicator.centerXAnchor.constraint(equalTo: self.webView.centerXAnchor),
                indicator.centerYAnchor.constraint(equalTo: self.webView.centerYAnchor),
            ])
            self.loadIndicator = indicator
            indicator.startAnimation(nil)
        }
    }

    private(set) var pendingLoad: Task<Void, Never>?
    private var desktopSession: AskPepioDesktopSession?
    private var lastDesktopProof: ContinuousClock.Instant?
    private var desktopRenewal: Task<Void, Never>?
    var isAvailable: () -> Bool = { true }
    // A retained document may outlive its presentation while WebKit stops it.
    var isNativeAuthAvailable: () -> Bool = { false }
    var onAuthenticationFailure: ((Error) -> Void)?
    var downloads: [ObjectIdentifier: DashboardBrowserDownload] = [:]
    var expectsDownloadPolicyInterruption = false

    init(
        url: URL,
        auth: DashboardWindowAuth,
        websiteDataStore: WKWebsiteDataStore,
        tlsParams: GatewayTLSParams? = nil,
        browserSessionLease: DashboardBrowserSessionStore.Lease? = nil,
        nativeAuthProvider: DashboardNativeGatewayAuth.Provider? = nil,
        legacyNativeCredentials: DashboardNativeGatewayAuth.LegacyCredentials? = nil,
        installCapabilities: (WKUserContentController) -> Void)
    {
        self.currentURL = url
        self.auth = auth
        self.tlsParams = tlsParams
        self.browserSessionLease = browserSessionLease
        self.nativeGatewayAuthProvider = nativeAuthProvider
        self.legacyNativeCredentials = legacyNativeCredentials
        let config = WKWebViewConfiguration()
        config.websiteDataStore = websiteDataStore
        config.preferences.isElementFullscreenEnabled = true
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.preferences.tabFocusesLinks = true
        config.userContentController = WKUserContentController()
        let nativeAuthHandler = ControlUINativeGatewayAuthMessageHandler()
        config.userContentController.addScriptMessageHandler(
            nativeAuthHandler, contentWorld: .page, name: ControlUINativeGatewayAuthMessageHandler.name)
        installCapabilities(config.userContentController)
        self.webView = DashboardWebView(
            frame: NSRect(
                origin: .zero,
                size: DashboardWindowLayout.windowSize),
            configuration: config)
        // The initial WebKit canvas must not flash white before the document paints.
        self.webView.setValue(
            false,
            forKey: "drawsBackground")
        self.webView.underPageBackgroundColor = .windowBackgroundColor
        self.webView.allowsBackForwardNavigationGestures = true
        AskPepioDictationHandler.install(on: self)
        AskPepioSignOutHandler.install(on: self)
        nativeAuthHandler.owner = self
        self.registerWindowChromeHandler()
        self.installWindowChromeScript()
        self.installNativeAuthScript()
        self.observeNativeStartupCredentials()
    }

    isolated deinit {
        self.desktopRenewal?.cancel()
        self.nativeStartupObservation?.cancel()
        self.cancelDownloads()
    }

    var hasCurrentNativeStartupCredentials: Bool {
        self.retireInvalidNativeStartupCredentials()
        return self.auth.hasAcceptedNativeBinding
    }

    private func observeNativeStartupCredentials() {
        self.nativeStartupObservation?.cancel()
        self.nativeStartupObservation = nil
        self.retireInvalidNativeStartupCredentials()
        guard let credentials = self.legacyNativeCredentials,
              let waitForInvalidation = credentials.waitForInvalidation else { return }
        self.nativeStartupObservation = Task { @MainActor [weak self] in
            await waitForInvalidation()
            guard !Task.isCancelled, let self else { return }
            self.retireInvalidNativeStartupCredentials()
        }
    }

    private func retireInvalidNativeStartupCredentials() {
        guard let credentials = self.legacyNativeCredentials, !credentials.isCurrent(),
              case let .nativeDevice(gatewayUrl, token, password, accepted) = self.auth,
              accepted != nil else { return }
        // Retire only this projection, not the document, its route, or newer
        // navigation intent. The challenge provider can follow native reconnect.
        self.auth = .nativeDevice(gatewayUrl: gatewayUrl, token: token, password: password)
        self.nativeGatewayAuthRevision &+= 1
    }

    var browserSession: GatewayBrowserSession? {
        self.browserSessionLease?.session
    }

    var hasCurrentBrowserSession: Bool {
        // Account changes revoke the lease before awaited WebKit cleanup replaces the document.
        guard self.browserSessionLease?.isCurrent != false else { return false }
        do {
            try self.browserSession?.validate(for: self.currentURL)
            return true
        } catch {
            return false
        }
    }

    func load(_ url: URL) {
        self.retireInvalidNativeStartupCredentials()
        self.retirePendingLoad()
        self.hasLiveContent = false
        self.isShowingFailurePage = false
        guard let browserSessionLease else {
            guard let session = try? DesktopAccount.desktopSession(for: url) else {
                self.webView.load(URLRequest(url: url))
                return
            }
            self.monitorDesktopLoad()
            self.webView.load(session.documentRequest)
            self.desktopSession = session
            self.lastDesktopProof = .now
            self.scheduleDesktopRenewal(after: .seconds(7 * 3600))
            return
        }
        let controller = self.webView.configuration.userContentController
        self.pendingLoad = Task { @MainActor [weak self] in
            do {
                try await browserSessionLease.prepare(
                    for: url,
                    in: controller)
                guard !Task.isCancelled, let self, self.isAvailable() else { return }
                self.pendingLoad = nil
                self.webView.load(URLRequest(url: url))
            } catch {
                guard !Task.isCancelled, let self else { return }
                self.pendingLoad = nil
                self.onAuthenticationFailure?(error)
            }
        }
    }

    func recordGatewayRecovery(stage: String, code: Int, attempts: Int, elapsed: Int) {
        traceLog("[dashboard] recovery=\(stage) closeCode=\(code) attempts=\(attempts) elapsedMs=\(elapsed)")
        if stage == "transport-lost" || stage == "http-auth" {
            self.refreshDesktopSessionIfDue()
        }
    }

    func refreshDesktopSessionIfDue() {
        // Activation, wake and transport loss often arrive together.
        // Only use the grant pinned at document load, never the current account's key.
        guard self.hasLiveContent, let lastDesktopProof,
              lastDesktopProof.duration(to: .now) >= .seconds(60) else { return }
        self.lastDesktopProof = .now
        self.scheduleDesktopRenewal(after: .zero)
    }

    private func scheduleDesktopRenewal(after delay: Duration, retried: Bool = false) {
        guard let session = self.desktopSession else { return }
        self.desktopRenewal?.cancel()
        self.desktopRenewal = Task { @MainActor [weak self] in
            do { try await Task.sleep(for: delay, clock: .continuous) } catch { return }
            guard !Task.isCancelled, let self, self.isAvailable(), !self.isShowingFailurePage,
                  Self.isTrustedLinkSource(self.webView.url, dashboardURL: self.currentURL)
            else { return }
            let start = ContinuousClock.now
            self.lastDesktopProof = start
            let result = await session.renew(in: self.webView)
            guard !Task.isCancelled else { return }
            let elapsed = start.duration(to: .now) / .milliseconds(1)
            let nextDelay = result.nextDelay(retried: retried)
            let status = switch result {
            case .retired: "retired"
            case let .response(code): String(code)
            }
            traceLog("[dashboard] desktopRenewal status=\(status) elapsedMs=\(Int(elapsed)) retry=\(retried)")
            if result == .retired {
                self.desktopSession = nil
            } else if let nextDelay {
                let retry = result == .response(0) || result == .response(403) || result == .response(401)
                self.scheduleDesktopRenewal(after: nextDelay, retried: retry)
            }
            // After two denials wait for activation. Each attempt rechecks the pinned owner.
        }
    }

    func retirePendingLoad() {
        self.endDesktopLoad()
        self.desktopSession = nil
        self.lastDesktopProof = nil
        self.desktopRenewal?.cancel()
        self.desktopRenewal = nil
        self.cancelDownloads()
        self.pendingLoad?.cancel()
        self.pendingLoad = nil
    }

    func retireDocument() {
        self.cancelDownloads()
        self.generation &+= 1
        self.sourceID = UUID().uuidString
        self.hasLiveContent = false
    }

    func committed() {
        self.retireDocument()
        if self.webView.url?.scheme?.lowercased().hasPrefix("http") == true {
            self.isShowingFailurePage = false
        }
    }

    func authenticationChallenge(
        _ challenge: URLAuthenticationChallenge,
        completionHandler: @escaping @MainActor @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void)
    {
        guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let params = self.tlsParams,
              Self.isExpectedTLSAuthority(
                  host: challenge.protectionSpace.host,
                  port: challenge.protectionSpace.port,
                  dashboardURL: self.currentURL)
        else {
            completionHandler(.performDefaultHandling, nil)
            return
        }
        guard let trust = challenge.protectionSpace.serverTrust else {
            completionHandler(.cancelAuthenticationChallenge, nil)
            return
        }
        switch GatewayTLSServerTrust.evaluate(
            trust: trust,
            host: challenge.protectionSpace.host,
            port: challenge.protectionSpace.port,
            params: params)
        {
        case .accept: completionHandler(.useCredential, URLCredential(trust: trust))
        case .reject: completionHandler(.cancelAuthenticationChallenge, nil)
        }
    }

    static func isExpectedTLSAuthority(
        host: String,
        port: Int,
        dashboardURL: URL) -> Bool
    {
        GatewayTLSAuthority(url: dashboardURL)?.matches(
            host: host,
            port: port) == true
    }
}
