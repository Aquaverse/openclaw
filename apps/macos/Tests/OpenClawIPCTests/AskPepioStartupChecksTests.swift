import Foundation
import OpenClawNativeState
import Testing
@testable import OpenClaw

@MainActor
struct AskPepioStartupChecksTests {
    @Test func repeatLaunchRequiresTheSameInstallationSessionAndConfiguration() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let executable = root.appendingPathComponent("app")
        let owner = root.appendingPathComponent("owner")
        let marker = root.appendingPathComponent("marker")
        let config = root.appendingPathComponent("config")
        let plist = root.appendingPathComponent("plist")
        func stamp(_ pid: Int32 = 1, port: UInt16 = 1000) -> String? {
            AskPepioStartupChecks.stamp(
                pid: pid, port: port, executable: executable, config: config,
                owner: owner, marker: marker, plist: plist)
        }
        #expect(stamp() == nil)
        for file in [executable, owner, marker, plist] { try Data("original".utf8).write(to: file) }
        let valid = Data(#"{"plugins":{"entries":{"nexus-agent-core":{}}}}"#.utf8)
        try valid.write(to: config)
        let cold = try #require(stamp(0))
        try FileManager.default.removeItem(at: plist)
        #expect(stamp(0) == cold)
        #expect(stamp() == nil)
        try Data("original".utf8).write(to: plist)
        let first = try #require(stamp())
        #expect(stamp() == first)
        #expect(stamp(2) != first)
        #expect(stamp(port: 1001) != first)
        for file in [owner, marker, plist] {
            try Data("changed".utf8).write(to: file)
            #expect(stamp() != first)
            #expect((stamp(0) == cold) == (file == plist))
            try Data("original".utf8).write(to: file)
        }
        try Data("{}".utf8).write(to: config)
        #expect(stamp() == nil)
        try valid.write(to: config)
        #expect(stamp() == first)
        try Data("original".utf8).write(to: executable, options: .atomic)
        #expect(stamp() != first)
    }

    @Test func credentialShortcutRequiresCompletedMigrationForThisSharedFile() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let shared = root.appendingPathComponent("state/openclaw.sqlite")
        try FileManager.default.createDirectory(at: shared.deletingLastPathComponent(), withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        #expect(!AskPepioStartupChecks.credentialsReady(root: root))
        try Data().write(to: shared)
        let binding = try ClientCredentialReceipt.SharedFile.inspect(shared)
        let source = ClientCredentialReceipt.Source(
            kind: "canonical", engine: "sqlite", identity: binding.path + ":fixture",
            generation: "1", sha256: String(repeating: "0", count: 64))
        for phase in ["copied", "complete"] {
            let store = try OpenClawClientCredentialStore(rootURL: root, migration: true)
            try store.writeReceipt(ClientCredentialReceipt(source: source, sharedFile: binding), phase: phase)
            store.close()
            #expect(AskPepioStartupChecks.credentialsReady(root: root) == (phase == "complete"))
        }
        try Data().write(to: shared, options: .atomic)
        #expect(!AskPepioStartupChecks.credentialsReady(root: root))
    }
}
