import Foundation

extension CLIInstaller {
    static func logDoctorTiming(_ stderr: String) {
        // Forward stage names and timings only, never diagnostic text or config values.
        for line in stderr.split(separator: "\n") {
            guard let range = line.range(of: "startup trace: doctor.") else { continue }
            let fields = line[range.upperBound...].split(separator: " ")
            guard fields.count >= 2, fields[1].hasSuffix("ms"),
                  let duration = Double(fields[1].dropLast(2)), duration.isFinite,
                  fields[0].allSatisfy({ $0.isLetter || $0.isNumber || ".:/_-".contains($0) }) else { continue }
            traceLog("[startup] phase=gateway.daemon.doctor.\(fields[0]) durationMs=\(duration)")
        }
    }

    static func inspectAfterActivation(runtime: BundledRuntime, environment: [String: String], checks: [String]) async {
        struct Report: Decodable {
            let ok: Bool
            let checksRun: Int
        }
        let start = ContinuousClock.now
        let env = environment.filter { !$0.key.hasPrefix("OPENCLAW_UPDATE_") }
        let args = ["doctor", "--lint", "--json"] + checks.map { "--only=\($0)" } + ["--severity-min", "info"]
        let result = await ShellExecutor.runDetailed(
            command: runtime.cliCommand + args, cwd: runtime.packageRoot.path, env: env, timeout: 120)
        let report = try? JSONDecoder().decode(Report.self, from: Data(result.stdout.utf8))
        let complete = report?.checksRun == checks.count && !result.timedOut
        AskPepioLaunchTiming.span(
            "gateway.daemon.doctor.inspections", from: start,
            "checks=\(checks.count) complete=\(complete) ok=\(report?.ok == true && result.success)")
    }
}
