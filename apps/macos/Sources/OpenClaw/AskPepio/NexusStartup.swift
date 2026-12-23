import Foundation

extension DesktopAccount {
    @MainActor private static var deferredNexusCheck: (@MainActor () async -> Void)?

    static func hasCurrentPreset(in root: URL, preset: URL) -> Bool {
        guard let values = try? String(contentsOf: preset, encoding: .utf8),
              let version = values.split(whereSeparator: \.isNewline).last(where: { $0.hasPrefix("NEXUS_PRESET_VERSION=") }),
              let marker = try? String(contentsOf: root.appendingPathComponent(".nexus-preset-applied"), encoding: .utf8),
              let number = Int(marker.trimmingCharacters(in: .whitespacesAndNewlines)), number > 0
        else { return false }
        return version == "NEXUS_PRESET_VERSION=\(number)"
    }

    @MainActor static func nexusListener(profile: AppProfile) async -> AskPepioGatewayListener.RunningService? {
        guard let preset = Bundle.main.url(forResource: "nexus-preset", withExtension: "env"),
              self.hasCurrentPreset(in: profile.stateDirectoryURL(), preset: preset) else { return nil }
        let start = ContinuousClock.now
        defer { AskPepioLaunchTiming.span("nexus.listener", from: start) }
        return await AskPepioGatewayListener.runningService(profile: profile)
    }

    @MainActor static func prepareNexus(profile: AppProfile, user: UUID, listener: Int32?) async {
        guard let script = Bundle.main.url(forResource: "mac-nexus-preset", withExtension: "sh"),
              let preset = Bundle.main.url(forResource: "nexus-preset", withExtension: "env") else { return }
        let root = profile.stateDirectoryURL()
        let check: @MainActor @Sendable () async -> Void = {
            guard !self.requiresSignIn(in: self.loginDirectory(profile)),
                  (try? self.session()?.user) == user else { return }
            let started = ContinuousClock.now
            let result = await ShellExecutor.run(command: [
                "/bin/bash", script.path, "--app-path", Bundle.main.bundlePath,
                "--prefix", root.path, "--account-startup",
            ], cwd: nil, env: ProcessInfo.processInfo.environment.merging([
                "OPENCLAW_PRODUCT_LOG_DIR": AppDistribution.current.logDirectoryURL().path,
            ]) { _, new in new }, timeout: 180)
            if result.ok, result.payload == Data("nexus-current\n".utf8) {
                AskPepioStartupChecks.completed(.nexus)
            }
            AskPepioLaunchTiming.span("nexus.check", from: started, "processOK=\(result.ok)")
        }
        // Keep provisioning and upgrades ahead of a cold Gateway. Never infer readiness
        // from the marker alone: a missing plugin entry still needs the repair script.
        if let pid = listener, self.hasCurrentPreset(in: root, preset: preset),
           let port = UInt16(exactly: GatewayEnvironment.gatewayPort()),
           ProcessSocketListenerInspector.isListening(pid: pid, port: port)
        {
            AskPepioStartupChecks.begin(profile: profile, pid: pid, port: port)
            if AskPepioStartupChecks.matches(.nexus) {
                AskPepioLaunchTiming.mark("nexus.plan", "mode=unchanged")
                return
            }
            AskPepioLaunchTiming.mark("nexus.plan", "mode=background")
            self.deferredNexusCheck = check
        } else {
            if let port = UInt16(exactly: GatewayEnvironment.gatewayPort()) {
                AskPepioStartupChecks.beginCold(profile: profile, port: port)
            }
            AskPepioLaunchTiming.mark("nexus.plan", "mode=foreground")
            await check()
            AskPepioLaunchTiming.mark("nexus.finished")
        }
    }

    @MainActor static func startDeferredNexusCheck() {
        guard let check = self.deferredNexusCheck else { return }
        self.deferredNexusCheck = nil
        Task(priority: .utility) {
            await AskPepioStartupChecks.waitForPresentation()
            if !Task.isCancelled { await check() }
        }
    }
}
