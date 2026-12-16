import CryptoKit
import Foundation
import OpenClawNativeState

/// Hints about completed maintenance only. Never used to admit a session or a Gateway.
@MainActor
enum AskPepioStartupChecks {
    enum Step: String { case credentials, nexus, launchAgent }
    private static var launch: (profile: AppProfile, pid: Int32, port: UInt16, stamp: String)?

    static func begin(profile: AppProfile, pid: Int32, port: UInt16) {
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
        for file in [owner, marker, plist] {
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
        guard let launch, pid == nil || pid == launch.pid else { return }
        // Record the inputs we checked. A concurrent edit won't match on next launch.
        AppDefaults.standard.set(launch.stamp, forKey: "askpepio.startup.\(step.rawValue)")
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
