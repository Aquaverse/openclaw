import AppKit
import Foundation

extension DesktopAccount.Session {
    func canResume(in directory: URL, current: Self?, now: TimeInterval) -> Bool {
        guard let current, current.user == self.user, current.token == self.token,
              self.accessRefreshLeftDays != nil,
              self.accessExpiresAt.map({ $0 > now }) ?? true,
              self.refreshExpiresAt.map({ $0 > now }) ?? true,
              !self.needsRefresh else { return false }
        return self.ownsUnlockedWorkspace(in: directory)
    }

    // Account authentication has already selected this process's profile. A failed
    // upgrade can leave the local route masked by the app's "set up later" flag.
    func canRecoverLocalGateway(in directory: URL, config: [String: Any]) -> Bool {
        guard let gateway = config["gateway"] as? [String: Any],
              gateway["mode"] as? String == "local" else { return false }
        return self.ownsUnlockedWorkspace(in: directory)
    }

    func ownsUnlockedWorkspace(in directory: URL) -> Bool {
        guard !self.token.isEmpty, !DesktopAccount.requiresSignIn(in: directory),
              let owner = try? String(contentsOf: directory.appendingPathComponent("browser-owner"), encoding: .utf8)
        else { return false }
        let fields = owner.components(separatedBy: "\n")
        return (fields.count == 3 || fields.count == 5) && fields[0] == self.user.uuidString.lowercased() &&
            fields[1].utf8.count == 64 && fields[1].allSatisfy(\.isHexDigit) && fields[2] == self.email
    }
}

extension DesktopAccount {
    // Only overlap remote verification with an existing workspace. This probe cannot
    // install, start or authenticate a Gateway. Normal authenticated attach still runs.
    @MainActor static func runningWorkspace(profile: AppProfile, pid: Int32) async -> Bool {
        guard !CommandResolver.connectionModeIsRemote(),
              let port = UInt16(exactly: GatewayEnvironment.gatewayPort()),
              ProcessSocketListenerInspector.isListening(pid: pid, port: port),
              let url = URL(string: "http://127.0.0.1:\(port)/readyz") else { return false }
        AskPepioStartupChecks.begin(profile: profile, pid: pid, port: port)
        // A PKG upgrade replaces the executable and service PID. Re-attest the
        // live service without marking the new build's maintenance audit complete.
        let audited = AskPepioStartupChecks.matches(.launchAgent, pid: pid)
        if !audited {
            guard await AskPepioGatewayListener.matchesInstalledWorkspace(profile: profile, pid: pid, port: port)
            else { return false }
        }
        let start = ContinuousClock.now
        defer { AskPepioLaunchTiming.span("gateway.resumeProbe", from: start) }
        struct Readiness: Decodable { let coreReady: Bool }
        let request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 1)
        guard let (data, response) = try? await URLSession.shared.data(for: request),
              response.url == url, let http = response as? HTTPURLResponse,
              [200, 503].contains(http.statusCode),
              (try? JSONDecoder().decode(Readiness.self, from: data))?.coreReady == true,
              ProcessSocketListenerInspector.isListening(pid: pid, port: port)
        else { return false }
        if audited { return AskPepioStartupChecks.matches(.launchAgent, pid: pid) }
        guard AskPepioStartupChecks.canReuseCredentials(root: profile.stateDirectoryURL()) else { return false }
        AskPepioLaunchTiming.mark("gateway.resumeService", "mode=live")
        return true
    }

    @MainActor static func finishVerification(_ owner: Task<UUID, Error>, session: Session) async {
        do {
            if try await owner.value == session.user {
                try self.restoreVerifiedWorkspace(in: self.loginDirectory(.current), verified: session,
                                                  current: self.session())
                AskPepioLaunchTiming.mark("account.verified", "mode=background")
                return
            }
        } catch AskPepioAccounts.Failure.rejected(401), AskPepioAccounts.Failure.rejected(403) {
            // Explicit revocation follows the same local shutdown as desktop logout.
        } catch {
            AskPepioLaunchTiming.mark("account.validation.unavailable", "mode=background")
            return
        }
        AskPepioLaunchTiming.mark("account.validation.rejected", "mode=background")
        guard let current = try? self.session(), current.user == session.user,
              current.token == session.token else { return }
        NSApp.hide(nil)
        do {
            try await self.signOutAndReturnToLogin()
        } catch {
            AskPepioLaunchTiming.mark("account.signout.failed")
            AppDelegate.requestTermination()
        }
    }
}
