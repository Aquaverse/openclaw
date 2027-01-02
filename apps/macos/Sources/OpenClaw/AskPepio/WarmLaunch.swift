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

    /// Account authentication has already selected this process's profile. A failed
    /// upgrade can leave the local route masked by the app's "set up later" flag.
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
        // Legacy bindings and the optional three-field Gateway reporting grant.
        return [3, 5, 6, 7, 8, 11].contains(fields.count) && fields[0] == self.user.uuidString.lowercased() &&
            fields[1].utf8.count == 64 && fields[1].allSatisfy(\.isHexDigit) && fields[2] == self.email
    }
}

extension DesktopAccount {
    /// PKG and email sign-in deliberately use --skip-daemon. A newly selected profile
    /// may have no Node installation to infer service hosting from (notably ap-*).
    @MainActor static func prepareLocalGateway(launchPlan: AppLaunchRuntimePlan) throws {
        guard self.enabled, launchPlan.allowsAutomaticPresentation, !launchPlan.attachOnly else { return }
        let state = AppStateStore.shared
        let restore = state.connectionMode == .unconfigured && state.onboardingSeen
        let selectHosting = GatewayHosting.prefersAccountService(defaults: AppDefaults.standard)
        defer {
            let hosting = GatewayProcessManager.shared.gatewayHosting
            AskPepioLaunchTiming.mark(
                "gateway.hosting",
                "mode=\(hosting.rawValue) local=\(state.connectionMode == .local)")
        }
        let saved = AppDefaults.standard.data(forKey: GatewayLaunchAgentManager.resumeCommandKey)
        let checkResume = saved != nil &&
            (selectHosting || AppDefaults.standard.string(forKey: GatewayHosting.defaultsKey) == GatewayHosting.service.rawValue) &&
            GatewayLaunchAgentManager.launchdProgramArguments()?.isEmpty == true
        guard restore || (state.connectionMode == .local && (selectHosting || checkResume)),
              !state.isPaused, !GatewayLaunchAgentManager.isLaunchAgentWriteDisabled(),
              let session = try self.session(),
              session.canRecoverLocalGateway(in: self.loginDirectory(.current), config: OpenClawConfigFile.loadDict())
        else { return }
        let manager = GatewayProcessManager.shared
        let ownership = manager.installation
        AskPepioLaunchTiming.mark("gateway.accountSetup", "ownership=\(ownership) restore=\(restore)")
        guard ownership == .managed else { return }
        if restore {
            state.connectionMode = .local
            AskPepioLaunchTiming.mark("gateway.restoreLocalMode")
        }
        guard [nil, "exact"].contains(CLIInstallPolicy.storedPolicy()) else {
            AskPepioLaunchTiming.mark("gateway.resumeCheck", "result=customPolicy")
            return
        }
        if checkResume, let saved {
            if manager.retainedServiceCLI == nil {
                let decision = GatewayLaunchAgentManager.accountResumeDecision(
                    saved, stateDirectory: AppProfile.current.stateDirectoryURL(), profile: .current)
                AskPepioLaunchTiming.mark("gateway.resumeCheck", "result=\(decision.rawValue)")
                if decision.rebuild {
                    // didSet removes only the current profile's obsolete preference.
                    manager.retainedServiceCLI = nil
                    AskPepioLaunchTiming.mark("gateway.resumeRepair", "action=\(decision.rawValue)")
                }
            } else {
                AskPepioLaunchTiming.mark("gateway.resumeCheck", "result=inMemory")
            }
        }
        if selectHosting {
            manager.storeHosting(.service)
        }
    }

    /// Only overlap remote verification with an existing workspace. This probe cannot
    /// install, start or authenticate a Gateway. Normal authenticated attach still runs.
    @MainActor static func runningWorkspace(
        profile: AppProfile, service: AskPepioGatewayListener.RunningService,
        ownerAnswered: @MainActor () -> Bool) async -> Bool
    {
        let pid = service.pid
        guard !CommandResolver.connectionModeIsRemote(),
              let port = UInt16(exactly: GatewayEnvironment.gatewayPort()),
              ProcessSocketListenerInspector.isListening(pid: pid, port: port),
              let url = URL(string: "http://127.0.0.1:\(port)/readyz") else { return false }
        AskPepioStartupChecks.begin(profile: profile, pid: pid, port: port)
        // A PKG upgrade replaces the executable and service PID. Re-attest the
        // live service without marking the new build's maintenance audit complete.
        let audited = AskPepioStartupChecks.matches(.launchAgent, pid: pid)
        if !audited {
            guard AskPepioGatewayListener.matchesInstalledWorkspace(profile: profile, service: service, port: port)
            else { return false }
        }
        let start = ContinuousClock.now
        var probes = 0
        defer { AskPepioLaunchTiming.span("gateway.resumeProbe", from: start, "attempts=\(probes)") }
        struct Readiness: Decodable { let coreReady: Bool }
        // During an upgrade launchd may already own the socket while the core is still loading.
        // Retry only an explicit warming response, within the original one-second probe budget.
        var ready = false
        for delay in [0, 150, 300, 400] {
            if delay > 0 {
                do { try await Task.sleep(for: .milliseconds(delay)) } catch { return false }
            }
            let remaining = (start + .seconds(1) - ContinuousClock.now).components
            let timeout = Double(remaining.seconds) + Double(remaining.attoseconds) / 1e18
            guard timeout > 0, !ownerAnswered(), !Task.isCancelled,
                  ProcessSocketListenerInspector.isListening(pid: pid, port: port) else { return false }
            probes += 1
            var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
            request.httpShouldHandleCookies = false
            guard let (data, response) = try? await URLSession.shared.data(for: request),
                  response.url == url, let http = response as? HTTPURLResponse,
                  [200, 503].contains(http.statusCode),
                  let status = try? JSONDecoder().decode(Readiness.self, from: data)
            else { return false }
            if status.coreReady {
                ready = true
                break
            }
            guard http.statusCode == 503 else { return false }
        }
        guard ready, ProcessSocketListenerInspector.isListening(pid: pid, port: port) else { return false }
        if audited { return AskPepioStartupChecks.matches(.launchAgent, pid: pid) }
        guard AskPepioStartupChecks.canReuseCredentials(root: profile.stateDirectoryURL()) else { return false }
        AskPepioLaunchTiming.mark("gateway.resumeService", "mode=live")
        return true
    }

    @MainActor static func finishVerification(_ owner: Task<AskPepioAccounts.Identity, Error>, session: Session) async {
        do {
            let identity = try await owner.value
            let verified = try session.verified(with: identity)
            try self.restoreVerifiedWorkspace(
                in: self.loginDirectory(.current),
                verified: verified,
                current: self.session(), identity: identity)
            AskPepioLaunchTiming.mark("account.verified", "mode=background")
            return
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
