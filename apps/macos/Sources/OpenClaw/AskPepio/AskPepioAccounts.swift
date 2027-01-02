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
        let instanceId: UUID?
        let agentId: UUID?
        let orgId: UUID?
    }

    struct AuditContext: Decodable {
        let auditContextId: UUID
        let orgId: UUID
        let apUserId: UUID
        let agentId: UUID
    }

    struct Organization: Decodable {
        let name: String
        let orgId: UUID?
        let ticket: String?
    }

    struct Challenge: Decodable {
        let challengeId: UUID?
        let organizations: [Organization]?

        // Older servers bind the code before returning it. Discovery can supply
        // a display name, never a new choice or a replacement challenge.
        func withLegacyOrganization(ticket: String?, discover: () async throws -> Challenge) async -> Challenge {
            guard let challengeId, organizations == nil, ticket == nil,
                  let rows = try? await discover().organizations, rows.count == 1, let org = rows.first
            else { return self }
            return Challenge(challengeId: challengeId, organizations: [
                Organization(name: org.name, orgId: org.orgId, ticket: nil),
            ])
        }

        var confirmedOrganization: Organization? {
            guard self.challengeId != nil, self.organizations?.count == 1 else { return nil }
            return self.organizations?.first
        }
    }
    private final class RedirectPolicy: NSObject, URLSessionTaskDelegate {
        func urlSession(_: URLSession, task: URLSessionTask, didFinishCollecting metrics: URLSessionTaskMetrics) {
            guard let path = task.originalRequest?.url?.path,
                  ["code", "login", "login/result", "session", "refresh"].contains(where: { path.hasSuffix("/v1/auth/" + $0) })
            else { return }
            let operation = task.originalRequest?.url?.lastPathComponent ?? "unknown"
            func ms(_ start: Date?, _ end: Date?) -> String {
                guard let start, let end else { return "na" }
                return String(Int(max(0, end.timeIntervalSince(start) * 1000)))
            }
            for (index, t) in metrics.transactionMetrics.enumerated() {
                // connectEnd includes TLS. Stop the transport timer at the start of the handshake.
                let fields = [
                    "operation=\(operation)", "attempt=\(index + 1)", "reused=\(t.isReusedConnection)",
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

    struct Identity: Decodable, Sendable {
        let apUserId: UUID
        let orgId: String?
        let instanceId: String?
    }

    struct Registration: Decodable {
        let instanceId: UUID
        let agentId: UUID
    }

    func registerDevice(_ token: String) async throws -> Registration {
        try await self.decode(Registration.self, path: "v1/instances/register",
                              fields: ["device_id": Self.deviceID()], token: token)
    }

    func sessionOwner(_ token: String) async throws -> Identity {
        try await self.decode(Identity.self, path: "v1/auth/session", fields: [:], token: token)
    }

    func requestCode(email: String, ticket: String?) async throws -> Challenge {
        var fields = ["email": email, "language": AskPepioAccountText.resolvedLanguage()]
        fields["organization_selection"] = "login"
        fields["organization_ticket"] = ticket
        let issued = try await self.decode(Challenge.self, path: "v1/auth/code", fields: fields)
        let result = await issued.withLegacyOrganization(ticket: ticket) {
            try await self.decode(Challenge.self, path: "v1/auth/organizations", fields: ["email": email])
        }
        let source = issued.organizations == nil ? "legacy" : "code"
        await MainActor.run {
            traceLog("[account] organization source=\(source) count=\(result.organizations?.count ?? 0)")
        }
        return result
    }

    func login(challenge: UUID, code: String, ticket: String?) async throws -> Login {
        struct Pending: Decodable {
            let claim: String?
            let retryAfterSeconds: Int?
        }
        let device = try Self.deviceID()
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        var fields = ["challenge_id": challenge.uuidString, "code": code, "device_id": device]
        fields["organization_ticket"] = ticket
        var data = try await self.post(path: "v1/auth/login", fields: fields, token: nil)
        let deadline = ContinuousClock.now.advanced(by: .seconds(90))
        while true {
            let pending = try decoder.decode(Pending.self, from: data)
            guard let claim = pending.claim else { return try decoder.decode(Login.self, from: data) }
            guard !claim.isEmpty, ContinuousClock.now < deadline else { throw Failure.transport }
            try await Task.sleep(for: .seconds(max(1, min(10, pending.retryAfterSeconds ?? 2))))
            data = try await self.post(path: "v1/auth/login/result", fields: [
                "claim": claim, "device_id": device,
            ], token: nil)
        }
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
        try await self.send(path: path, body: JSONEncoder().encode(fields), token: token)
    }

    func send(path: String, body: Data, token: String?) async throws -> Data {
        var request = URLRequest(url: self.origin.appendingPathComponent(path))
        request.timeoutInterval = path == "v1/auth/logout" ? 5 : 60
        if path == "v1/auth/organizations" { request.timeoutInterval = 3 }
        // The session endpoint only reads identity. Never shorten token rotation or login writes.
        if path == "v1/auth/session" { request.timeoutInterval = 10 }
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if let token { request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
        request.httpBody = body
        let session = URLSession(configuration: .ephemeral, delegate: RedirectPolicy(), delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }
        let (data, response) = try await session.data(for: request)
        guard let response = response as? HTTPURLResponse else { throw Failure.transport }
        guard (200..<300).contains(response.statusCode) else { throw Failure.rejected(response.statusCode) }
        return data
    }
}
