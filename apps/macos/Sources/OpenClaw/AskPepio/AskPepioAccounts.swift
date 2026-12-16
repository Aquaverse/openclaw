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
    }

    struct AuditContext: Decodable {
        let auditContextId: UUID
        let orgId: UUID
        let apUserId: UUID
        let agentId: UUID
    }

    private struct Challenge: Decodable { let challengeId: UUID }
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

    private let origin: URL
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
        try await self.decode(Login.self, path: "v1/auth/login", fields: ["challenge_id": challenge.uuidString, "code": code])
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
        let data = try await self.post(path: path, fields: fields, token: token)
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        return try decoder.decode(T.self, from: data)
    }

    private func post(path: String, fields: [String: String], token: String?) async throws -> Data {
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
        return data
    }
}
