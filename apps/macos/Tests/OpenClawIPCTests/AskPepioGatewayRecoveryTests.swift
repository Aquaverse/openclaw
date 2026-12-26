import Foundation
import Testing
@testable import OpenClaw

struct AskPepioGatewayRecoveryTests {
    private let distribution = AppDistribution(infoDictionary: ["OpenClawProductIdentityPrefix": "ai.pepio"])

    @Test func connectionCopy() {
        let distribution = AppDistribution(infoDictionary: [
            "OpenClawProductIdentityPrefix": "ai.pepio",
            "OpenClawProductDisplayName": "Ask Pepio",
        ])
        func translated(_ text: String, _ language: String = "zh-Hans") -> String {
            AskPepioAccountText.gateway(text, distribution: distribution, language: language)
        }
        #expect(translated("OpenClaw starts and monitors the Gateway on this Mac.") == "AskPepio 在此 Mac 上启动并监控 Gateway。")
        #expect(translated("Tailscale is not installed") == "未安装 Tailscale")
        #expect(translated("linked · auth 1m") == "已连接 · 1 分钟前已认证")
        #expect(translated("linked · auth unknown · check degraded · status 403") == "已连接 · 认证时间未知 · 检查异常 · 状态码 403")
        #expect(translated("Not linked — run openclaw login") == "尚未连接，请在“应用与连接”中登录。")
        #expect(translated("linked · auth 1m · OpenClaw").hasSuffix(" · AskPepio"))
        #expect(translated("Slack ready") == "Slack 已就绪")
        #expect(translated("Slack not configured") == "Slack 未配置")
        #expect(translated("Slack degraded · 403") == "Slack 异常 · 403")
        #expect(translated("linked · auth 1m", "en") == "linked · auth 1m")
    }

    @Test func freshInstallOnlyReplacesOrphanedManagedIntent() throws {
        let profile = AppProfile(environment: [:], bundledDefaultProfile: "nexus", distribution: self.distribution)
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let state = root.appendingPathComponent(".askpepio")
        let node = state.appendingPathComponent("tools/node")
        let package = node.appendingPathComponent("lib/node_modules/openclaw")
        let fm = FileManager.default
        try fm.createDirectory(at: package, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: root) }
        let executable = node.appendingPathComponent("bin/node")
        try fm.createDirectory(at: executable.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data().write(to: executable)
        try fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: executable.path)
        try Data(#"{"name":"openclaw"}"#.utf8).write(to: package.appendingPathComponent("package.json"))
        let entry = package.appendingPathComponent("openclaw.mjs")
        let saved = try JSONSerialization.data(withJSONObject: [
            "prefix": [executable.path, package.appendingPathComponent("dist/index.js").path],
            "usesGeneratedEnvironment": true,
        ])
        func orphaned(_ data: Data) -> Bool {
            GatewayLaunchAgentManager.accountResumeDecision(data, stateDirectory: state, profile: profile).rebuild
        }
        func signOut(_ data: Data, migrating: Bool = false) -> Bool {
            GatewayLaunchAgentManager.canDiscardOrphanOnSignOut(
                data, stateDirectory: state, profile: profile, migrationPending: migrating)
        }
        #expect(!orphaned(saved))
        #expect(!signOut(saved))
        try Data().write(to: entry)
        #expect(throws: GatewayHostingError.self) {
            try GatewayLaunchAgentManager.retainedServiceIntent(from: saved, stateDirectory: state, profile: profile)
        }
        #expect(orphaned(saved))
        let previous = state.appendingPathComponent("runtime/previous")
        let oldEntry = previous.appendingPathComponent("lib/node_modules/openclaw/dist/index.js")
        for relative in ["runtime/service/bun", "runtime/previous/bin/bun"] {
            let bun = state.appendingPathComponent(relative)
            let retained = try GatewayLaunchAgentManager.resumeData(for: .init(
                prefix: [bun.path, oldEntry.path], sqliteLibrary: nil, environment: [:],
                usesGeneratedEnvironment: true, hadRuntimePin: true))
            #expect(throws: GatewayHostingError.self) {
                try GatewayLaunchAgentManager.retainedServiceIntent(
                    from: retained, stateDirectory: state, profile: profile)
            }
            #expect(orphaned(retained))
            #expect(signOut(retained))
            #expect(!signOut(retained, migrating: true))
        }
        let oldNode = try JSONSerialization.data(withJSONObject: [
            "prefix": [state.appendingPathComponent("tools/node-v22/bin/node").path,
                       state.appendingPathComponent("tools/node-v22/lib/node_modules/openclaw/dist/entry.mjs").path],
            "usesGeneratedEnvironment": true, "hadRuntimePin": true,
        ])
        #expect(orphaned(oldNode))
        #expect(signOut(oldNode))
        for path in ["/opt/bun", state.path + "-other/runtime/service/bun", state.path + "/runtime/custom/bun"] {
            let data = try JSONSerialization.data(withJSONObject: [
                "prefix": [path, oldEntry.path], "usesGeneratedEnvironment": true, "hadRuntimePin": true,
            ])
            #expect(!orphaned(data))
            #expect(!signOut(data))
        }
        #expect(!orphaned(Data()))
        let foreign = try JSONSerialization.data(withJSONObject: [
            "prefix": ["/usr/local/bin/node", entry.path], "usesGeneratedEnvironment": true,
        ])
        #expect(!orphaned(foreign))
        let directory = state.appendingPathComponent("service-env")
        try fm.createDirectory(at: directory, withIntermediateDirectories: true)
        let artifacts = GatewayLaunchAgentManager.generatedEnvironmentArtifacts(directory: directory, profile: profile)
        try Data().write(to: artifacts.environment)
        #expect(!signOut(saved))
        #expect(!orphaned(saved))
        try Data().write(to: artifacts.wrapper)
        #expect(!orphaned(saved))
    }

    @Test func offlineMaintenanceIsTemporary() {
        let error = GatewayHostingError(
            message: "Could not access the persisted device identity: OpenClaw state is undergoing offline maintenance; retry when it finishes")
        let copy = DashboardManager.failureCopy(
            error: error, joinedClaw: false, distribution: self.distribution, local: true, language: "zh-CN")
        #expect(copy.title == "正在维护 AskPepio")
        #expect(copy.message.contains("自动重新连接"))
        #expect(!copy.detail.contains("重启"))
    }

    @Test func localRecoveryCopy() {
        let error = GatewayHostingError(message: "The retained Gateway environment is unavailable; repair its service.")
        let copy = DashboardManager.failureCopy(
            error: error, joinedClaw: false, distribution: self.distribution, local: true, language: "zh-Hans")
        let refused = DashboardManager.failureCopy(
            error: GatewayHostingError(message: "connect to gateway @ ws://127.0.0.1:43384: 无法连接服务器。"),
            joinedClaw: false, distribution: self.distribution, local: true, language: "zh-CN")
        #expect(refused.title == "无法打开 AskPepio")
        #expect(refused.message == "无法连接到本机的 AskPepio Gateway。")
        #expect(refused.detail == copy.detail)
        #expect(AskPepioAccountText.gateway(
            error.message, distribution: self.distribution, language: "zh-CN") == copy.message)
        #expect(AskPepioAccountText.gateway(
            "Cannot reach gateway at localhost:43384; check that the gateway is running.",
            distribution: self.distribution, language: "zh-CN") == refused.message)
        #expect(copy.title.contains("AskPepio"))
        #expect(copy.message.contains("环境"))
        #expect(copy.detail.contains("重新加载"))
        #expect(!copy.detail.contains("Tunnel"))
        #expect(DashboardManager.failureCopy(error: error, joinedClaw: false).detail.contains("Remote Tunnel"))
    }
}
