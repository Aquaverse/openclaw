import Foundation

enum AskPepioGatewayListener {
    // A missing plist after sign-out or first install means there is no service to wait for.
    // Unknown custody, attach-only and externally owned services retain the normal probe.
    @MainActor static func canSkipEmptyPortProbe(manager: GatewayProcessManager) -> Bool {
        guard DesktopAccount.enabled, !CommandResolver.connectionModeIsRemote(),
              manager.gatewayHosting == .service, !GatewayLaunchAgentManager.isLaunchAgentWriteDisabled(),
              let authority = try? GatewayLaunchAgentManager.gatewayServiceAuthority()
        else { return false }
        return authority.definition.plist == nil
    }

    // Only launchd's explicit "service not found" is negative evidence. A missing
    // plist alone does not exclude a loaded service, and permission failures are unknown.
    @MainActor static func confirmedAbsent(manager: GatewayProcessManager) async -> Bool {
        guard self.canSkipEmptyPortProbe(manager: manager) else { return false }
        let absent = await self.registrationAbsent(profile: .current)
        return absent && self.canSkipEmptyPortProbe(manager: manager)
    }

    static func registrationAbsent(profile: AppProfile) async -> Bool {
        let target = "gui/\(geteuid())/\(profile.gatewayLaunchAgentLabel)"
        let result = await ShellExecutor.runDetailed(
            command: ["/bin/launchctl", "print", target], cwd: nil, env: nil, timeout: 1)
        return result.exitCode == 113 && !result.timedOut &&
            result.stderr.contains("Could not find service \"\(profile.gatewayLaunchAgentLabel)\"")
    }

    @MainActor static func describe(port: Int) async -> PortGuardian.Descriptor? {
        let start = ContinuousClock.now
        if DesktopAccount.enabled, let tcpPort = UInt16(exactly: port),
           let pid = await self.runningPID(profile: .current),
           ProcessSocketListenerInspector.isListening(pid: pid, port: tcpPort),
           let path = ProcessIdentity.executablePath(pid: pid)
        {
            AskPepioLaunchTiming.span("gateway.listener", from: start, "found=true via=socket")
            return .init(pid: pid, command: URL(fileURLWithPath: path).lastPathComponent, executablePath: path)
        }
        let instance = await PortGuardian.shared.describe(port: port)
        AskPepioLaunchTiming.span("gateway.listener", from: start, "found=\(instance != nil) via=lsof")
        return instance
    }

    /// Only attest the current profile's listener. Installation and repair still use the CLI audit.
    static func runningPID(profile: AppProfile) async -> Int32? {
        await self.runningService(profile: profile)?.pid
    }

    struct RunningService: Sendable {
        let pid: Int32
        fileprivate let registration: String
    }

    static func runningService(profile: AppProfile) async -> RunningService? {
        guard profile.distribution.identityPrefix == "ai.pepio" else { return nil }
        let target = "gui/\(geteuid())/\(profile.gatewayLaunchAgentLabel)"
        let result = await ShellExecutor.runDetailed(
            command: ["/bin/launchctl", "print", target], cwd: nil, env: nil, timeout: 1)
        guard result.success, let pid = self.runningPID(result.stdout, target: target) else { return nil }
        return RunningService(pid: pid, registration: result.stdout)
    }

    @MainActor static func matchesInstalledWorkspace(
        profile: AppProfile, service: RunningService, port: UInt16) -> Bool
    {
        let root = profile.stateDirectoryURL()
        guard let env = try? GatewayLaunchAgentManager.retainedServiceEnvironment(stateDirectory: root, profile: profile),
              env["OPENCLAW_GATEWAY_PORT"] == String(port),
              DesktopAccount.environment(for: profile).allSatisfy({ env[$0.key] == $0.value })
        else { return false }
        let files = GatewayLaunchAgentManager.generatedEnvironmentArtifacts(
            directory: root.appendingPathComponent("service-env"), profile: profile)
        return service.registration.contains("\n\targuments = {\n\t\t/bin/sh\n\t\t\(files.wrapper.path)\n\t\t\(files.environment.path)\n")
    }

    // Match src/daemon/launchctl-job.ts: nested jobs and environment entries aren't the service.
    static func runningPID(_ output: String, target: String) -> Int32? {
        guard output.hasPrefix("\(target) = {\n"), output.hasSuffix("\n}\n") else { return nil }
        var running = false
        var pid: Int32?
        for line in output.split(separator: "\n") {
            if line.hasPrefix("\tstate = ") {
                guard !running, line == "\tstate = running" else { return nil }
                running = true
            } else if line.hasPrefix("\tpid = ") {
                guard pid == nil, let value = Int32(line.dropFirst("\tpid = ".count)), value > 0 else { return nil }
                pid = value
            }
        }
        return running ? pid : nil
    }
}
