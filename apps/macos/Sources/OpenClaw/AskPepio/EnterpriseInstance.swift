import Foundation

extension AskPepioAccounts {
    // One installation ID across profiles. The service scopes it by organization and member.
    static func deviceID(in root: URL = FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent(".askpepio")) throws -> String
    {
        let file = root.appendingPathComponent("device-id")
        if !FileManager.default.fileExists(atPath: file.path) {
            try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true,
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

    static func observe() async {
        let directory = DesktopAccount.loginDirectory(.current)
        guard let client = try? AskPepioAccounts(), let initial = try? DesktopAccount.session(),
              let instance = initial.instanceID, let device = try? AskPepioAccounts.deviceID() else { return }
        let tasks = Task { await self.observeTasks(client: client, instance: instance, device: device) }
        defer { tasks.cancel() }
        var sequence: Int64 = 0
        while !Task.isCancelled {
            var delay = 60
            do {
                guard let current = try DesktopAccount.session(), current.instanceID == instance,
                      current.ownsUnlockedWorkspace(in: directory) else { return }
                let session = try await DesktopAccount.authorizedSession(client: client)
                guard session.instanceID == instance, session.ownsUnlockedWorkspace(in: directory) else { return }
                sequence = max(sequence + 1, Int64(Date().timeIntervalSince1970 * 1000))
                let fields: [String: Any] = [
                    "device_id": device, "seq": sequence,
                    "machine": String(ProcessInfo.processInfo.hostName.prefix(254)),
                    "os": String(ProcessInfo.processInfo.operatingSystemVersionString.prefix(80)),
                    "agent_version": Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "",
                    "runtime": ControlChannel.shared.state == .connected ? "ready" : "starting",
                ]
                let data = try await client.send(path: "v1/instances/heartbeat",
                    body: JSONSerialization.data(withJSONObject: fields), token: session.token)
                let decoder = JSONDecoder()
                decoder.keyDecodingStrategy = .convertFromSnakeCase
                let response = try decoder.decode(Response.self, from: data)
                if response.state == "revoked" {
                    guard try DesktopAccount.session()?.token == session.token else { return }
                    try await DesktopAccount.signOutAndReturnToLogin(receipt: response.logoutReceipt)
                    return
                }
                delay = max(10, min(300, response.nextHeartbeatSeconds ?? 60))
            } catch {
                traceLog("[enterprise] heartbeat failed")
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
            guard userAutomation == true, let start = self.runAtMs, start > 0 else { return nil }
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

    private static func observeTasks(client: AskPepioAccounts, instance: UUID, device: String) async {
        for await delivery in await GatewayConnection.shared.subscribe() {
            guard !Task.isCancelled else { return }
            guard delivery.isCurrent, AppStateStore.shared.connectionMode == .local,
                  case let .event(event) = delivery.push, event.event == "cron",
                  let payload = event.payload, let data = try? JSONEncoder().encode(payload),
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
