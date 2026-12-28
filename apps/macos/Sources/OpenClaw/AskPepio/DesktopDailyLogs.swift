import Darwin
import Foundation

enum DesktopDailyLogs {
    static func day(_ date: Date) -> String {
        let formatter = DateFormatter()
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyy-MM-dd"
        return formatter.string(from: date)
    }

    static func isDiagnostic(_ name: String) -> Bool {
        name.wholeMatch(of: /diagnostics(-[0-9]{4}-[0-9]{2}-[0-9]{2})?\.jsonl(\.[1-5])?/) != nil
    }

    static func startMaintenance(in directory: URL) {
        Task.detached(priority: .background) {
            while !Task.isCancelled {
                self.prune(directory, now: Date())
                try? await Task.sleep(for: .seconds(6 * 3600))
            }
        }
    }

    // Keep today and 29 preceding calendar days, including across DST transitions.
    static func prune(_ directory: URL, now: Date) {
        let fm = FileManager.default
        let calendar = Calendar.current
        guard let oldest = calendar.date(byAdding: .day, value: -29, to: calendar.startOfDay(for: now)),
              let entries = try? fm.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)
        else { return }
        let cutoff = self.day(oldest)
        let setup = ["askpepio-preset", "local-ai-setup", "litellm-router-setup", "llama-fallback-setup"]
        let retired = Set((setup + ["gateway-nexus", "nexus-preset", "launch-trace", "gateway-askpepio"]).map { $0 + ".log" })
        for url in entries {
            let name = url.lastPathComponent
            guard let info = try? url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .contentModificationDateKey]),
                  info.isRegularFile == true, info.isSymbolicLink == false else { continue }
            if self.isDiagnostic(name), name.hasPrefix("diagnostics-") {
                guard name.dropFirst(12).prefix(10) < cutoff else { continue }
            } else if retired.contains(name) || self.isDiagnostic(name) {
                guard let modified = info.contentModificationDate, modified < oldest else { continue }
            } else {
                guard let match = name.wholeMatch(of: /([a-z0-9-]+)-([0-9]{4}-[0-9]{2}-[0-9]{2})\.log/),
                      match.2 < cutoff else { continue }
                let stem = String(match.1)
                guard setup.contains(stem) || stem == "launch-trace" || stem == "gateway-askpepio"
                    || stem.wholeMatch(of: /gateway-askpepio-ap-[a-z0-9-]+/) != nil else { continue }
            }
            if name == "gateway-askpepio.log" || name == "gateway-nexus.log" {
                // launchd may still hold the fixed stdout/stderr path across midnight.
                var pid: pid_t = 0
                let users = proc_listpidspath(
                    UInt32(PROC_UID_ONLY), getuid(), url.path, 0, &pid, Int32(MemoryLayout<pid_t>.size))
                guard users == 0 else { continue }
            }
            try? fm.removeItem(at: url)
        }
    }
}
