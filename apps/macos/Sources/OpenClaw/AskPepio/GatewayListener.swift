import Foundation

enum AskPepioGatewayListener {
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
        guard profile.distribution.identityPrefix == "ai.pepio" else { return nil }
        let target = "gui/\(geteuid())/\(profile.gatewayLaunchAgentLabel)"
        let result = await ShellExecutor.runDetailed(
            command: ["/bin/launchctl", "print", target], cwd: nil, env: nil, timeout: 1)
        return result.success ? self.runningPID(result.stdout, target: target) : nil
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
