import Foundation
import Testing
@testable import OpenClaw

struct AskPepioEnterpriseTests {
    @Test func installationIdentitySurvivesSwitches() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let id = try AskPepioAccounts.deviceID(in: root)
        #expect(try AskPepioAccounts.deviceID(in: root) == id)
        #expect(try AskPepioAccounts.deviceID(in: root.appendingPathComponent("other")) != id)
        try Data("bad-id".utf8).write(to: root.appendingPathComponent("device-id"))
        #expect(throws: AskPepioAccounts.Failure.self) { try AskPepioAccounts.deviceID(in: root) }
    }

    @Test func heartbeatRetriesOnlyAuthenticationFailures() {
        var retries = EnterpriseInstance.HeartbeatRetries()
        let offline = URLError(.notConnectedToInternet)
        #expect(retries.delay(after: offline, renewing: false) == 60)
        #expect(retries.delay(after: AskPepioAccounts.Failure.rejected(401), renewing: false) == 2)
        #expect(retries.delay(after: offline, renewing: true) == 4)
        #expect(retries.delay(after: AskPepioAccounts.Failure.rejected(403), renewing: false) == 8)
        #expect(retries.delay(after: offline, renewing: true) == nil)
        retries = .init()
        #expect(retries.delay(after: AskPepioAccounts.Failure.rejected(503), renewing: false) == 60)
        #expect(retries.delay(after: offline, renewing: true) == 2)
    }

    @MainActor @Test func onlyUserRunsAreReported() throws {
        func report(_ action: String, _ user: Bool, _ status: String) -> [String: String]? {
            EnterpriseInstance.RunEvent(userAutomation: user, jobId: "fixture", action: action,
                runAtMs: 1750000000123, durationMs: 500, status: status).report()
        }
        #expect(report("started", false, "ok") == nil)
        #expect(report("finished", true, "skipped") == nil)
        #expect(report("scheduled", true, "ok") == nil)
        let start = try #require(report("started", true, "ok"))
        let end = try #require(report("finished", true, "error"))
        #expect(start["run_id"] == end["run_id"])
        #expect(start["started_at"] == end["started_at"])
        #expect(start["status"] == "running")
        #expect(start["ended_at"] == nil)
        #expect(end["status"] == "error")
        #expect(end["ended_at"] != nil)
    }
}
