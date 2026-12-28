import CryptoKit
import Foundation
import WebKit

/// Pin the signing key to the original native load. An old document must never
/// pick up a different workspace's key when it wakes up.
struct AskPepioDesktopSession {
    private let url: URL
    private let origin: String
    private let key: SymmetricKey
    private let user: UUID
    private let expiresAt: TimeInterval?
    private let legacy: Bool

    init?(url: URL, gatewayPort: Int, owner: String, account: DesktopAccount.Session) {
        let fields = owner.components(separatedBy: "\n")
        guard let scheme = url.scheme, ["http", "https"].contains(scheme),
              let host = url.host, ["127.0.0.1", "localhost", "[::1]"].contains(host),
              let port = url.port, port == gatewayPort,
              fields.count >= 2, fields[0] == account.user.uuidString.lowercased(),
              fields[1].utf8.count == 64, !account.token.isEmpty
        else { return nil }
        self.url = url
        self.origin = "\(scheme)://\(host):\(port)"
        self.key = SymmetricKey(data: Data(fields[1].utf8))
        self.user = account.user
        self.expiresAt = account.accessExpiresAt
        self.legacy = account.accessExpiresAt == nil && account.accessRefreshLeftDays == nil
    }

    func matches(_ current: Self) -> Bool {
        self.user == current.user && self.key == current.key && self.origin == current.origin
    }

    // Keep the original proof for a previous Gateway during an overwrite install.
    // The additional signature binds the deadline to the same load or renewal.
    private func headers(_ purpose: String) -> [String: String] {
        let instant = String(Int(Date().timeIntervalSince1970))
        func sign(_ value: String) -> String {
            let data = Data("\(self.origin)\n\(purpose):\(value)".utf8)
            let mac = HMAC<SHA256>.authenticationCode(for: data, using: self.key)
            return mac.map { String(format: "%02x", $0) }.joined()
        }
        var result = ["X-AskPepio-Desktop": instant + "." + sign(instant)]
        // Pre-expiry Keychain records do not establish a no-expiry policy.
        if !self.legacy {
            let expiry = self.expiresAt.map { String(Int($0 * 1000)) } ?? "session"
            result["X-AskPepio-Desktop-Access"] = expiry + "." + sign(instant + ":" + expiry)
        }
        return result
    }

    var documentRequest: URLRequest {
        var request = URLRequest(url: self.url)
        request.allHTTPHeaderFields = self.headers("desktop")
        return request
    }

    enum Renewal: Equatable {
        case retired
        case response(Int)

        func nextDelay(retried: Bool) -> Duration? {
            switch self {
            case .retired: nil
            case .response(204): .seconds(7 * 3600)
            case .response(0): retried ? .seconds(30) : .seconds(2)
            case .response(401), .response(403): retried ? nil : .seconds(2)
            default: .seconds(30)
            }
        }
    }

    // The document uses no-referrer. WebKit otherwise sends Origin: null for
    // this POST. Keep the exception local to this same-origin, no-redirect fetch.
    static let renewalScript =
        """
        if (location.origin !== originURL) return -1;
        const response = await fetch(originURL + '/__askpepio/desktop-session', {
            method: 'POST', mode: 'same-origin', referrerPolicy: 'same-origin', credentials: 'same-origin',
            cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(5000),
            headers: signedHeaders
        });
        if (response.status === 204) {
            window.dispatchEvent(new Event('askpepio:desktop-renewed'));
            window.dispatchEvent(new Event('askpepio:gateway-activate'));
        }
        return response.status;
        """

    /// WebKit applies the HttpOnly cookie to the same store as the document.
    /// Keep the proof out of the page's JS world and never follow a redirect.
    @MainActor func renew(in webView: WKWebView) async -> Renewal {
        let grant: Self
        do {
            guard let current = try DesktopAccount.desktopSession(for: self.url),
                  self.matches(current) else { return .retired }
            if let expiry = current.expiresAt, expiry <= Date().timeIntervalSince1970 {
                // The account owner coalesces a concurrent foreground refresh.
                _ = try await DesktopAccount.authorizedSession(client: AskPepioAccounts())
                guard !Task.isCancelled, let next = try DesktopAccount.desktopSession(for: self.url),
                      self.matches(next), (next.expiresAt ?? .infinity) > Date().timeIntervalSince1970
                else { return .retired }
                grant = next
            } else {
                grant = current
            }
        } catch AskPepioAccounts.Failure.rejected(let code) where code == 401 || code == 403 {
            return .retired
        } catch {
            // Keychain can be temporarily unavailable while unlocking after sleep.
            return .response(0)
        }
        let status = try? await webView.callAsyncJavaScript(
            Self.renewalScript,
            arguments: ["originURL": self.origin, "signedHeaders": grant.headers("desktop-renew")],
            in: nil,
            contentWorld: .defaultClient)
        guard let code = status as? Int else { return .response(0) }
        return code == -1 ? .retired : .response(code)
    }
}
