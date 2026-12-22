import AppKit
import Foundation

/// One timeline per App process. Background spans never advance the foreground clock.
@MainActor
enum AskPepioLaunchTiming {
    private static var origin: ContinuousClock.Instant?
    private static var previous: ContinuousClock.Instant?
    private static var recorded = Set<String>()

    static func begin(at start: ContinuousClock.Instant) {
        guard AppDistribution.current.identityPrefix == "ai.pepio" else { return }
        self.origin = start
        self.previous = start
        let bundle = Bundle.main
        let build = bundle.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "unknown"
        let created = try? bundle.bundleURL.resourceValues(forKeys: [.creationDateKey]).creationDate
        let processAgeMs = NSRunningApplication.current.launchDate.map { Int(-$0.timeIntervalSinceNow * 1000) }
        self.mark("app.start", "date=\(Date().ISO8601Format()) build=\(build) processAgeMs=\(processAgeMs ?? -1) bundleCreated=\(created?.ISO8601Format() ?? "unknown")")
    }

    static func milliseconds(_ duration: Duration) -> Int64 {
        let parts = duration.components
        return parts.seconds * 1000 + parts.attoseconds / 1_000_000_000_000_000
    }

    static func mark(_ phase: String, _ detail: String = "") {
        guard let origin, let previous else { return }
        let now = ContinuousClock.now
        guard self.recorded.insert(phase).inserted else {
            if phase == "dashboard.commit" || phase == "dashboard.connected" || phase == "dashboard.navigation" {
                traceLog("[startup] phase=\(phase).repeat totalMs=\(self.milliseconds(now - origin)) \(detail)")
            }
            return
        }
        self.previous = now
        traceLog("[startup] phase=\(phase) deltaMs=\(self.milliseconds(now - previous)) totalMs=\(self.milliseconds(now - origin)) \(detail)")
    }

    static func span(_ phase: String, from start: ContinuousClock.Instant, _ detail: String = "") {
        guard let origin, phase.hasPrefix("gateway.daemon.") || phase == "gateway.absence.launchd" ||
            self.recorded.insert(phase).inserted else { return }
        let now = ContinuousClock.now
        traceLog("[startup] phase=\(phase) durationMs=\(self.milliseconds(now - start)) totalMs=\(self.milliseconds(now - origin)) \(detail)")
    }
}
