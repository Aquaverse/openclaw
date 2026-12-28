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

    /// Never replace a valid plan set with a partial or mixed-revision listing.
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
                  page.nextOffset == (count < page.total ? count : nil)
            else {
                throw CocoaError(.coderReadCorrupt)
            }
            jobs.append(contentsOf: page.jobs)
            if count == page.total { return jobs }
        }
    }

    struct Job: Decodable {
        private struct Owner: Decodable {
            let sessionKey: String?
            let agentId: String?
        }

        struct Schedule: Decodable {
            let kind: String
            let everyMs: Int64?
            let expr: String?
            let tz: String?
            let staggerMs: Int64?
        }

        private enum Keys: String, CodingKey {
            case id, displayName, enabled, schedule, pacing, nextRunAtMs, activeHours
            case owner, sessionKey, sessionTarget, effectiveAgentId
        }

        let id: String
        let name: String
        let enabled: Bool
        let schedule: Schedule
        let dynamic: Bool
        let nextRunAtMs: Int64?
        let activeHours: Hours?
        fileprivate let session: Session?

        init(from decoder: Decoder) throws {
            let fields = try decoder.container(keyedBy: Keys.self)
            self.id = try fields.decode(String.self, forKey: .id)
            self.enabled = try fields.decode(Bool.self, forKey: .enabled)
            self.schedule = try fields.decode(Schedule.self, forKey: .schedule)
            self.nextRunAtMs = try fields.decodeIfPresent(Int64.self, forKey: .nextRunAtMs)
            self.activeHours = try fields.decodeIfPresent(Hours.self, forKey: .activeHours)
            self.dynamic = fields.contains(.pacing)
            let owner = try fields.decodeIfPresent(Owner.self, forKey: .owner)
            let target = try fields.decodeIfPresent(String.self, forKey: .sessionTarget) ?? ""
            let named = target.hasPrefix("session:") ? String(target.dropFirst("session:".count)) : nil
            let route = try fields.decodeIfPresent(String.self, forKey: .sessionKey)
            let agent = try fields.decodeIfPresent(String.self, forKey: .effectiveAgentId)
            // The creator's conversation takes precedence over a separate delivery route.
            if let key = owner?.sessionKey ?? named ?? route, !key.isEmpty {
                let agentId = owner?.sessionKey == nil ? agent : owner?.agentId
                self.session = Session(key: key, agentId: key.hasPrefix("agent:") ? nil : agentId)
            } else {
                self.session = nil
            }
            // Gateway may infer name from an earlier prompt or command. Only displayName
            // is explicitly supplied. Console falls back to the job ID when it is absent.
            let title = try fields.decodeIfPresent(String.self, forKey: .displayName) ?? ""
            self.name = AlertSchedules.label(title, limit: 254)
        }
    }

    private static func label(_ value: String, limit: Int) -> String {
        let text = value.components(separatedBy: .controlCharacters.union(.newlines)).joined(separator: " ")
            .trimmingCharacters(in: .whitespaces)
        guard !text.hasPrefix("/"), !text.hasPrefix("~/"), !text.contains("\\") else { return "" }
        return String(text.unicodeScalars.prefix(limit))
    }

    fileprivate struct Session: Hashable {
        let key: String
        let agentId: String?
    }

    private struct Catalog: Decodable {
        struct Project: Decodable {
            let id: String
            let source: String
            let displayName: String
            let repoRoot: String?
        }

        let projects: [Project]
    }

    private struct Description: Decodable {
        struct Row: Decodable { let projectId: String? }
        let session: Row?
    }

    /// Look up only the distinct bound conversations. A missing or inaccessible
    /// project must never prevent a new schedule (or a deletion) from syncing.
    @MainActor
    static func projectNames(
        for jobs: [Job],
        budget: Duration = .seconds(3),
        catalog: () async throws -> Data,
        describe: (String, String?) async throws -> Data) async -> [String: String]
    {
        let deadline = ContinuousClock.now + budget
        var grouped: [Session: [String]] = [:]
        var sessions: [Session] = []
        for job in jobs where job.enabled {
            guard let session = job.session else { continue }
            if grouped[session] == nil { sessions.append(session) }
            grouped[session, default: []].append(job.id)
        }
        let decoder = JSONDecoder()
        guard !sessions.isEmpty, !Task.isCancelled, let data = try? await catalog(),
              let projects = try? decoder.decode(Catalog.self, from: data).projects else { return [:] }
        var names: [String: String] = [:]
        for project in projects where project.source == "registered" || project.source == "cloned" {
            let name = self.label(project.displayName, limit: 128)
            // The registry can synthesize a title from the checkout directory.
            guard let root = project.repoRoot, !name.isEmpty, !name.contains("/"),
                  name != self.label(URL(fileURLWithPath: root).lastPathComponent, limit: 128) else { continue }
            names[project.id] = name
        }
        guard !names.isEmpty else { return [:] }
        var result: [String: String] = [:]
        // Keep the Gateway order and bound extra work even if every conversation is slow.
        for session in sessions {
            if Task.isCancelled || ContinuousClock.now >= deadline { break }
            guard let data = try? await describe(session.key, session.agentId),
                  let id = try? decoder.decode(Description.self, from: data).session?.projectId,
                  let name = names[id] else { continue }
            for jobId in grouped[session] ?? [] {
                result[jobId] = name
            }
        }
        return result
    }

    struct Hours: Codable, Equatable {
        let start: String
        let end: String
        var timezone: String?
    }

    struct Plan: Encodable, Equatable {
        let id: String
        let name: String
        let projectName: String?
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

    init(jobs: [Job], language: String, timezone: String, userTimezone: String?, projectNames: [String: String] = [:]) {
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
                id: job.id,
                name: job.name,
                projectName: projectNames[job.id],
                kind: schedule.kind,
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
