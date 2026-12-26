import Foundation
import Testing
@testable import OpenClaw

struct AskPepioEnterpriseTests {
    @Test func localizedDashboardMenus() {
        for (key, chinese) in [
            ("Navigate", "导航"), ("Forward", "前进"), ("Gateways", "网关"), ("Manage Gateways…", "管理网关…"),
        ] {
            #expect(AskPepioAccountText.string(key, language: "zh-Hans-CN") == chinese)
            #expect(AskPepioAccountText.string(key, language: "en-US") == key)
        }
    }

    @Test func localizedOrganizationLogin() {
        for (key, chinese) in [
            ("Organization", "企业"),
            ("Choose an organization", "请选择企业"),
            ("Choose your organization, then enter the code.", "请选择要登录的企业，再输入验证码。"),
            ("This email does not have sign-in access. Check the address or contact your administrator.",
             "该邮箱暂无登录权限。请检查邮箱地址，如需开通权限，请联系企业管理员。"),
        ] {
            #expect(AskPepioAccountText.string(key, language: "zh-Hans-CN") == chinese)
            #expect(AskPepioAccountText.string(key, language: "en-US") == key)
        }
    }

    @Test func organizationIsConfirmedOnlyAfterCodeIssuance() throws {
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        let id = UUID()
        let issued = UUID()
        func read(_ json: String) throws -> AskPepioAccounts.Challenge {
            try decoder.decode(AskPepioAccounts.Challenge.self, from: Data(json.utf8))
        }
        let single = try read(#"{"challenge_id":"\#(issued)","organizations":[{"org_id":"\#(id)","name":"Alpha"}]}"#)
        #expect(single.confirmedOrganization?.orgId == id)
        #expect(single.confirmedOrganization?.name == "Alpha")
        let multiple = try read(#"{"challenge_id":"\#(issued)","organizations":[{"name":"Alpha","ticket":"a"},{"name":"Beta","ticket":"b"}]}"#)
        #expect(multiple.challengeId == issued)
        #expect(multiple.confirmedOrganization == nil)
        #expect(multiple.organizations?.compactMap(\.ticket) == ["a", "b"])
        let legacy = try read(#"{"challenge_id":"\#(issued)"}"#)
        #expect(legacy.confirmedOrganization == nil)
        #expect(legacy.challengeId == issued)
    }

    @Test func legacyNameCannotChangeIssuedCode() async {
        let issued = AskPepioAccounts.Challenge(challengeId: UUID(), organizations: nil)
        let result = await issued.withLegacyOrganization(ticket: nil) {
            .init(challengeId: nil, organizations: [.init(name: "Alpha", orgId: nil, ticket: "discovery")])
        }
        #expect(result.challengeId == issued.challengeId)
        #expect(result.confirmedOrganization?.name == "Alpha")
        #expect(result.confirmedOrganization?.ticket == nil)
        let fallback = await issued.withLegacyOrganization(ticket: nil) { throw URLError(.timedOut) }
        #expect(fallback.challengeId == issued.challengeId)
        for options in [result.organizations, []] {
            let current = AskPepioAccounts.Challenge(challengeId: UUID(), organizations: options)
            _ = await current.withLegacyOrganization(ticket: nil) {
                Issue.record("Current services do not need discovery")
                return issued
            }
        }
    }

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
