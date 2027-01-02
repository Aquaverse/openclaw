import AppKit
import OSLog

@MainActor
final class UserLogUpload {
    static let shared = UserLogUpload()

    // Recheck the installed bundle, including when an older process survived an overwrite.
    static var available: Bool {
        guard DesktopAccount.enabled,
              Bundle.main.object(forInfoDictionaryKey: "AskPepioUserLogs") as? Bool == true,
              let data = try? Data(contentsOf: Bundle.main.bundleURL.appendingPathComponent("Contents/Info.plist")),
              let plist = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any]
        else { return false }
        return plist["AskPepioUserLogs"] as? Bool == true
    }

    private let logger = Logger(subsystem: "ai.pepio", category: "user-logs")
    private let activeKey = "AskPepio.userLogs.active"
    private var checkpoint: UserLogFiles.Checkpoint?
    private var worker: Task<Void, Never>?
    private var changing = false
    private var failed = false

    private func save(_ state: UserLogFiles.Checkpoint) throws {
        let data = try PropertyListEncoder().encode(state)
        UserDefaults.standard.set(data, forKey: UserLogPreference(user: state.owner).key + ".progress")
        self.checkpoint = state
    }

    // The daily files belong to one profile. The two desktop logs span every login.
    func prepareLaunch(user: UUID, profile: AppProfile) {
        self.stop()
        self.checkpoint = nil
        self.failed = false
        let defaults = UserDefaults.standard
        guard Self.available else {
            defaults.removeObject(forKey: self.activeKey)
            return
        }
        do {
            var files = UserLogFiles(runtime: profile.stateDirectoryURL().appendingPathComponent("logs"),
                                     desktop: AppDistribution.current.logDirectoryURL(), profileName: profile.name)
            let preference = UserLogPreference(user: user)
            let key = preference.key
            let previous = defaults.data(forKey: key + ".progress").flatMap {
                try? PropertyListDecoder().decode(UserLogFiles.Checkpoint.self, from: $0)
            }
            var state: UserLogFiles.Checkpoint
            if var prior = previous, prior.owner == user {
                if defaults.string(forKey: self.activeKey) != key {
                    try files.begin()
                    prior.resetShared(to: files)
                }
                let retired = prior.retireRawPending()
                if retired > 0 {
                    self.logger.warning("Skipped uncertain pre-redaction log frames count=\(retired)")
                }
                state = prior
            } else {
                try files.begin()
                state = .init(owner: user, floor: files.offsets, confirmed: [:])
                // Older opt-ins promised new bytes only. Do not backfill without a new confirmation.
                if preference.isConfigured && preference.enabled {
                    try files.skipExisting()
                    state.confirmed = files.offsets
                }
            }
            if !preference.isConfigured && state.preparedDay == nil {
                state.enable(at: Date())
            }
            try self.save(state)
            defaults.set(key, forKey: self.activeKey)
        } catch {
            self.logger.warning("Launch log baseline unavailable")
        }
    }

    func start() {
        guard Self.available, let state = self.checkpoint,
              UserLogPreference(user: state.owner).enabled else { return }
        self.run(state)
    }

    func stop() {
        self.worker?.cancel()
        self.worker = nil
    }

    func didSignOut() {
        self.stop()
        self.checkpoint = nil
        UserDefaults.standard.removeObject(forKey: self.activeKey)
    }

    private func run(_ initial: UserLogFiles.Checkpoint) {
        guard self.worker == nil else { return }
        let user = initial.owner
        let runtime = AppProfile.current.stateDirectoryURL().appendingPathComponent("logs")
        let desktop = AppDistribution.current.logDirectoryURL()
        self.worker = Task(priority: .utility) {
            let schedule = UserLogUploadSchedule(center: NSWorkspace.shared.notificationCenter)
            defer { schedule.stop() }
            var state = initial
            var files = UserLogFiles(runtime: runtime, desktop: desktop, profileName: AppProfile.current.name)
            var prepared = false
            while !Task.isCancelled, UserLogPreference(user: user).enabled {
                let start = Date()
                do {
                    try self.check(user)
                    if !prepared {
                        files.resume(state, user: user)
                        if let day = state.backfill {
                            let snapshot = files
                            files = try await Task.detached(priority: .utility) {
                                var ready = snapshot
                                try ready.prepareBackfill(since: day)
                                return ready
                            }.value
                            try Task.checkCancellation()
                            state.preparedDay = UserLogFiles.day(day)
                            state.backfill = nil
                            state.confirmed = files.offsets
                            try self.save(state)
                        }
                        prepared = true
                    }
                    let device = try AskPepioAccounts.deviceID()
                    var count = 0
                    // Drain large files fairly without waiting five minutes per chunk.
                    let snapshot = files
                    var batch = try await Task.detached(priority: .utility) { try snapshot.batch() }.value
                    let sources = batch.keys.sorted { $0.path < $1.path }
                    while !batch.isEmpty && count < 64 {
                        for url in sources {
                            guard let end = batch[url] else { continue }
                            try Task.checkCancellation()
                            let snapshot = files
                            let name = url.lastPathComponent
                            let pending = state.pending[name]
                            guard let part = try await Task.detached(priority: .utility, operation: {
                                try snapshot.read(url, device: device, pending: pending, through: end)
                            }).value else {
                                batch[url] = nil
                                continue
                            }
                            try Task.checkCancellation()
                            state.pending[name] = part.next
                            try self.save(state)
                            try await self.send("upload", body: part.body, user: user)
                            try Task.checkCancellation()
                            state.pending[name] = nil
                            files.positions[url] = part.next
                            state.confirmed[name] = part.next
                            try self.save(state)
                            count += 1
                            if part.next.offset >= end.offset { batch[url] = nil }
                        }
                    }
                    self.failed = false
                    if count > 0 {
                        self.logger.info("uploaded=\(count) elapsedMs=\(Int(Date().timeIntervalSince(start) * 1000))")
                    }
                } catch {
                    guard !Task.isCancelled, Self.available else { return }
                    self.failed = true
                    self.logger.warning("Upload failed; retry next cycle elapsedMs=\(Int(Date().timeIntervalSince(start) * 1000))")
                }
                if await schedule.wait() {
                    self.logger.info("Checking for new log data after system wake")
                }
            }
        }
    }

    private func check(_ user: UUID) throws {
        try Task.checkCancellation()
        guard Self.available, let session = try DesktopAccount.session(), session.user == user,
              try DesktopAccount.profile(for: user) == .current,
              session.ownsUnlockedWorkspace(in: DesktopAccount.loginDirectory(.current))
        else { throw DesktopAccount.Failure.identity }
    }

    private func send(_ action: String, body: Data, user: UUID) async throws {
        try self.check(user)
        let client = try AskPepioAccounts()
        let session = try await DesktopAccount.authorizedSession(client: client)
        try self.check(user)
        guard session.user == user else { throw DesktopAccount.Failure.identity }
        _ = try await client.send(path: "v1/user-logs/" + action, body: body, token: session.token)
    }

    func request(_ action: String, user: UUID) async throws -> [String: Bool] {
        try self.check(user)
        guard !self.changing else { throw DesktopAccount.Failure.identity }
        self.changing = true
        defer { self.changing = false }
        let preference = UserLogPreference(user: user)
        if self.checkpoint == nil { self.prepareLaunch(user: user, profile: .current) }
        guard var state = self.checkpoint, state.owner == user else { throw DesktopAccount.Failure.identity }
        var deletionFailed = false
        switch action {
        case "status": break
        case "enable":
            if !preference.enabled {
                state.enable(at: Date())
                try self.save(state)
            }
            preference.enabled = true
            self.run(state)
        case "disable", "delete":
            preference.enabled = false
            let previous = self.worker
            self.stop()
            await previous?.value
            self.failed = false
            if action == "delete" {
                do {
                    try self.check(user)
                    let files = UserLogFiles(
                        runtime: AppProfile.current.stateDirectoryURL().appendingPathComponent("logs"),
                        desktop: AppDistribution.current.logDirectoryURL(), profileName: AppProfile.current.name)
                    try state.markDeleted(in: files, at: Date())
                    try self.save(state)
                    try await self.send("delete", body: Data("{}".utf8), user: user)
                } catch {
                    deletionFailed = true
                    self.logger.warning("Deletion failed")
                }
            }
        default: throw DesktopAccount.Failure.identity
        }
        return ["enabled": preference.enabled, "failed": self.failed, "deletionFailed": deletionFailed]
    }
}
