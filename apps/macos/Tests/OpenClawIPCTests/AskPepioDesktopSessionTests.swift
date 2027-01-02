import CryptoKit
import Foundation
import Testing
@testable import OpenClaw

struct AskPepioDesktopSessionTests {
    @Test func retriesTransientLaunchIdentityReadsOnly() {
        #expect(DesktopAccount.retryIdentityRead(.timedOut))
        #expect(DesktopAccount.retryIdentityRead(.networkConnectionLost))
        #expect(!DesktopAccount.retryIdentityRead(.cancelled))
        #expect(!DesktopAccount.retryIdentityRead(.serverCertificateUntrusted))
        #expect(!DesktopAccount.retryIdentityRead(.userAuthenticationRequired))
    }

    @Test func followsAccountExpiryAndPinsTheOriginalOwner() throws {
        let url = try #require(URL(string: "http://127.0.0.1:17777/plugin"))
        let user = UUID()
        let secret = String(repeating: "a", count: 64)
        var account = DesktopAccount.Session(
            user: user, email: "a@example.org", token: "synthetic-access",
            accessExpiresAt: 2000000000, refreshToken: "synthetic-refresh", accessRefreshLeftDays: 10)
        func grant(_ owner: UUID, _ key: String) -> AskPepioDesktopSession? {
            AskPepioDesktopSession(
                url: url, gatewayPort: 17777, owner: owner.uuidString.lowercased() + "\n" + key,
                account: account)
        }
        let first = try #require(grant(user, secret))
        let request = first.documentRequest
        let headers = try #require(request.allHTTPHeaderFields)
        #expect(!headers.values.contains { $0.contains("synthetic") })
        let proof = try #require(request.value(forHTTPHeaderField: "X-AskPepio-Desktop"))
        let instant = try #require(proof.split(separator: ".").first)
        let data = Data("http://127.0.0.1:17777\ndesktop:\(instant):2000000000000".utf8)
        let mac = HMAC<SHA256>.authenticationCode(for: data, using: SymmetricKey(data: Data(secret.utf8)))
        let expected = "2000000000000." + mac.map { String(format: "%02x", $0) }.joined()
        #expect(request.value(forHTTPHeaderField: "X-AskPepio-Desktop-Access") == expected)
        #expect(grant(UUID(), secret) == nil)
        let switched = try #require(grant(user, String(repeating: "b", count: 64)))
        #expect(!first.matches(switched))
        account.accessExpiresAt = nil
        let unlimited = try #require(grant(user, secret))
        #expect(first.matches(unlimited))
        #expect(unlimited.documentRequest.value(forHTTPHeaderField: "X-AskPepio-Desktop-Access")?.hasPrefix("session.") == true)
        account.accessRefreshLeftDays = nil
        let legacy = try #require(grant(user, secret))
        #expect(legacy.documentRequest.value(forHTTPHeaderField: "X-AskPepio-Desktop-Access") == nil)
    }

    @Test func retriesOnlyTransientDenialsAndPreservesOrigin() {
        typealias Renewal = AskPepioDesktopSession.Renewal
        #expect(Renewal.retired.nextDelay(retried: false) == nil)
        #expect(Renewal.response(403).nextDelay(retried: false) == .seconds(2))
        #expect(Renewal.response(403).nextDelay(retried: true) == nil)
        #expect(Renewal.response(0).nextDelay(retried: false) == .seconds(2))
        #expect(Renewal.response(0).nextDelay(retried: true) == .seconds(30))
        #expect(Renewal.response(204).nextDelay(retried: true) == .seconds(7 * 3600))
        #expect(AskPepioDesktopSession.renewalScript.contains("askpepio:desktop-renewed"))
        #expect(AskPepioDesktopSession.renewalScript.contains("referrerPolicy: 'same-origin'"))
    }
}
