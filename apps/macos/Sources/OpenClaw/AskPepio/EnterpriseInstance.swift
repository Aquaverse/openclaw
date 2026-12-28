import Foundation
import OpenClawKit

extension AskPepioAccounts {
    /// One installation ID across profiles. The service scopes it by organization and member.
    static func deviceID(in root: URL = FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent(".askpepio")) throws -> String
    {
        let file = root.appendingPathComponent("device-id")
        if !FileManager.default.fileExists(atPath: file.path) {
            try FileManager.default.createDirectory(
                at: root,
                withIntermediateDirectories: true,
                attributes: [.posixPermissions: 0o700])
            do {
                try Data(UUID().uuidString.lowercased().utf8).write(to: file, options: .withoutOverwriting)
            } catch let error as CocoaError where error.code == .fileWriteFileExists {}
        }
        let raw = try String(contentsOf: file, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines)
        guard let id = UUID(uuidString: raw), id.uuid.6 >> 4 == 4, id.uuid.8 >> 6 == 2 else {
            throw Failure.configuration
        }
        return id.uuidString.lowercased()
    }
}

@MainActor
enum EnterpriseInstance {
    private struct Response: Decodable {
        let state: String
        let logoutReceipt: String?
        let nextHeartbeatSeconds: Int?
    }

    struct HeartbeatRetries {
        private(set) var count = 0

        mutating func delay(after error: Error, renewing: Bool) -> Int? {
            switch error {
            case AskPepioAccounts.Failure.rejected(401), AskPepioAccounts.Failure.rejected(403):
                break
            default:
                // A missed status update alone says nothing about the user's credentials.
                if !renewing {
                    self.count = 0
                    return 60
                }
            }
            guard self.count < 3 else { return nil }
            self.count += 1
            return 1 << self.count
        }
    }

    static func observe() async {
        let directory = DesktopAccount.loginDirectory(.current)
        guard let client = try? AskPepioAccounts(), let initial = try? DesktopAccount.session(),
              let instance = initial.instanceID, let device = try? AskPepioAccounts.deviceID() else { return }
        let changes = AsyncStream<Void>.makeStream(bufferingPolicy: .bufferingNewest(1))
        let tasks = Task {
            await self.observeTasks(client: client, instance: instance, device: device, changes: changes.continuation)
        }
        let plans = Task {
            await self.syncPlans(client: client, instance: instance, device: device, changes: changes.stream)
        }
        defer {
            changes.continuation.finish()
            tasks.cancel()
            plans.cancel()
        }
        var sequence: Int64 = 0
        var retries = HeartbeatRetries()
        var rejectedToken: String?
        while !Task.isCancelled {
            var delay = 60
            let started = ContinuousClock.now
            var stage = "session"
            var renewing = false
            var attemptedToken: String?
            do {
                guard let current = try DesktopAccount.session(), current.instanceID == instance,
                      current.ownsUnlockedWorkspace(in: directory) else { return }
                guard current.user == initial.user, current.refreshToken == initial.refreshToken else { return }
                attemptedToken = current.token
                renewing = current.needsRefresh || current.token == rejectedToken
                stage = "authorize"
                let session = try await DesktopAccount.authorizedSession(client: client, rejectedToken: rejectedToken)
                renewing = false
                attemptedToken = session.token
                rejectedToken = nil
                guard !Task.isCancelled, session.instanceID == instance, session.user == initial.user,
                      session.ownsUnlockedWorkspace(in: directory) else { return }
                sequence = max(sequence + 1, Int64(Date().timeIntervalSince1970 * 1000))
                let fields: [String: Any] = [
                    "device_id": device, "seq": sequence,
                    "machine": String(ProcessInfo.processInfo.hostName.prefix(254)),
                    "os": String(ProcessInfo.processInfo.operatingSystemVersionString.prefix(80)),
                    "agent_version": Bundle.main
                        .object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "",
                    "runtime": ControlChannel.shared.state == .connected ? "ready" : "starting",
                ]
                stage = "request"
                let data = try await client.send(
                    path: "v1/instances/heartbeat",
                    body: JSONSerialization.data(withJSONObject: fields),
                    token: session.token)
                stage = "decode"
                let decoder = JSONDecoder()
                decoder.keyDecodingStrategy = .convertFromSnakeCase
                let response = try decoder.decode(Response.self, from: data)
                if response.state == "revoked" {
                    guard !Task.isCancelled, try DesktopAccount.session()?.token == session.token else { return }
                    stage = "signout"
                    try await DesktopAccount.signOutAndReturnToLogin(receipt: response.logoutReceipt)
                    return
                }
                changes.continuation.yield()
                retries = HeartbeatRetries()
                delay = max(10, min(300, response.nextHeartbeatSeconds ?? 60))
            } catch {
                guard !Task.isCancelled else { return }
                let reason = switch error {
                case let AskPepioAccounts.Failure.rejected(status): "http-\(status)"
                case let failure as URLError: "url-\(failure.code.rawValue)"
                case is DecodingError: "invalid-response"
                default: "local"
                }
                let elapsed = AskPepioLaunchTiming.milliseconds(ContinuousClock.now - started)
                traceLog(
                    "[enterprise] heartbeat failed stage=\(stage) reason=\(reason) " +
                        "renewing=\(renewing) durationMs=\(elapsed)")
                guard let next = retries.delay(after: error, renewing: renewing) else {
                    guard let current = try? DesktopAccount.session(), current.instanceID == instance,
                          current.user == initial.user, current.token == attemptedToken,
                          current.ownsUnlockedWorkspace(in: directory) else { return }
                    traceLog("[enterprise] phase=heartbeat.relogin retries=3")
                    do {
                        try await DesktopAccount.signOutAndReturnToLogin()
                    } catch {
                        traceLog("[enterprise] phase=heartbeat.relogin.failed")
                    }
                    return
                }
                delay = next
                if retries.count >= 1 {
                    rejectedToken = attemptedToken
                    traceLog("[enterprise] phase=heartbeat.retry attempt=\(retries.count) delaySeconds=\(next)")
                }
            }
            try? await Task.sleep(for: .seconds(delay))
        }
    }
}

extension EnterpriseInstance {
    struct RunEvent: Decodable {
        let userAutomation: Bool?
        let jobId: String
        let action: String
        let runAtMs: Int64?
        let durationMs: Int64?
        let status: String?

        func report() -> [String: String]? {
            guard self.userAutomation == true, let start = self.runAtMs, start > 0 else { return nil }
            let formatter = ISO8601DateFormatter()
            formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            func stamp(_ ms: Int64) -> String {
                formatter.string(from: Date(timeIntervalSince1970: Double(ms) / 1000))
            }
            // Scheduled starts can lack a runId. Both events carry the same job and start.
            var row = ["run_id": "\(self.jobId):\(start)", "kind": "user_automation", "started_at": stamp(start)]
            switch self.action {
            case "started":
                row["status"] = "running"
            case "finished":
                guard let status, ["ok", "error", "cancelled", "failed", "timeout"].contains(status),
                      let duration = self.durationMs, duration >= 0, duration <= Int64.max - start else { return nil }
                row["status"] = status
                row["ended_at"] = stamp(start + duration)
            default:
                return nil
            }
            return row
        }
    }

    private static func syncPlans(
        client: AskPepioAccounts, instance: UUID, device: String, changes: AsyncStream<Void>) async
    {
        var uploaded: AlertSchedules?
        var revision: Int64 = 0
        let gateway = GatewayConnection.shared
        for await _ in changes {
            guard !Task.isCancelled else { return }
            guard AppStateStore.shared.connectionMode == .local,
                  let lease = await gateway.captureServerLease() else { continue }
            do {
                let jobs = try await AlertSchedules.readJobs { offset in
                    try await gateway.request(
                        method: GatewayConnection.Method.cronList.rawValue,
                        params: [
                            "userJobsOnly": AnyCodable(true), "includeDisabled": AnyCodable(false),
                            "includeDeliveryPreviews": AnyCodable(false),
                            "limit": AnyCodable(100), "offset": AnyCodable(offset),
                        ],
                        ifCurrentServerLease: lease)
                }
                let projectNames = await AlertSchedules.projectNames(for: jobs) {
                    try await gateway.request(
                        method: "projects.list", params: [:], timeoutMs: 2000, ifCurrentServerLease: lease)
                } describe: { key, agentId in
                    var params = [
                        "key": AnyCodable(key), "includeDerivedTitles": AnyCodable(false),
                        "includeLastMessage": AnyCodable(false),
                    ]
                    if let agentId { params["agentId"] = AnyCodable(agentId) }
                    return try await gateway.request(
                        method: "sessions.describe", params: params, timeoutMs: 2000, ifCurrentServerLease: lease)
                }
                let agents = OpenClawConfigFile.loadDict()["agents"] as? [String: Any]
                let defaults = agents?["defaults"] as? [String: Any]
                let plans = AlertSchedules(
                    jobs: jobs,
                    language: AskPepioAccountText.resolvedLanguage(),
                    timezone: TimeZone.current.identifier,
                    userTimezone: defaults?["userTimezone"] as? String,
                    projectNames: projectNames)
                guard plans != uploaded, !Task.isCancelled, await gateway.isCurrentServerLease(lease),
                      AppStateStore.shared.connectionMode == .local else { continue }
                guard let session = try DesktopAccount.session(), session.instanceID == instance,
                      session.ownsUnlockedWorkspace(in: DesktopAccount.loginDirectory(.current)) else { return }
                revision = max(revision + 1, Int64(Date().timeIntervalSince1970 * 1000))
                // A failed response can still mean the new revision committed.
                uploaded = nil
                _ = try await client.send(
                    path: "v1/instances/alert-schedules",
                    body: plans.body(device: device, revision: revision),
                    token: session.token)
                uploaded = plans
            } catch {
                // Keep the last complete snapshot. A later heartbeat or job change retries independently.
                traceLog("[enterprise] schedule sync failed")
            }
        }
    }

    private static func observeTasks(
        client: AskPepioAccounts, instance: UUID, device: String, changes: AsyncStream<Void>.Continuation) async
    {
        for await delivery in await GatewayConnection.shared.subscribe() {
            guard !Task.isCancelled else { return }
            guard delivery.isCurrent, AppStateStore.shared.connectionMode == .local,
                  case let .event(event) = delivery.push, event.event == "cron" else { continue }
            changes.yield()
            guard let payload = event.payload, let data = try? JSONEncoder().encode(payload),
                  let run = try? JSONDecoder().decode(RunEvent.self, from: data).report() else { continue }
            do {
                let session = try await DesktopAccount.authorizedSession(client: client)
                guard session.instanceID == instance, delivery.isCurrent,
                      session.ownsUnlockedWorkspace(in: DesktopAccount.loginDirectory(.current)) else { return }
                let body = try JSONSerialization.data(withJSONObject: ["device_id": device, "runs": [run]])
                _ = try await client.send(path: "v1/instances/task-runs", body: body, token: session.token)
            } catch {
                traceLog("[enterprise] task report failed")
            }
        }
    }
}
