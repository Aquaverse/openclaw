import Foundation
import Testing
@testable import OpenClaw

struct AskPepioGatewayRecoveryTests {
    private let distribution = AppDistribution(infoDictionary: ["OpenClawProductIdentityPrefix": "ai.pepio"])

    @Test func freshInstallOnlyReplacesOrphanedManagedNodeIntent() throws {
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
            GatewayLaunchAgentManager.isOrphanedAccountResume(data, stateDirectory: state, profile: profile)
        }
        #expect(!orphaned(saved))
        try Data().write(to: entry)
        #expect(throws: GatewayHostingError.self) {
            try GatewayLaunchAgentManager.retainedServiceIntent(from: saved, stateDirectory: state, profile: profile)
        }
        #expect(orphaned(saved))
        #expect(!orphaned(Data()))
        let foreign = try JSONSerialization.data(withJSONObject: [
            "prefix": ["/usr/local/bin/node", entry.path], "usesGeneratedEnvironment": true,
        ])
        #expect(!orphaned(foreign))
        let directory = state.appendingPathComponent("service-env")
        try fm.createDirectory(at: directory, withIntermediateDirectories: true)
        let artifacts = GatewayLaunchAgentManager.generatedEnvironmentArtifacts(directory: directory, profile: profile)
        try Data().write(to: artifacts.environment)
        #expect(!orphaned(saved))
        try Data().write(to: artifacts.wrapper)
        #expect(!orphaned(saved))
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
        #expect(copy.title.contains("AskPepio"))
        #expect(copy.message.contains("环境"))
        #expect(copy.detail.contains("重新加载"))
        #expect(!copy.detail.contains("Tunnel"))
        #expect(DashboardManager.failureCopy(error: error, joinedClaw: false).detail.contains("Remote Tunnel"))
    }
}
