import CryptoKit
import Foundation
import WebKit

/// Pin the signing key to the original native load. An old document must never
/// pick up a different workspace's key when it wakes up.
struct AskPepioDesktopSession {
    private let url: URL
    private let origin: String
    private let key: SymmetricKey

    init?(url: URL, gatewayPort: Int, owner: String) {
        guard let scheme = url.scheme, ["http", "https"].contains(scheme),
              let host = url.host, ["127.0.0.1", "localhost", "[::1]"].contains(host),
              let port = url.port, port == gatewayPort,
              let secret = owner.split(separator: "\n").dropFirst().first, secret.utf8.count == 64
        else { return nil }
        self.url = url
        self.origin = "\(scheme)://\(host):\(port)"
        self.key = SymmetricKey(data: Data(secret.utf8))
    }

    private func proof(_ purpose: String) -> String {
        let instant = String(Int(Date().timeIntervalSince1970))
        let data = Data("\(self.origin)\n\(purpose):\(instant)".utf8)
        let mac = HMAC<SHA256>.authenticationCode(for: data, using: self.key)
        return instant + "." + mac.map { String(format: "%02x", $0) }.joined()
    }

    var documentRequest: URLRequest {
        var request = URLRequest(url: self.url)
        request.setValue(self.proof("desktop"), forHTTPHeaderField: "X-AskPepio-Desktop")
        return request
    }

    /// WebKit applies the HttpOnly cookie to the same store as the document.
    /// Keep the proof out of the page's JS world and never follow a redirect.
    @MainActor func renew(in webView: WKWebView) async -> Int? {
        let status = try? await webView.callAsyncJavaScript(
            """
            if (location.origin !== originURL) return 403;
            const response = await fetch(originURL + '/__askpepio/desktop-session', {
                method: 'POST', mode: 'same-origin', credentials: 'same-origin',
                cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(5000),
                headers: { 'X-AskPepio-Desktop': proof }
            });
            if (response.status === 204) window.dispatchEvent(new Event('askpepio:gateway-activate'));
            return response.status;
            """,
            arguments: ["originURL": self.origin, "proof": self.proof("desktop-renew")],
            in: nil,
            contentWorld: .defaultClient)
        return status as? Int
    }
}
