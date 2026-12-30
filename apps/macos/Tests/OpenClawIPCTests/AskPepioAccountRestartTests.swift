import Foundation
import Testing
@testable import OpenClaw

struct AskPepioAccountRestartTests {
    @MainActor @Test func onlyCheckedCurrentSchemaSkipsRepair() {
        let clean = #"{"schemaVersion":1,"ok":true,"checksRun":1,"checksSkipped":77,"findings":[]}"#
        #expect(CLIInstaller.cleanStatePreflight(clean))
        for invalid in ["", "{}", clean.replacing("true", with: "false"),
                        clean.replacing(#""checksRun":1"#, with: #""checksRun":0"#),
                        clean.replacing("[]", with: #"[{"requirement":"state-schema-migration-pending"}]"#),
                        clean.replacing("[]", with: #"[{"checkId":"core/doctor/agent-deletion-journal"}]"#)] {
            #expect(!CLIInstaller.cleanStatePreflight(invalid))
        }
    }

    @MainActor @Test func `current PKG service survives obsolete seed only within its workspace`() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let node = root.appendingPathComponent("tools/node-v24/bin/node")
        let package = root.appendingPathComponent("tools/node-v24/lib/node_modules/openclaw")
        let entry = package.appendingPathComponent("dist/index.js")
        for file in [node, entry, root.appendingPathComponent("bin/openclaw")] {
            try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Data().write(to: file)
            try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: file.path)
        }
        try Data(#"{"name":"openclaw","version":"1.2.3"}"#.utf8).write(to: package.appendingPathComponent("package.json"))
        try Data("current\n".utf8).write(to: root.appendingPathComponent(".bundled-cli-package.sha256"))
        func matches(_ sha: String, version: String = "1.2.3", state: URL? = nil) -> Bool {
            CLIInstaller.matchesInstalledPackage(
                state: state ?? root, prefix: [node.path, "--max-old-space-size=2048", entry.path],
                version: version, sha: sha)
        }
        #expect(matches("current"))
        func connectionStatus(_ sha: String, pending: Bool = false, seed: Bool = false) -> GatewayEnvironmentKind {
            GatewayEnvironment.bundledEnvironmentStatus(
                installed: .ready(location: entry.path, version: "1.2.3"),
                expected: "1.2.3",
                connectedVersion: "1.2.3",
                seedMatchesBundle: seed,
                recoveryPending: pending,
                packageMatchesBundle: matches(sha)).kind
        }
        #expect(connectionStatus("current") == .ok)
        #expect(connectionStatus("previous") != .ok)
        #expect(connectionStatus("previous", seed: true) != .ok)
        #expect(connectionStatus("current", pending: true) != .ok)
        let alias = root.appendingPathComponent("tools/node")
        try FileManager.default.createSymbolicLink(at: alias, withDestinationURL: root.appendingPathComponent("tools/node-v24"))
        #expect(CLIInstaller.matchesInstalledPackage(
            state: root, prefix: [alias.appendingPathComponent("bin/node").path, entry.path],
            version: "1.2.3", sha: "current"))
        #expect(!matches("previous"))
        #expect(!matches("current", version: "1.2.4"))
        #expect(!matches("current", state: root.appendingPathComponent("other")))
        try FileManager.default.removeItem(at: entry)
        #expect(!matches("current"))
    }

    @MainActor @Test func `gateway logging follows selected account for both hosts`() {
        let distribution = AppDistribution(infoDictionary: [
            "OpenClawProductFileName": "AskPepio",
            "OpenClawProductIdentityPrefix": "ai.pepio",
            "OpenClawProductStateDirectoryName": ".askpepio",
            "OpenClawProductLogDirectoryName": "AskPepio",
        ])
        let runtime = BundledRuntime(root: URL(fileURLWithPath: "/fixture/runtime"))
        for (name, prefix) in [("nexus", "gateway-askpepio"), ("ap-fixture", "gateway-askpepio-ap-fixture")] {
            let profile = AppProfile(environment: ["OPENCLAW_PROFILE": name], distribution: distribution)
            #expect(profile.gatewayLaunchAgentLabel == (name == "nexus" ? "ai.pepio" : "ai.pepio.ap-fixture"))
            let stale = ["OPENCLAW_LOG_PREFIX": "gateway-nexus", "OPENCLAW_PRODUCT_LOG_DIR": "/tmp/openclaw"]
            let service = GatewayLaunchAgentManager.daemonEnvironment(
                runtime: runtime, environment: stale, profile: profile, searchPaths: [])
            let child = GatewayProcessManager.appHostedEnvironment(
                runtime: runtime,
                profile: profile,
                processEnvironment: [:],
                retainedEnvironment: stale,
                searchPaths: [])
            for env in [service, child] {
                #expect(env["OPENCLAW_LOG_PREFIX"] == prefix)
                #expect(env["OPENCLAW_PRODUCT_LOG_DIR"] == distribution.logDirectoryURL().path)
            }
        }
    }

    @Test func `recovery requires the signed in local workspace`() throws {
        let dir = try makeTempDirForTests()
        defer { try? FileManager.default.removeItem(at: dir) }
        let a = DesktopAccount.Session(user: UUID(), email: "a@example.org", token: "a")
        let b = DesktopAccount.Session(user: UUID(), email: "b@example.org", token: "b")
        let local = ["gateway": ["mode": "local"]]
        let suite = "AskPepioRecovery-\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        #expect(GatewayHosting.prefersAccountService(defaults: defaults))
        defaults.set("app", forKey: GatewayHosting.defaultsKey)
        #expect(GatewayHosting.prefersAccountService(defaults: defaults))
        defaults.set(true, forKey: GatewayHosting.explicitAppKey)
        #expect(!GatewayHosting.prefersAccountService(defaults: defaults))
        defaults.set(
            ConnectionModeResolver.gatewayRoutingFingerprint(local),
            forKey: primaryGatewayDeferredFingerprintKey)
        #expect(ConnectionModeResolver.resolve(root: local, defaults: defaults).mode == .unconfigured)
        #expect(!a.canRecoverLocalGateway(in: dir, config: local))
        try DesktopAccount.unlockManagedModel(in: dir, user: a.user, email: a.email)
        #expect(a.canRecoverLocalGateway(in: dir, config: local))
        #expect(!b.canRecoverLocalGateway(in: dir, config: local))
        #expect(!a.canRecoverLocalGateway(in: dir, config: [:]))
        #expect(!a.canRecoverLocalGateway(in: dir, config: ["gateway": ["mode": "remote"]]))
        try Data().write(to: dir.appendingPathComponent("sign-in-required"))
        #expect(!a.canRecoverLocalGateway(in: dir, config: local))
        let other = dir.appendingPathComponent("other")
        try DesktopAccount.unlockManagedModel(in: other, user: b.user, email: b.email)
        #expect(b.canRecoverLocalGateway(in: other, config: local))
        #expect(!a.canRecoverLocalGateway(in: dir, config: local))
        try DesktopAccount.unlockManagedModel(in: dir, user: a.user, email: a.email)
        #expect(a.canRecoverLocalGateway(in: dir, config: local))
        #expect(!b.canRecoverLocalGateway(in: dir, config: local))
    }

    @Test func `resume requires current unexpired account and intact browser binding`() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: dir) }
        let now = Date().timeIntervalSince1970
        var a = DesktopAccount.Session(
            user: UUID(),
            email: "a@example.org",
            token: "a",
            accessExpiresAt: now + 86400,
            refreshToken: "r",
            accessRefreshLeftDays: 0)
        #expect(!a.canResume(in: dir, current: a, now: now))
        try DesktopAccount.unlockManagedModel(in: dir, user: a.user, email: a.email)
        #expect(a.canResume(in: dir, current: a, now: now))
        let binding = dir.appendingPathComponent("browser-owner")
        let original = try String(contentsOf: binding, encoding: .utf8)
        let shared = original + "\nhttps://accounts.invalid\n" + String(repeating: "a", count: 64)
        try Data(shared.utf8).write(to: binding)
        #expect(a.canResume(in: dir, current: a, now: now))
        let models = shared + "\n" + String(repeating: "b", count: 64)
        try Data(models.utf8).write(to: binding)
        #expect(a.canResume(in: dir, current: a, now: now))
        let privacy = models + "\n" + String(repeating: "c", count: 64)
        try Data(privacy.utf8).write(to: binding)
        #expect(a.canResume(in: dir, current: a, now: now))
        try Data((privacy + "\n" + String(repeating: "d", count: 64)).utf8).write(to: binding)
        #expect(a.canResume(in: dir, current: a, now: now))
        let reporting = privacy + "\n\n" +
            String(repeating: "e", count: 64) + "\n" + UUID().uuidString.lowercased() + "\nen"
        try Data(reporting.utf8).write(to: binding)
        #expect(a.canResume(in: dir, current: a, now: now))
        #expect(!a.canResume(in: dir, current: a, now: now + 86400))
        var rotated = a
        rotated.token = "new"
        #expect(!a.canResume(in: dir, current: rotated, now: now))
        a.accessRefreshLeftDays = 10
        #expect(!a.canResume(in: dir, current: a, now: now))
        a.accessExpiresAt = nil
        #expect(a.canResume(in: dir, current: a, now: now))
        try Data().write(to: dir.appendingPathComponent("sign-in-required"))
        #expect(!a.canResume(in: dir, current: a, now: now))
        try DesktopAccount.unlockManagedModel(in: dir, user: UUID(), email: "b@example.org")
        #expect(!a.canResume(in: dir, current: a, now: now))
    }

    @Test func `pasted login code keeps leading zero and visible characters`() {
        #expect(AskPepioLoginCode.normalize(" 01\t2\u{200B}3\u{A0}45\r\n") == "012345")
        #expect(AskPepioLoginCode.normalize("12-34a5") == "12-34a5")
    }

    @Test func `sign out does not expose raw daemon errors`() {
        let failure = DesktopAccount.Failure.gateway("This OpenClaw build cannot open your existing data.")
        let chinese = failure.message(language: "zh-CN")
        #expect(chinese.contains("AskPepio"))
        #expect(chinese.contains("数据"))
        #expect(!chinese.contains("OpenClaw"))
        #expect(failure.message(language: "en").contains("AskPepio"))
        #expect(!DesktopAccount.Failure.gateway("OpenClaw: private detail").message(language: "en").contains("private"))
    }

    @Test func `only completed matching presets can run after dashboard launch`() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let preset = root.appendingPathComponent("nexus-preset.env")
        let marker = root.appendingPathComponent(".nexus-preset-applied")
        try Data("NEXUS_PRESET_VERSION=7\n".utf8).write(to: preset)
        #expect(!DesktopAccount.hasCurrentPreset(in: root, preset: preset))
        for value in ["applying", "6", "7", "8"] {
            try Data(value.utf8).write(to: marker)
            #expect(DesktopAccount.hasCurrentPreset(in: root, preset: preset) == (value == "7"))
        }
    }

    @Test func `only the running account service can attest its listener`() {
        let target = "gui/501/ai.pepio.ap-a"
        func inspect(_ fields: String) -> Int32? {
            AskPepioGatewayListener.runningPID("\(target) = {\n\(fields)\n}\n", target: target)
        }
        let running = "\tstate = running\n\tpid = 4321"
        #expect(inspect(running + "\n\t\tpid = 999") == 4321)
        #expect(inspect("\tstate = running\n\t\tpid = 999") == nil)
        #expect(inspect("\tstate = stopped\n\tpid = 4321") == nil)
        #expect(inspect(running + "\n\tpid = 999") == nil)
        #expect(AskPepioGatewayListener.runningPID(
            "\(target) = {\n\(running)\n}\n", target: "gui/501/ai.pepio.ap-b") == nil)
    }

    @MainActor @Test func `pending verification cannot restore another session`() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let a = DesktopAccount.Session(user: UUID(), email: "a@example.org", token: "first")
        let b = DesktopAccount.Session(user: UUID(), email: "b@example.org", token: "second")
        var renewed = a
        renewed.token = "renewed"
        let owner = directory.appendingPathComponent("browser-owner")
        var rotated = a
        rotated.refreshToken = "changed"
        for current: DesktopAccount.Session? in [nil, b, renewed, rotated] {
            #expect(throws: DesktopAccount.Failure.self) {
                try DesktopAccount.restoreVerifiedWorkspace(in: directory, verified: a, current: current)
            }
            #expect(!FileManager.default.fileExists(atPath: owner.path))
        }
        try DesktopAccount.restoreVerifiedWorkspace(in: directory, verified: a, current: a)
        #expect(try String(contentsOf: owner, encoding: .utf8).hasPrefix(a.user.uuidString.lowercased() + "\n"))
    }

    @Test func `browser logout requires fresh login before restoring the workspace`() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let user = UUID()
        try DesktopAccount.unlockManagedModel(in: directory, user: user, email: "a@example.org")
        try Data("https://models.invalid".utf8).write(to: directory.appendingPathComponent("sign-in-required"))
        try FileManager.default.removeItem(at: directory.appendingPathComponent("browser-owner"))
        #expect(throws: DesktopAccount.Failure.self) {
            try DesktopAccount.unlockManagedModel(in: directory, user: user, email: "a@example.org", freshLogin: false)
        }
        #expect(DesktopAccount.requiresSignIn(in: directory))
        #expect(!FileManager.default.fileExists(atPath: directory.appendingPathComponent("browser-owner").path))
        try DesktopAccount.unlockManagedModel(in: directory, user: user, email: "a@example.org")
        #expect(!DesktopAccount.requiresSignIn(in: directory))
    }

    @Test func `restart preserves browser grant until sign out or switch`() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let record = directory.appendingPathComponent("browser-owner")
        let a = UUID()
        let b = UUID()
        try DesktopAccount.unlockManagedModel(in: directory, user: a, email: "a@example.org")
        let first = try String(contentsOf: record, encoding: .utf8)
        try DesktopAccount.unlockManagedModel(in: directory, user: a, email: "a@example.org")
        #expect(try String(contentsOf: record, encoding: .utf8) == first)

        // Explicit sign-out removes the record before it stops the Gateway.
        try FileManager.default.removeItem(at: record)
        try DesktopAccount.unlockManagedModel(in: directory, user: a, email: "a@example.org")
        let second = try String(contentsOf: record, encoding: .utf8)
        #expect(second != first)
        try DesktopAccount.unlockManagedModel(in: directory, user: b, email: "b@example.org")
        let other = try String(contentsOf: record, encoding: .utf8)
        #expect(other.hasPrefix(b.uuidString.lowercased() + "\n"))
        #expect(other.components(separatedBy: "\n")[1] != second.components(separatedBy: "\n")[1])
        #expect(other.hasSuffix("\nb@example.org"))
    }
}

extension GatewayProcessManagerTests {
    @Test(arguments: [Int32(4242), Int32(4343), nil])
    func `account startup reuses only the audited healthy service`(auditedPID: Int32?) async throws {
        let port = AppProfile.current.isActive ? AppProfile.current.defaultGatewayPort : 29871
        // Named profiles verify the current listener independently of the earlier audit.
        try await self.withLaunchAgentEnvironment(port: port, statusPayload: self.loadedGatewayStatus(port: port)) {
            let manager = GatewayProcessManager()
            manager._testBeginGatewayStartGeneration()
            let generation = manager.gatewayStartGeneration
            let context = manager.gatewayReadinessContext(
                purpose: .launchd, port: port, generation: generation, readinessPID: auditedPID)
            let listener = PortGuardian.Descriptor(pid: 4242, command: "test", executablePath: "/tmp/test")
            let ready = await manager.publishGatewayReadinessTerminal(
                .ready(instance: listener, startingPID: auditedPID, snapshot: nil), context: context)
            #expect(ready)
            #expect(manager.hasVerifiedLaunchAgent(generation: generation, port: port) == (auditedPID == 4242))
            #expect(!manager.hasVerifiedLaunchAgent(generation: generation, port: port + 1))
            manager._testBeginGatewayStartGeneration()
            #expect(!manager.hasVerifiedLaunchAgent(generation: generation, port: port))
            #expect(!manager.hasVerifiedLaunchAgent(generation: manager.gatewayStartGeneration, port: port))
        }
    }
}
