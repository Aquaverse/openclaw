import Foundation
import Testing
@testable import OpenClaw

struct AskPepioEnterpriseTests {
    @MainActor @Test func legacySessionOnlyRecoversItsOwnVerifiedInstance() throws {
        let user = UUID(), instance = UUID()
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        let identity = try decoder.decode(AskPepioAccounts.Identity.self, from: Data(
            #"{"ap_user_id":"\#(user)","instance_id":"\#(instance)"}"#.utf8))
        var old = DesktopAccount.Session(user: user, email: "a@example.com", token: "test", refreshToken: "test")
        let legacy = AskPepioAccounts.Identity(apUserId: user, orgId: UUID().uuidString, instanceId: nil)
        #expect(old.needsRegistration(legacy))
        #expect(!old.needsRegistration(.init(apUserId: user, orgId: nil, instanceId: nil)))
        #expect(!old.needsRegistration(.init(apUserId: UUID(), orgId: legacy.orgId, instanceId: nil)))
        let repaired = try old.verified(with: identity)
        #expect(!repaired.needsRegistration(legacy))
        #expect(repaired.instanceID == instance)
        #expect(try repaired.verified(with: .init(apUserId: user, orgId: nil, instanceId: nil)).instanceID == instance)
        old.instanceID = UUID()
        #expect(try old.verified(with: identity).instanceID == nil)
        #expect(throws: AskPepioAccounts.Failure.self) {
            try old.verified(with: .init(apUserId: UUID(), orgId: nil, instanceId: nil))
        }
    }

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

    @Test func reportingGrantIsSeparateAndDeviceBound() throws {
        let origin = try #require(URL(string: "https://accounts.invalid"))
        let instance = UUID()
        let base = DesktopAccount.accountGrants(origin: origin, refresh: "fixture-refresh", instanceID: nil)
        let managed = DesktopAccount.accountGrants(origin: origin, refresh: "fixture-refresh", instanceID: instance)
        #expect(base.count == 5)
        #expect(Array(managed.prefix(5)) == base)
        #expect(managed[3] == "a2c892245d709bdbfe5b4f2e038276e7bca5af161f2abaf3d2a0bd90c57cc402")
        #expect(managed[4] == "c47ebb72439a661323f9f8e8890345c718e28cfeb12d9deb4f7b7f457feae0ab")
        #expect(managed[5] == "49bdf1b5d4bd61114a50763ccbc7279bfb422539e13a36a867ab3d1376cff86d")
        #expect(managed[6] == instance.uuidString.lowercased())
        #expect(["zh-CN", "en"].contains(managed[7]))
        #expect(!managed.joined().contains("fixture-refresh"))
    }
}
