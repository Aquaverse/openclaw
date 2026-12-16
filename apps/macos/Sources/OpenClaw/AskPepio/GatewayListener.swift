import Foundation

enum AskPepioGatewayListener {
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
