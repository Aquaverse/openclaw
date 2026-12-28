import Foundation

/// Only the allowlisted projection crosses the accounts boundary. Gateway jobs can also
/// contain prompts, stream commands, watcher arguments, credentials and delivery targets.
struct AlertSchedules: Equatable {
    struct Page: Decodable {
        let jobs: [Job]
        let total: Int
        let snapshotRevision: String
        let nextOffset: Int?
    }

    // Never replace a valid plan set with a partial or mixed-revision listing.
    @MainActor
    static func readJobs(fetch: (Int) async throws -> Data) async throws -> [Job] {
        var jobs: [Job] = []
        var first: Page?
        while true {
            let data = try await fetch(jobs.count)
            let page = try JSONDecoder().decode(Page.self, from: data)
            if first == nil { first = page }
            let count = jobs.count + page.jobs.count
            guard page.snapshotRevision == first?.snapshotRevision, page.total == first?.total,
                  page.total <= 2000, count <= page.total, count > jobs.count || page.total == 0,
                  page.nextOffset == (count < page.total ? count : nil) else {
                throw CocoaError(.coderReadCorrupt)
            }
            jobs.append(contentsOf: page.jobs)
            if count == page.total { return jobs }
        }
    }

    struct Job: Decodable {
        struct Schedule: Decodable {
            let kind: String
            let everyMs: Int64?
            let expr: String?
            let tz: String?
            let staggerMs: Int64?
        }

        private enum Keys: String, CodingKey {
            case id, displayName, enabled, schedule, pacing, nextRunAtMs, activeHours
        }

        let id: String
        let name: String
        let enabled: Bool
        let schedule: Schedule
        let dynamic: Bool
        let nextRunAtMs: Int64?
        let activeHours: Hours?

        init(from decoder: Decoder) throws {
            let fields = try decoder.container(keyedBy: Keys.self)
            self.id = try fields.decode(String.self, forKey: .id)
            self.enabled = try fields.decode(Bool.self, forKey: .enabled)
            self.schedule = try fields.decode(Schedule.self, forKey: .schedule)
            self.nextRunAtMs = try fields.decodeIfPresent(Int64.self, forKey: .nextRunAtMs)
            self.activeHours = try fields.decodeIfPresent(Hours.self, forKey: .activeHours)
            self.dynamic = fields.contains(.pacing)
            // Gateway may infer name from an earlier prompt or command. Only displayName
            // is explicitly supplied. Console falls back to the job ID when it is absent.
            let title = try fields.decodeIfPresent(String.self, forKey: .displayName) ?? ""
            self.name = String(title.components(separatedBy: .newlines).joined(separator: " ")
                .trimmingCharacters(in: .whitespaces).unicodeScalars.prefix(254))
        }
    }

    struct Hours: Codable, Equatable {
        let start: String
        let end: String
        var timezone: String?
    }

    struct Plan: Encodable, Equatable {
        let id: String
        let name: String
        let kind: String
        let nextMs: Int64?
        let everyMs: Int64?
        let expr: String?
        let tz: String?
        let staggerMs: Int64?
        let activeHours: Hours?
    }

    let language: String
    let timezone: String
    let plans: [Plan]

    init(jobs: [Job], language: String, timezone: String, userTimezone: String?) {
        self.language = language
        self.timezone = timezone
        let userZone = userTimezone?.trimmingCharacters(in: .whitespacesAndNewlines)
        let resolvedZone = userZone.flatMap { TimeZone(identifier: $0) == nil ? nil : $0 } ?? timezone
        self.plans = jobs.compactMap { job -> Plan? in
            guard job.enabled else { return nil }
            let schedule = job.schedule
            let timed = ["at", "every", "cron"].contains(schedule.kind)
            guard timed ? job.nextRunAtMs != nil : ["stream", "event", "on-exit"].contains(schedule.kind)
            else { return nil }
            var hours = job.activeHours
            if let active = hours {
                switch active.timezone {
                case "local": hours?.timezone = timezone
                case "user", nil: hours?.timezone = resolvedZone
                default: break
                }
            }
            let fixedCron = schedule.kind == "cron" && !job.dynamic
            return Plan(
                id: job.id, name: job.name, kind: schedule.kind,
                nextMs: timed ? job.nextRunAtMs : nil,
                everyMs: schedule.kind == "every" && !job.dynamic ? schedule.everyMs : nil,
                expr: fixedCron ? schedule.expr : nil,
                tz: fixedCron ? (schedule.tz ?? timezone) : nil,
                staggerMs: fixedCron ? schedule.staggerMs : nil,
                activeHours: hours)
        }.sorted { $0.id < $1.id }
    }

    func body(device: String, revision: Int64) throws -> Data {
        struct Snapshot: Encodable {
            let deviceId: String
            let revision: Int64
            let language: String
            let timezone: String
            let plans: [Plan]
        }
        let encoder = JSONEncoder()
        encoder.keyEncodingStrategy = .convertToSnakeCase
        return try encoder.encode(Snapshot(
            deviceId: device, revision: revision, language: self.language, timezone: self.timezone, plans: self.plans))
    }
}
