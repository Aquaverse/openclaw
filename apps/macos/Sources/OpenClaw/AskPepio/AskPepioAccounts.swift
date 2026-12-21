import CryptoKit
import Foundation

/// Wire client for the local desktop sign-in owner. Session and inference credentials have separate types.
struct AskPepioAccounts {
    struct ModelLimits: Codable {
        let maxInputTokens: Int?
        let maxOutputTokens: Int?
    }

    struct Login: Decodable {
        let apUserId: UUID
        let email: String
        let accessToken: String
        let refreshToken: String
        let refreshExpiresAt: TimeInterval?
        let accessExpiresAt: TimeInterval?
        let accessRefreshLeftDays: Int?
        let modelConfigurations: [String: ModelLimits]?
        let models: [String]
        let virtualKey: String
        let keyId: String?
        let keyAction: String?
        let instanceId: UUID?
        let bindingVersion: Int?

        func validateCredential() throws {
            // Legacy mode can register an instance while still returning a shared key.
            guard self.keyId != nil || self.keyAction != nil || self.bindingVersion != nil else { return }
            let digest = SHA256.hash(data: Data(self.virtualKey.utf8)).map { String(format: "%02x", $0) }.joined()
            guard self.instanceId != nil, self.keyAction == "install", self.keyId == digest,
                  (self.bindingVersion ?? 0) > 0 else { throw Failure.transport }
        }
    }

    struct AuditContext: Decodable {
        let auditContextId: UUID
        let orgId: UUID
        let apUserId: UUID
        let agentId: UUID
    }

    private struct Challenge: Decodable { let challengeId: UUID }
    private struct Pending: Decodable {
        let claim: String
        let retryAfterSeconds: Int
    }

    static func deviceID(in root: URL) throws -> UUID {
        let file = root.appendingPathComponent("device-id")
        let manager = FileManager.default
        if !manager.fileExists(atPath: file.path) {
            try manager.createDirectory(at: root, withIntermediateDirectories: true,
                                        attributes: [.posixPermissions: 0o700])
            let pending = root.appendingPathComponent(".device-id-" + UUID().uuidString)
            let contents = Data(UUID().uuidString.lowercased().utf8)
            guard manager.createFile(atPath: pending.path, contents: contents,
                                     attributes: [.posixPermissions: 0o600]) else { throw Failure.configuration }
            defer { try? manager.removeItem(at: pending) }
            do {
                try manager.linkItem(at: pending, to: file)
            } catch CocoaError.fileWriteFileExists {}
        }
        let text = try String(contentsOf: file, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines)
        guard let id = UUID(uuidString: text), id.uuid.6 >> 4 == 4, id.uuid.8 >> 6 == 2 else {
            throw Failure.configuration
        }
        return id
    }
    private final class RedirectPolicy: NSObject, URLSessionTaskDelegate {
        func urlSession(_: URLSession, task: URLSessionTask, didFinishCollecting metrics: URLSessionTaskMetrics) {
            guard task.originalRequest?.url?.lastPathComponent == "session" else { return }
            func ms(_ start: Date?, _ end: Date?) -> String {
                guard let start, let end else { return "na" }
                return String(Int(max(0, end.timeIntervalSince(start) * 1000)))
            }
            for (index, t) in metrics.transactionMetrics.enumerated() {
                // connectEnd includes TLS. Stop the transport timer at the start of the handshake.
                let fields = [
                    "attempt=\(index + 1)", "reused=\(t.isReusedConnection)",
                    "dnsMs=\(ms(t.domainLookupStartDate, t.domainLookupEndDate))",
                    "connectMs=\(ms(t.connectStartDate, t.secureConnectionStartDate ?? t.connectEndDate))",
                    "tlsMs=\(ms(t.secureConnectionStartDate, t.secureConnectionEndDate))",
                    "sendMs=\(ms(t.requestStartDate, t.requestEndDate))",
                    "waitMs=\(ms(t.requestEndDate, t.responseStartDate))",
                    "receiveMs=\(ms(t.responseStartDate, t.responseEndDate))",
                    "status=\((t.response as? HTTPURLResponse)?.statusCode ?? 0)",
                ].joined(separator: " ")
                Task { @MainActor in traceLog("[startup] phase=account.http " + fields) }
            }
        }

        func urlSession(
            _: URLSession, task _: URLSessionTask, willPerformHTTPRedirection _: HTTPURLResponse,
            newRequest _: URLRequest, completionHandler: @escaping (URLRequest?) -> Void)
        {
            completionHandler(nil)
        }
    }

    enum Failure: Error {
        case configuration, transport, rejected(Int)
    }

    let origin: URL
    init(bundle: Bundle = .main) throws {
        guard let file = bundle.url(forResource: "askpepio-accounts", withExtension: "url"),
              let value = try? String(contentsOf: file, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines),
              let parts = URLComponents(string: value), parts.scheme == "https", parts.host != nil,
              parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil,
              let url = parts.url
        else { throw Failure.configuration }
        self.origin = url
    }

    private struct Identity: Decodable { let apUserId: UUID }

    func sessionOwner(_ token: String) async throws -> UUID {
        try await self.decode(Identity.self, path: "v1/auth/session", fields: [:], token: token).apUserId
    }

    func requestCode(email: String) async throws -> UUID {
        try await self.decode(
            Challenge.self, path: "v1/auth/code",
            fields: ["email": email, "language": AskPepioAccountText.resolvedLanguage()]).challengeId
    }

    func login(challenge: UUID, code: String) async throws -> Login {
        let root = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".askpepio")
        let device = try Self.deviceID(in: root).uuidString.lowercased()
        var fields = ["challenge_id": challenge.uuidString, "code": code, "device_id": device]
        var path = "v1/auth/login"
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        for _ in 0..<30 {
            try Task.checkCancellation()
            let (data, status) = try await self.post(path: path, fields: fields, token: nil)
            if status == 200 {
                let login = try decoder.decode(Login.self, from: data)
                try login.validateCredential()
                return login
            }
            guard status == 202 else { throw Failure.transport }
            let pending = try decoder.decode(Pending.self, from: data)
            fields = ["claim": pending.claim, "device_id": device]
            path = "v1/auth/login/result"
            try await Task.sleep(for: .seconds(min(10, max(1, pending.retryAfterSeconds))))
        }
        throw Failure.transport
    }

    struct Access: Decodable {
        let accessToken: String
        let accessExpiresAt: TimeInterval?
        let accessRefreshLeftDays: Int?
    }

    func refresh(_ token: String) async throws -> Access {
        try await self.decode(Access.self, path: "v1/auth/refresh", fields: ["refresh_token": token])
    }

    @MainActor func auditContext(agent: UUID) async throws -> AuditContext {
        let session = try await DesktopAccount.authorizedSession(client: self)
        return try await self.decode(AuditContext.self, path: "v1/audit/contexts",
                                     fields: ["agent_id": agent.uuidString], token: session.token)
    }

    func logout(session: DesktopAccount.Session) async throws {
        let fields = session.refreshToken.map { ["refresh_token": $0] } ?? [:]
        _ = try await self.post(path: "v1/auth/logout", fields: fields, token: session.token)
    }

    private func decode<T: Decodable>(
        _: T.Type, path: String, fields: [String: String] = [:], token: String? = nil) async throws -> T
    {
        let (data, _) = try await self.post(path: path, fields: fields, token: token)
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        return try decoder.decode(T.self, from: data)
    }

    private func post(path: String, fields: [String: String], token: String?) async throws -> (Data, Int) {
        var request = URLRequest(url: self.origin.appendingPathComponent(path))
        request.timeoutInterval = path == "v1/auth/logout" ? 5 : 60
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if let token { request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
        request.httpBody = try JSONEncoder().encode(fields)
        let session = URLSession(configuration: .ephemeral, delegate: RedirectPolicy(), delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }
        let (data, response) = try await session.data(for: request)
        guard let response = response as? HTTPURLResponse else { throw Failure.transport }
        guard (200..<300).contains(response.statusCode) else { throw Failure.rejected(response.statusCode) }
        return (data, response.statusCode)
    }
}
