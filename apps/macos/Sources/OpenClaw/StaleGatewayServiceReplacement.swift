import Foundation

/// An in-place app update leaves the previous build's app-managed Gateway service running.
/// That Gateway owns shared state, so this build's CLI can neither migrate client credentials
/// nor install its service while it runs, and cannot install the service before credentials are
/// migrated. Startup therefore stops the stale service, prepares credentials, then installs this
/// build's runtime. `PostUpdateController` still verifies and retries the result.
@MainActor
struct StaleGatewayServiceReplacement {
    let stop: () async -> String?
    let restore: () async -> Void
    let install: () async -> String?

    /// Returns the install failure, if any. Credentials are ready then, so startup continues.
    func run(prepareCredentials: () async throws -> Void) async throws -> String? {
        if let error = await self.stop() { throw GatewayHostingError(message: error) }
        do {
            try await prepareCredentials()
        } catch {
            // Only unmigrated state can return to the previous build; after migration its CLI refuses.
            await self.restore()
            throw error
        }
        return await self.install()
    }

    /// Replacing the service moves the Gateway to this build's version, so it follows the same
    /// update policy as setup and post-update repair: extended-stable and channel install
    /// policies keep the operator's Gateway.
    nonisolated static func admits(
        connectionMode: AppState.ConnectionMode,
        hostsLocalGateway: Bool,
        isPaused: Bool,
        launchAgentUsesManagedCLI: Bool,
        gatewayUpdateChannel: String?,
        installPolicy: String?,
        launchAgentWriteDisabled: Bool) -> Bool
    {
        GatewayAutostartPolicy.shouldStartGateway(
            mode: connectionMode,
            paused: isPaused,
            hostsLocalGateway: hostsLocalGateway) && CLIInstallPrompter.managedRepairGatesOpen(
            launchAgentUsesManagedCLI: launchAgentUsesManagedCLI,
            gatewayUpdateChannel: gatewayUpdateChannel,
            installPolicy: installPolicy,
            launchAgentWriteDisabled: launchAgentWriteDisabled)
    }

    static func detect(bundle: Bundle = .main, profile: AppProfile = .current) async -> Self? {
        let app = AppStateStore.shared
        let hostsLocalGateway = app.hostsLocalGatewayWithRemotePrimary
        return await self.detect(
            bundle: bundle, profile: profile, mode: app.connectionMode,
            hostsLocalGateway: hostsLocalGateway, paused: app.isPaused)
    }

    private static func detect(
        bundle: Bundle, profile: AppProfile, mode: AppState.ConnectionMode,
        hostsLocalGateway: Bool, paused: Bool) async -> Self?
    {
        let allowUnconfigured = mode == .remote && hostsLocalGateway
        let runtimes = profile.stateDirectoryURL().appendingPathComponent("runtime", isDirectory: true)
        guard let buildID = bundle.infoDictionary?["OpenClawRuntimeBuildID"] as? String,
              let previous = GatewayLaunchAgentManager.installedServiceCLI()
        else { return nil }
        let appManaged = CLIInstallPrompter.launchAgentUsesManagedCLI(programArguments: previous.prefix + ["gateway"])
        guard Self.admits(
            connectionMode: mode,
            hostsLocalGateway: hostsLocalGateway,
            isPaused: paused,
            launchAgentUsesManagedCLI: appManaged,
            gatewayUpdateChannel: OpenClawConfigFile.gatewayUpdateChannel(),
            installPolicy: CLIInstallPolicy.storedPolicy(),
            launchAgentWriteDisabled: GatewayLaunchAgentManager.isLaunchAgentWriteDisabled()),
            GatewayLaunchAgentManager.bundledRuntimeReplacementError(
                appManaged: appManaged,
                installedRuntimePath: previous.prefix.first,
                stateDirectory: profile.stateDirectoryURL()) == nil,
            // Ordinary launches stop here; only a stale service seeds this build early.
            !previous.matchesBundledRuntime(BundledRuntime(root: runtimes.appendingPathComponent(buildID))),
            let runtime = try? await BundledRuntime.seed(bundle: bundle, profile: profile)
        else { return nil }
        return Self.replacing(previous, with: runtime, allowUnconfigured: allowUnconfigured)
    }

    /// Every lifecycle call keeps the service custody captured at detection, so a service the
    /// operator reassigns while this build seeds or migrates is refused before dispatch.
    static func replacing(
        _ previous: GatewayLaunchAgentManager.InstalledServiceCLI,
        with runtime: BundledRuntime,
        allowUnconfigured: Bool) -> Self?
    {
        guard let authority = previous.serviceAuthority,
              let recovery = try? GatewayLaunchAgentManager.updatedBundledResumeCLI(
                  previous, runtime: runtime, stateDirectory: AppProfile.current.stateDirectoryURL())
        else { return nil }
        let checkCurrent: @MainActor @Sendable () async throws -> Void = {
            if let error = GatewayLaunchAgentManager.serviceUpdateAuthorityError(for: previous) {
                throw GatewayHostingError(message: error)
            }
        }
        return Self(
            stop: {
                // The app owns this service; --force only answers the CLI's non-interactive guard.
                await GatewayLaunchAgentManager.runDaemonCommand(
                    ["stop", "--force"],
                    runtime: runtime,
                    expectedServiceAuthority: authority,
                    checkCurrent: checkCurrent)
            },
            restore: {
                _ = await GatewayLaunchAgentManager.runDaemonCommand(
                    ["start"], installedCLI: previous, expectedServiceAuthority: authority, checkCurrent: checkCurrent)
            },
            install: {
                var service = recovery
                do {
                    service.environment = try GatewayProcessManager.shared.appHostedEnvironment(
                        runtime: runtime, capturedServiceEnvironment: previous.environment)
                } catch {
                    return error.localizedDescription
                }
                return await GatewayLaunchAgentManager.reinstallBundledRuntime(
                    runtime: runtime,
                    recoveringStoppedService: service,
                    port: GatewayEnvironment.gatewayPort(),
                    allowUnconfigured: allowUnconfigured,
                    expectedServiceAuthority: authority,
                    checkCurrent: checkCurrent)
            })
    }
}

extension StaleGatewayServiceReplacement {
    /// PKG has already drained this LaunchAgent. Use the same seed, credential and
    /// service owners as interactive startup, without launching SwiftUI or a second Gateway.
    static func runPackageHandoff() -> Int32 {
        let profile = AppProfile.current
        guard !AppLaunchRuntimePlan.current.allowsActivation, !AppLaunchRuntimePlan.current.attachOnly,
              DesktopAccount.enabled,
              profile.validationError == nil, !AppDefaults.standard.bool(forKey: pauseDefaultsKey),
              !AppDefaults.standard.bool(forKey: GatewayHosting.explicitAppKey),
              case let .acquired(lock) = AppInstanceLock.acquire(url: profile.instanceLockURL())
        else {
            AskPepioLaunchTiming.mark("gateway.packageDeferred", "reason=policyOrLock")
            return 1
        }
        defer { withExtendedLifetime(lock) {} }
        var result: Int32?
        Task { @MainActor in
            defer { CFRunLoopStop(CFRunLoopGetMain()) }
            do {
                result = try await self.replaceStoppedPackageService(profile: profile) ? 0 : 1
            } catch {
                AskPepioLaunchTiming.mark("gateway.packageDeferred", "reason=preparationFailed")
                result = 1
            }
        }
        while true {
            if let result { return result }
            CFRunLoopRun()
        }
    }

    private static func replaceStoppedPackageService(profile: AppProfile) async throws -> Bool {
        let start = ContinuousClock.now
        guard let session = try DesktopAccount.session(),
              try DesktopAccount.profile(for: session.user) == profile,
              session.canRecoverLocalGateway(
                  in: DesktopAccount.loginDirectory(profile), config: OpenClawConfigFile.loadDict())
        else {
            AskPepioLaunchTiming.mark("gateway.packageDeferred", "reason=workspaceOrService")
            return false
        }
        // A package bootout leaves the old plist on disk. Explicit launchd absence
        // and a free port prove the stop without starting a full daemon status CLI.
        let port = GatewayEnvironment.gatewayPort()
        if let tcp = UInt16(exactly: port), await AskPepioGatewayListener.registrationAbsent(profile: profile),
           RemotePortTunnel.portIsFree(tcp)
        {
            AskPepioLaunchTiming.span("gateway.packageStopCheck", from: start, "via=launchd")
        } else {
            guard let state = try await GatewayLaunchAgentManager.loadedGatewayState(port: port),
                  state.runningPID == nil else {
                AskPepioLaunchTiming.mark("gateway.packageDeferred", "reason=serviceNotStopped")
                return false
            }
            AskPepioLaunchTiming.span("gateway.packageStopCheck", from: start, "via=cli")
        }
        let seedStart = ContinuousClock.now
        guard let replacement = await self.detect(
            bundle: .main, profile: profile, mode: .local, hostsLocalGateway: false, paused: false)
        else {
            AskPepioLaunchTiming.mark("gateway.packageDeferred", "reason=runtimeOrOwnership")
            return false
        }
        AskPepioLaunchTiming.span("gateway.packageSeed", from: seedStart)
        let credentials = ContinuousClock.now
        try await ClientCredentialStartup.prepare(
            executionRoot: OpenClawPaths.stateDirURL, configURL: OpenClawPaths.configURL)
        AskPepioLaunchTiming.span("native.credentials", from: credentials, "path=package")
        let success = await replacement.install() == nil
        AskPepioLaunchTiming.mark("gateway.packageReplacement", "ok=\(success)")
        return success
    }
}
