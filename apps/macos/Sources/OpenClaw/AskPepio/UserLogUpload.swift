import Foundation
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
    private var launch: (user: UUID, files: UserLogFiles)?
    private var worker: Task<Void, Never>?
    private var changing = false
    private var failed = false

    private func key(_ user: UUID) -> String {
        "AskPepio.userLogs.\(user.uuidString)"
    }

    // Record only sizes before Gateway startup. No network until the workspace is ready.
    func prepareLaunch(user: UUID, profile: AppProfile) {
        guard Self.available, UserDefaults.standard.bool(forKey: self.key(user)) else { return }
        var files = UserLogFiles(runtime: profile.stateDirectoryURL().appendingPathComponent("logs"),
                                 desktop: AppDistribution.current.logDirectoryURL())
        do {
            try files.begin()
            self.launch = (user, files)
        } catch {
            self.logger.warning("Launch log baseline unavailable")
        }
    }

    func start() {
        defer { self.launch = nil }
        guard Self.available, let account = try? DesktopAccount.session(),
              UserDefaults.standard.bool(forKey: self.key(account.user)) else { return }
        self.run(account.user, baseline: self.launch?.user == account.user ? self.launch?.files : nil)
    }

    func stop() {
        self.worker?.cancel()
        self.worker = nil
    }

    private func run(_ user: UUID, baseline: UserLogFiles? = nil) {
        guard self.worker == nil else { return }
        let runtime = AppProfile.current.stateDirectoryURL().appendingPathComponent("logs")
        let desktop = AppDistribution.current.logDirectoryURL()
        self.worker = Task(priority: .utility) {
            var files = baseline ?? UserLogFiles(runtime: runtime, desktop: desktop)
            var started = baseline != nil
            var pending: UserLogFiles.Part?
            if started { try? await Task.sleep(for: .seconds(300)) }
            while !Task.isCancelled {
                do {
                    try self.check(user)
                    if !started {
                        try files.begin()
                        started = true
                    } else {
                        let device = try AskPepioAccounts.deviceID()
                        let start = Date()
                        var count = 0
                        if let part = pending {
                            try await self.send("upload", body: part.body, user: user)
                            files.positions[part.url] = part.next
                            pending = nil
                            count += 1
                        }
                        for url in try files.sources() {
                            try Task.checkCancellation()
                            let snapshot = files
                            guard let part = try await Task.detached(priority: .utility, operation: {
                                try snapshot.read(url, device: device)
                            }).value else { continue }
                            pending = part
                            try await self.send("upload", body: part.body, user: user)
                            pending = nil
                            files.positions[url] = part.next
                            count += 1
                        }
                        self.failed = false
                        if count > 0 {
                            self.logger.info("uploaded=\(count) elapsedMs=\(Int(Date().timeIntervalSince(start) * 1000))")
                        }
                    }
                } catch {
                    guard !Task.isCancelled, Self.available else { return }
                    self.failed = true
                    self.logger.warning("Upload failed; retry next cycle")
                }
                try? await Task.sleep(for: .seconds(300))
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
        let key = self.key(user)
        let defaults = UserDefaults.standard
        var deletionFailed = false
        switch action {
        case "status": break
        case "enable":
            defaults.set(true, forKey: key)
            self.run(user)
        case "disable", "delete":
            defaults.set(false, forKey: key)
            let previous = self.worker
            self.stop()
            await previous?.value
            self.failed = false
            if action == "delete" {
                do {
                    try await self.send("delete", body: Data("{}".utf8), user: user)
                } catch {
                    deletionFailed = true
                    self.logger.warning("Deletion failed")
                }
            }
        default: throw DesktopAccount.Failure.identity
        }
        return ["enabled": defaults.bool(forKey: key), "failed": self.failed, "deletionFailed": deletionFailed]
    }
}
