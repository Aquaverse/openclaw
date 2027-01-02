import CryptoKit
import Foundation
import OpenClawNativeState

/// Hints about completed maintenance only. Never used to admit a session or a Gateway.
@MainActor
enum AskPepioStartupChecks {
    // Give WebKit and the first history subscription priority over background
    // CLI readers. A hidden or failed document must never strand maintenance.
    private static var presentationDeadline: ContinuousClock.Instant?
    static func preparingDashboard() {
        self.presentationDeadline = .now + .seconds(6)
    }

    // Only a successful local workspace probe can opt in. A changed login,
    // installation, listener or profile falls back to shell-only preparation.
    private static var resumedStamp: String?

    static func workspaceResumed() {
        self.resumedStamp = self.launch?.stamp
    }

    static func prepareShellOnly() -> Bool {
        defer { self.resumedStamp = nil }
        let ready = self.launch.map {
            $0.stamp == self.resumedStamp && Int($0.port) == GatewayEnvironment.gatewayPort() &&
                self.canReuseCredentials(root: AppProfile.current.stateDirectoryURL())
        } ?? false
        AskPepioLaunchTiming.mark("dashboard.preload", ready ? "mode=verifiedLocal" : "mode=shell")
        return !ready
    }

    private static var scheduledCleanup = false

    static func dashboardReady() {
        self.presentationDeadline = nil
        guard !self.scheduledCleanup, BundledRuntime.isBundledApp,
              AppDistribution.current.identityPrefix == "ai.pepio" else { return }
        self.scheduledCleanup = true
        let backups = AppProfile.current.stateDirectoryURL().appendingPathComponent("backups")
        Task.detached(priority: .utility) {
            // Keep bulk filesystem work outside the first transcript and plugin warmup. A quit leaves the retired tree for the next launch.
            try? await Task.sleep(for: .seconds(45))
            let start = ContinuousClock.now
            let result = self.cleanRetiredPackages(in: backups)
            await AskPepioLaunchTiming.span("background.pkgCleanup", from: start, result)
        }
    }

    nonisolated static func cleanRetiredPackages(in backups: URL) -> String {
        let fm = FileManager.default
        var removed = 0
        var failed = 0
        do {
            guard try backups.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink == false else {
                return "result=skipped"
            }
            for url in try fm.contentsOfDirectory(at: backups, includingPropertiesForKeys: nil) {
                // The installer's atomic rename is the commit point. Never follow runtime-target
                // or traverse an uncommitted rollback, a backup alias, or current/previous.
                guard url.lastPathComponent.wholeMatch(of: /\.pkg-runtime-retired-[0-9]{8}-[0-9]{6}-[0-9]+/) != nil,
                      let info = try? url.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey]),
                      info.isDirectory == true, info.isSymbolicLink == false else { continue }
                do {
                    try fm.removeItem(at: url)
                    removed += 1
                } catch {
                    failed += 1
                }
            }
        } catch {
            return "result=unavailable"
        }
        return "removed=\(removed) failed=\(failed)"
    }

    static func waitForPresentation() async {
        guard let deadline = self.presentationDeadline else { return }
        while self.presentationDeadline != nil, ContinuousClock.now < deadline, !Task.isCancelled {
            try? await Task.sleep(for: .milliseconds(150))
        }
        if !Task.isCancelled, self.presentationDeadline == nil {
            try? await Task.sleep(for: .seconds(1))
        }
    }

    enum Step: String { case nexus, launchAgent }
    private static var launch: (profile: AppProfile, pid: Int32, port: UInt16, stamp: String)?

    // Cold checks precede creation of the plist and PID. Carry only successful checks
    // across that boundary, and only if their account/config/build inputs stayed fixed.
    private static var cold: (profile: AppProfile, port: UInt16, inputs: String)?
    private static var completedCold = Set<Step>()

    static func beginCold(profile: AppProfile, port: UInt16) {
        self.resumedStamp = nil
        self.launch = nil
        self.completedCold.removeAll()
        self.cold = self.fingerprint(profile: profile, pid: 0, port: port).map { (profile, port, $0) }
    }

    static func verifiedService(pid: Int32, port: Int) {
        guard let cold, port == Int(cold.port) else { return }
        self.cold = nil
        guard self.fingerprint(profile: cold.profile, pid: 0, port: cold.port) == cold.inputs else {
            AskPepioLaunchTiming.mark("maintenance.seed", "mode=changed")
            return
        }
        self.begin(profile: cold.profile, pid: pid, port: cold.port)
        guard self.launch != nil else { return }
        for step in self.completedCold { self.completed(step, pid: pid) }
        self.completed(.launchAgent, pid: pid)
        AskPepioLaunchTiming.mark("maintenance.seed", "checks=\(self.completedCold.count)")
    }

    static func begin(profile: AppProfile, pid: Int32, port: UInt16) {
        self.launch = nil
        guard let stamp = self.fingerprint(profile: profile, pid: pid, port: port) else { return }
        self.launch = (profile, pid, port, stamp)
    }

    private static func fingerprint(profile: AppProfile, pid: Int32, port: UInt16) -> String? {
        guard let executable = Bundle.main.executableURL else { return nil }
        let root = profile.stateDirectoryURL()
        return self.stamp(
            pid: pid, port: port, executable: executable,
            config: root.appendingPathComponent("openclaw.json"),
            owner: DesktopAccount.loginDirectory(profile).appendingPathComponent("browser-owner"),
            marker: root.appendingPathComponent(".nexus-preset-applied"),
            plist: GatewayLaunchAgentManager.plistURL(
                homeDirectory: FileManager.default.homeDirectoryForCurrentUser, profile: profile))
    }

    static func stamp(pid: Int32, port: UInt16, executable: URL, config: URL, owner: URL,
                      marker: URL, plist: URL) -> String? {
        var info = stat()
        guard lstat(executable.path, &info) == 0,
              let data = try? Data(contentsOf: config),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let plugins = json["plugins"] as? [String: Any],
              let entries = plugins["entries"] as? [String: Any],
              entries["nexus-agent-core"] != nil,
              data.range(of: Data("$include".utf8)) == nil else { return nil }
        // Reinstalling the same version replaces the executable. A fresh login rotates
        // browser-owner, including when the previous account returns on this device.
        var hash = SHA256()
        hash.update(data: Data("\(pid):\(port):\(info.st_ino):\(info.st_mtimespec):\(config.path)".utf8))
        hash.update(data: data)
        for file in (pid == 0 ? [owner, marker] : [owner, marker, plist]) {
            guard let bytes = try? Data(contentsOf: file), !bytes.isEmpty else { return nil }
            hash.update(data: SHA256.hash(data: bytes).withUnsafeBytes { Data($0) })
        }
        return Data(hash.finalize()).base64EncodedString()
    }

    static func matches(_ step: Step, pid: Int32? = nil) -> Bool {
        guard let launch, pid == nil || launch.pid == pid,
              AppDefaults.standard.string(forKey: "askpepio.startup.\(step.rawValue)") == launch.stamp,
              self.fingerprint(profile: launch.profile, pid: launch.pid, port: launch.port) == launch.stamp
        else { return false }
        return true
    }

    static func completed(_ step: Step, pid: Int32? = nil) {
        if self.cold != nil, pid == nil {
            self.completedCold.insert(step)
            return
        }
        guard let launch, pid == nil || pid == launch.pid else { return }
        // Record the inputs we checked. A concurrent edit won't match on next launch.
        AppDefaults.standard.set(launch.stamp, forKey: "askpepio.startup.\(step.rawValue)")
    }

    // The canonical store validates its own format across App upgrades. Only reuse
    // it for the current live profile, never for a cold install or a stale service.
    static func canReuseCredentials(root: URL) -> Bool {
        guard let launch, launch.profile.stateDirectoryURL().standardizedFileURL == root.standardizedFileURL,
              !DesktopAccount.requiresSignIn(in: DesktopAccount.loginDirectory(launch.profile)),
              ProcessSocketListenerInspector.isListening(pid: launch.pid, port: launch.port),
              self.fingerprint(profile: launch.profile, pid: launch.pid, port: launch.port) == launch.stamp
        else { return false }
        return self.credentialsReady(root: root)
    }

    static func credentialsReady(root: URL) -> Bool {
        guard let store = try? OpenClawClientCredentialStore(
            rootURL: root, createIfMissing: false, busyTimeoutMilliseconds: 0) else { return false }
        defer { store.close() }
        // Opening without migration validates schema, integrity, phase and shared-file binding.
        guard let state = try? store.readReceipt() else { return false }
        return state.receipt.sharedFile != nil && state.receipt.source?.kind == "canonical"
    }
}
