import AppKit
import Darwin
import Dispatch
import Foundation
import OpenClawKit
import OSLog
import SwiftUI

// Temporary file-based diagnostic logging, added because os.Logger's
// .notice() calls placed at these same call sites (see the comments on
// AutoOnboardBootstrap.logger and AppDelegate.logger) have not shown up in
// either `log stream` or `log show --last` output across several real test
// launches, despite those call sites being confirmed reached (other
// logging from later in the very same functions does show up) and the
// string literals being confirmed present in the built binary. This
// sidesteps whatever about the unified-logging path is swallowing them by
// writing straight to a plain file instead, which has no comparable
// ambiguity around log level, predicate, or store-persistence timing.
// Safe to remove, along with its call sites, once the "Setting up
// OpenClaw..." panel-timing question this exists to answer is resolved.
func traceLog(_ message: String) {
    let now = Date()
    let distribution = AppDistribution.current
    let name = distribution.identityPrefix == "ai.pepio"
        ? "launch-trace-\(DesktopDailyLogs.day(now)).log" : "launch-trace.log"
    let path = distribution.logDirectoryURL().appendingPathComponent(name, isDirectory: false).path
    let dir = (path as NSString).deletingLastPathComponent
    try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.dateFormat = "yyyy-MM-dd'T'HH:mm:ss.SSS"
    let line = "\(formatter.string(from: now)) [pid \(ProcessInfo.processInfo.processIdentifier)] \(message)\n"
    guard let data = line.data(using: .utf8) else { return }
    let fd = Darwin.open(path, O_WRONLY | O_CREAT | O_APPEND | O_CLOEXEC | O_NOFOLLOW, 0o600)
    guard fd >= 0 else { return }
    let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
    try? handle.write(contentsOf: data)
}

/// Routes private maintenance commands before SwiftUI constructs or activates the application.
@main
enum OpenClawProcessMain {
    @MainActor static func main() {
        let launchStart = ContinuousClock.now
        if let status = OpenClawProcessEntrypoint.run(arguments: CommandLine.arguments, launchApplication: {}) {
            Darwin.exit(status)
        }
        AskPepioLaunchTiming.begin(at: launchStart)
        guard GatewayKeychainAccess.configure(launchPlan: .current) == 0 else {
            fputs("OpenClaw could not disable Keychain interaction for --no-activate. Relaunch without the flag.\n", stderr)
            Darwin.exit(2)
        }
        if CommandLine.arguments.dropFirst().first == "--replace-stopped-gateway" {
            Darwin.exit(StaleGatewayServiceReplacement.runPackageHandoff())
        }
        if AppDistribution.current.identityPrefix == "ai.pepio" {
            DesktopDailyLogs.startMaintenance(in: AppDistribution.current.logDirectoryURL())
        }
        AppActivation.shared.configureLaunch()
        AskPepioLaunchTiming.mark("app.activation")
        switch DesktopAccount.launchDestination() {
        case .workspace:
            AskPepioLaunchTiming.mark("account.workspace")
            if DesktopAccount.enabled { AskPepioLoginWindow.shared.observeRequests() }
            OpenClawApp.main()
        case .signIn:
            AskPepioLaunchTiming.mark("account.loginRequired")
            // This interactive login scene runs before DockIconManager starts.
            NSApplication.shared.setActivationPolicy(.regular)
            AskPepioSignInApp.main()
        case let .failure(title, message):
            let alert = NSAlert()
            alert.messageText = title
            alert.informativeText = message
            alert.runModal()
        case .exit:
            return
        }
    }
}

enum OpenClawProcessEntrypoint {
    static func run(arguments: [String], bundle: Bundle = .main, launchApplication: () -> Void) -> Int32? {
        // PKG can overlap the first executable load with runtime staging. Never
        // activate AppKit, read credentials or touch the service on this path.
        if arguments.dropFirst().elementsEqual(["--package-launch-probe", "--no-activate"]) {
            return 0
        }
        if let status = CloudWorkerHost.runIfRequested(arguments: arguments, bundle: bundle) {
            return status
        }
        if let status = ElevationExclusiveRename.runIfRequested(arguments: arguments) {
            return status
        }
        if let status = ElevationFilesystemSync.runIfRequested(arguments: arguments) {
            return status
        }
        launchApplication()
        return nil
    }
}

struct OpenClawApp: App {
    // periphery:ignore - SwiftUI installs the application delegate through this property wrapper.
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @Environment(\.openSettings) private var openSettings
    @State private var state: AppState
    private static let logger = Logger(subsystem: "ai.openclaw", category: "app")

    init() {
        let launchPlan = AppLaunchRuntimePlan.current
        if let error = AppProfile.current.validationError {
            if launchPlan.isElevationHost {
                fputs("OpenClaw elevation host profile is invalid: \(error.localizedDescription)\n", stderr)
                Darwin.exit(2)
            }
            let alert = NSAlert()
            alert.alertStyle = .critical
            alert.messageText = AppDistribution.current.branded("OpenClaw profile is invalid")
            alert.informativeText = AppDistribution.current.branded(error.localizedDescription)
            if launchPlan.allowsActivation {
                AppActivation.shared.presentAlert(alert)
            } else {
                Self.logger.error("OpenClaw profile is invalid: \(error.localizedDescription, privacy: .public)")
            }
            Darwin.exit(2)
        }
        if AppProfile.current.isActive,
           !DeviceIdentityStore.configureStateDirectory(OpenClawPaths.stateDirURL)
        {
            fatalError("Device identity state root was already used before app profile configuration")
        }
        guard GatewayTLSStore.configureKeychainService(
            base: AppProfile.current.distribution.serviceName(base: "ai.openclaw.tls-pinning"),
            suffix: AppProfile.current.keychainServiceSuffix)
        else {
            fatalError("Gateway TLS Keychain namespace was already used by another app profile")
        }
        OpenClawLogging.bootstrapIfNeeded()

        Self.applyAttachOnlyOverrideIfNeeded(plan: launchPlan)
        _state = State(initialValue: AppStateStore.shared)
    }

    var body: some Scene {
        // Register before any window is opened, including connection recovery from the dashboard.
        let openSettings = self.openSettings
        ConnectionWindowOpener.shared.register {
            if AppLaunchRuntimePlan.current.allowsActivation {
                openSettings()
            } else {
                ConnectionWindowOpener.shared.openInBackground(state: self.state)
            }
        }
        // The native Connection window is a standard macOS Settings window: toolbar tabs, fixed width,
        // content-sized height per tab. Cmd-, still opens Dashboard settings via the replaced command.
        return Settings {
            ConnectionWindow(state: self.state)
                .environment(TailscaleService.shared)
        }
        .commands {
            CommandGroup(replacing: .newItem) {
                Button("New Gateway Window…") {
                    AppNavigationActions.newGatewayWindow()
                }

                if !self.state.nativeExperienceEnabled {
                    Button("New Thread") {
                        DashboardManager.shared.dispatchNativeCommand(.newSession)
                    }
                    .keyboardShortcut("n", modifiers: .command)
                }
            }
            CommandGroup(replacing: .appSettings) {
                Button("Settings…") {
                    AppNavigationActions.openSettings()
                }
                .keyboardShortcut(",", modifiers: .command)

                if DesktopAccount.enabled {
                    Button("AskPepio 账号…") { AppNavigationActions.openConnection() }
                }
                Button("Connection…") {
                    AppNavigationActions.openConnection()
                }
            }
            CommandGroup(replacing: .appInfo) {
                Button(AppDistribution.current.branded(String(localized: "About OpenClaw"))) {
                    AppNavigationActions.openAbout()
                }
            }
            SidebarCommands()
            CommandMenu(AskPepioAccountText.menuTitle("Navigate")) {
                Button(String(localized: "Reload")) {
                    DashboardManager.shared.reloadDashboard()
                }
                .keyboardShortcut("r", modifiers: .command)

                Button("Systems") {
                    AppNavigationActions.openSelectedWebRoute(DashboardRouteMap.systemsPagePath)
                }

                Divider()

                if self.state.nativeExperienceEnabled {
                    Button("Command Palette…") {
                        WebChatManager.shared.showCommandPalette()
                    }
                    .keyboardShortcut("k", modifiers: .command)
                    .disabled(!WebChatManager.shared.canShowCommandPalette)
                } else {
                    Button("Back") {
                        DashboardManager.shared.navigateBack()
                    }
                    .keyboardShortcut("[", modifiers: .command)

                    Button(AskPepioAccountText.menuTitle("Forward")) {
                        DashboardManager.shared.navigateForward()
                    }
                    .keyboardShortcut("]", modifiers: .command)

                    Divider()

                    Button("Command Palette…") {
                        DashboardManager.shared.dispatchNativeCommand(.commandPalette)
                    }
                    .keyboardShortcut("k", modifiers: .command)
                }
            }
            DashboardGatewayCommands()
        }
    }

    private static func applyAttachOnlyOverrideIfNeeded(plan: AppLaunchRuntimePlan) {
        guard plan.attachOnly else { return }
        if let error = GatewayLaunchAgentManager.applyAttachOnlyRuntimeOverride() {
            self.logger.error("attach-only flag failed: \(error, privacy: .public)")
            return
        }
        self.logger.info("attach-only flag enabled")
    }
}

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    // Temporary instrumentation, see AutoOnboardBootstrap.logger's comment.
    private static let logger = Logger(subsystem: "ai.openclaw", category: "app-launch")
    private var statusMenuController: StatusMenuController?
    private lazy var dockMenu = AppDockMenu(
        openDashboard: { [weak self] in self?.openDashboardOrResumeProvisioning() },
        openGateway: { AppNavigationActions.openGateway($0) },
        openSettings: { AppNavigationActions.openSettings() })
    private var terminationCleanupTask: Task<Void, Never>?
    private var terminationDeadlineTask: Task<Void, Never>?
    private var credentialStartupTask: Task<Void, Never>?
    private var credentialsReady = false
    private var pendingOpenURLs: [URL] = []
    private var pendingDashboardOpen = false
    private var terminationCleanupFinished = false
    private var profileInstanceLock: AppInstanceLock?
    private let credentialLogger = Logger(subsystem: "ai.openclaw", category: "credentials")
    private static func cleanUpProcesses() async {
        let execHostCleanup = ExecApprovalsPromptServer.shared.stop()
        let macControlCleanup = MacControlServer.shared.stop()
        // Start tunnel retirement before helper drains can consume the quit deadline.
        async let tunnelCleanup: Void = RemoteTunnelManager.shared.shutdown()
        async let gatewayCleanup: Void = GatewayConnection.shared.shutdown()
        async let profileCleanup = MacGatewayConnectionFleet.shared.shutdown()
        // CUA must drain its worker before the node closes the daemon socket.
        if AppLaunchRuntimePlan.current.allowsCuaComputerControl {
            await CuaDriverHostCoordinator.shared.shutdown()
        }
        await TalkMLXSpeechSynthesizer.shared.shutdown()
        await MacNodeModeCoordinator.shared.stopAndWait()
        _ = await (tunnelCleanup, gatewayCleanup, profileCleanup)
        await execHostCleanup?.value
        await macControlCleanup?.value
        DeviceCredentialAccess.close()
    }

    var openDashboardAction: @MainActor () -> Void = { AppNavigationActions.openDashboard() }
    let updaterController: UpdaterProviding

    override init() {
        let environment = ProcessInfo.processInfo.environment
        let hasReplacementMetadata = ApplicationRelocator.hasReplacementHandoffMetadata(
            environment: environment)
        let isReplacementHandoff = hasReplacementMetadata &&
            ApplicationRelocator.acceptReplacementHandoff(environment: environment)
        if hasReplacementMetadata, !isReplacementHandoff {
            fputs("OpenClaw replacement handoff authentication failed.\n", stderr)
            Darwin.exit(2)
        }
        let ownership = AppInstanceLock.acquire(
            url: AppProfile.current.instanceLockURL(),
            waitMilliseconds: isReplacementHandoff ? 5000 : 0)
        if let exitCode = Self.processExitCode(for: ownership) {
            fputs("OpenClaw profile is already running.\n", stderr)
            Darwin.exit(exitCode)
        }
        let (profileInstanceLock, instanceOwnershipFailure): (AppInstanceLock?, String?) = switch ownership {
        case let .acquired(lock):
            (lock, nil)
        case .busy:
            (nil, nil)
        case let .failed(message):
            (nil, message)
        }
        self.profileInstanceLock = profileInstanceLock
        self.updaterController = instanceOwnershipFailure == nil
            ? makeUpdaterController()
            : DisabledUpdaterController()
        super.init()
        if let instanceOwnershipFailure {
            if AppLaunchRuntimePlan.current.isElevationHost {
                fputs(
                    "OpenClaw elevation host could not claim its instance lock: \(instanceOwnershipFailure)\n",
                    stderr)
                Darwin.exit(2)
            }
            let alert = NSAlert()
            alert.alertStyle = .critical
            alert.messageText = AppDistribution.current.branded("OpenClaw could not claim its instance lock")
            alert.informativeText = AppDistribution.current.branded(instanceOwnershipFailure)
            if AppLaunchRuntimePlan.current.allowsActivation {
                AppActivation.shared.presentAlert(alert)
            } else {
                fputs("OpenClaw could not claim its instance lock: \(instanceOwnershipFailure)\n", stderr)
            }
            Darwin.exit(2)
        }
    }

    static func processExitCode(for ownership: AppInstanceLockAcquisition) -> Int32? {
        if case .busy = ownership {
            return 0
        }
        return nil
    }

    func applicationWillFinishLaunching(_: Notification) {
        // Configure presentation before URL/reopen callbacks arrive; defer their
        // credential consumers until startup admission completes.
        DashboardManager.shared.configure(updater: self.updaterController)
    }

    func applicationDockMenu(_: NSApplication) -> NSMenu? {
        guard self.credentialsReady else { return nil }
        return self.dockMenu.menu(
            entries: DashboardManager.shared.gatewayEntries,
            selectedTarget: AppNavigationActions.selectedGatewayTarget)
    }

    func application(_: NSApplication, open urls: [URL]) {
        guard !AppLaunchRuntimePlan.current.isElevationHost else { return }
        guard self.terminationCleanupTask == nil else { return }
        guard self.credentialsReady else {
            self.pendingOpenURLs.append(contentsOf: urls)
            return
        }
        self.handleOpenURLs(urls)
    }

    private func handleOpenURLs(_ urls: [URL]) {
        Task { @MainActor in
            for url in urls {
                guard self.credentialsReady else { return }
                await DeepLinkHandler.shared.handle(url: url)
            }
        }
    }

    func applicationShouldHandleReopen(_: NSApplication, hasVisibleWindows _: Bool) -> Bool {
        // Reopening is explicit user intent even after a background-only launch.
        guard !AppLaunchRuntimePlan.current.isElevationHost else { return false }
        guard self.terminationCleanupTask == nil else { return false }
        guard self.credentialsReady else {
            self.pendingDashboardOpen = true
            return false
        }
        self.openDashboardOrResumeProvisioning()
        return false
    }

    // Both a Dock-icon reopen click and the Dock right-click menu's "Open
    // Dashboard" item ultimately want the same thing here: land the user
    // somewhere useful, not necessarily literally the Dashboard window if
    // this launch hasn't actually gotten there yet. Either can land in the
    // brief window before applicationDidFinishLaunching's own scheduled
    // provisioning Task has actually started running (connectionMode still
    // .unconfigured), or while AutoOnboardBootstrap is actively mid-flight
    // (isProvisioning) -- opening the Dashboard unconditionally in either
    // case raced both of those into flashing up "Dashboard unavailable,
    // could not connect" well before the bootstrap's own "Setting up
    // OpenClaw..." progress panel ever got a chance to show, even though
    // provisioning was already under way or about to be. Route through the
    // same check applicationDidFinishLaunching itself uses instead of
    // opening the Dashboard blind -- scheduleFirstRunOnboardingIfNeeded()
    // is safe to call again here even if the launch-time Task already
    // claimed it (AutoOnboardBootstrap's own hasRunThisLaunch guard makes a
    // second call a no-op), and calling it from this explicit user gesture
    // instead of only waiting on that Task is what gets the progress panel
    // showing sooner rather than later.
    /// Internal (not private): also called from StatusMenuController,
    /// StatusMenuRenderer, and DeepLinks, whose menu-bar-icon click, dropdown
    /// "Dashboard" item, and openclaw://dashboard link can each fire in the same
    /// early post-launch window as the Dock-reopen case above, and want the same
    /// fallback instead of a raced-open Dashboard.
    func openDashboardOrResumeProvisioning() {
        traceLog("openDashboardOrResumeProvisioning: called, isProvisioningOrUnconfigured=\(self.isProvisioningOrUnconfigured), isProvisioning=\(AutoOnboardBootstrap.shared.isProvisioning), isApplyingConnection=\(ConnectionModeCoordinator.shared.isApplying)")
        guard self.isProvisioningOrUnconfigured else {
            guard !ConnectionModeCoordinator.shared.isApplying else {
                // A reopen landing while ConnectionModeCoordinator.apply() is still
                // starting/reattaching the Gateway must not open the Dashboard yet --
                // its WebView would hit a not-yet-ready endpoint ahead of apply()'s own
                // health-probe/ControlChannel.configure() finishing, showing "Dashboard
                // unavailable" for a Gateway that is genuinely still coming up rather
                // than actually failed. Wait for the in-flight apply() to settle first.
                traceLog("openDashboardOrResumeProvisioning: waiting for ConnectionModeCoordinator before opening dashboard")
                Task { @MainActor in
                    await ConnectionModeCoordinator.shared.waitUntilIdle()
                    guard !self.isProvisioningOrUnconfigured else { return }
                    self.openDashboardAction()
                }
                return
            }
            self.openDashboardAction()
            return
        }
        // A reopen landing while AutoOnboardBootstrap's own runIfEligible()
        // is still actively running must not call
        // scheduleFirstRunOnboardingIfNeeded() again -- its single-flight
        // guard would make that second call fall through to the manual
        // wizard instead of a no-op, popping "Welcome to OpenClaw" up on
        // top of the still-in-flight "Setting up OpenClaw..." panel. Just
        // bring that existing panel back into focus instead.
        guard !AutoOnboardBootstrap.shared.isProvisioning else {
            traceLog("openDashboardOrResumeProvisioning: bringing existing panel back via reactivatePanel()")
            AutoOnboardBootstrap.shared.reactivatePanel()
            return
        }
        Task { @MainActor in
            await self.scheduleFirstRunOnboardingIfNeeded()
        }
    }

    private var isProvisioningOrUnconfigured: Bool {
        AutoOnboardBootstrap.shared.isProvisioning || AppStateStore.shared.connectionMode == .unconfigured
    }

    func applicationShouldTerminateAfterLastWindowClosed(_: NSApplication) -> Bool {
        false
    }

    @MainActor
    func applicationDidBecomeActive(_: Notification) {
        guard DesktopAccount.enabled else { return }
        Task { @MainActor in
            do {
                guard try DesktopAccount.session()?.needsRefresh == true else { return }
                _ = try await DesktopAccount.authorizedSession(client: AskPepioAccounts())
            } catch {
                Self.logger.warning("AskPepio account renewal unavailable; will retry on next account request.")
            }
        }
    }

    func applicationDidFinishLaunching(_: Notification) {
        #if DEBUG
        if CommandLine.arguments.contains("--swarm-chat-fixture") {
            DockIconManager.shared.updateDockVisibility()
            WebChatManager.shared.showSwarmFixture()
            return
        }
        #endif
        // Temporary instrumentation, see AutoOnboardBootstrap.logger's comment --
        // pins down whether a slow-to-appear "Setting up OpenClaw..." panel is
        // waiting on this function's own synchronous work to finish, or on
        // something after runIfEligible() actually starts. Safe to remove once
        // that's confirmed.
        Self.logger.notice("applicationDidFinishLaunching: entered")
        traceLog("applicationDidFinishLaunching: entered")
        AskPepioLaunchTiming.mark("app.delegate")
        let launchPlan = AppLaunchRuntimePlan.current
        let startUpdater: Bool
        if !AppProfile.current.isActive, !launchPlan.isElevationHost {
            switch ApplicationRelocator.handleLaunch() {
            case .terminating:
                return
            case let .continueLaunch(shouldStartUpdater):
                startUpdater = shouldStartUpdater && launchPlan.allowsUpdater
            }
        } else {
            startUpdater = false
        }
        TerminationSignalWatcher.shared.start()
        self.credentialStartupTask = Task { @MainActor [weak self] in
            guard let self else { return }
            defer { self.credentialStartupTask = nil }
            do {
                let migrationStart = ContinuousClock.now
                guard await AutoOnboardBootstrap.migrateLegacyNexusProfileIfNeeded() else {
                    self.credentialLogger.error(
                        "Ask Pepio profile migration did not complete; preserving the prior profile for retry")
                    self.showNexusProfileMigrationFailure()
                    return
                }
                AskPepioLaunchTiming.span("native.migration", from: migrationStart)
                let root = DeviceIdentityStore.stateDirectoryURL
                let executionRoot = OpenClawPaths.stateDirURL
                if BundledRuntime.isBundledApp {
                    let prepare = {
                        let start = ContinuousClock.now
                        defer { AskPepioLaunchTiming.span("native.credentials", from: start, "path=cli") }
                        try await ClientCredentialStartup.prepare(
                            executionRoot: executionRoot,
                            configURL: OpenClawPaths.configURL)
                    }
                    try DesktopAccount.prepareLocalGateway(launchPlan: launchPlan)
                    let detectStart = ContinuousClock.now
                    let replacement = await StaleGatewayServiceReplacement.detect()
                    AskPepioLaunchTiming.span("native.serviceCheck", from: detectStart, "stale=\(replacement != nil)")
                    if let replacement {
                        self.credentialLogger
                            .info("Replacing the previous build's Gateway service before credential preparation")
                        let replaceStart = ContinuousClock.now
                        let error = try await replacement.run(prepareCredentials: prepare)
                        AskPepioLaunchTiming.span("gateway.replace", from: replaceStart, "ok=\(error == nil)")
                        if let error {
                            self.credentialLogger
                                .error("Stale Gateway service replacement failed: \(error, privacy: .public)")
                        }
                    } else {
                        let check = ContinuousClock.now
                        if AskPepioStartupChecks.canReuseCredentials(root: executionRoot) {
                            AskPepioLaunchTiming.span("native.credentials", from: check, "path=receipt")
                        } else {
                            try await prepare()
                        }
                    }
                }
                try Task.checkCancellation()
                // Independent native identities retain their native import owner.
                // The shared execution root is prepared by its matching CLI first.
                let controlStart = ContinuousClock.now
                try DeviceCredentialAccess.prepareAppRoots(identityRoot: root, executionRoot: executionRoot)
                guard await MacControlServer.shared.startAndWait() else {
                    throw GatewayHostingError(message: "The local credential control server could not start.")
                }
                try Task.checkCancellation()
                AskPepioLaunchTiming.span("native.controlServer", from: controlStart)
                if startUpdater {
                    if OpenClawConfigFile.gatewayUpdateChannel() == nil {
                        self.updaterController.startAfterResolvingGatewayUpdateChannel()
                    } else {
                        self.updaterController.start()
                    }
                }
                self.finishLaunchingWithCredentials(launchPlan: launchPlan)
                self.credentialsReady = true
                if self.pendingDashboardOpen {
                    self.pendingDashboardOpen = false
                    self.openDashboardAction()
                }
                let pendingURLs = self.pendingOpenURLs
                self.pendingOpenURLs.removeAll()
                self.handleOpenURLs(pendingURLs)
            } catch {
                self.pendingOpenURLs.removeAll()
                self.pendingDashboardOpen = false
                DeviceCredentialAccess.close()
                guard !Task.isCancelled else { return }
                self.credentialLogger
                    .error("Credential startup failed: \(error.localizedDescription, privacy: .public)")
                self.showCredentialStartupFailure()
            }
        }
        traceLog("applicationDidFinishLaunching: relocator/updater done")
        AskPepioLaunchTiming.mark("app.updater")
    }

    private func showCredentialStartupFailure() {
        let message = AppDistribution.current.branded(
            "Quit OpenClaw, run openclaw doctor --fix with the matching CLI, then reopen OpenClaw. " +
                "If you restored a backup, restore its matching client credentials too.")
        self.credentialLogger
            .error("Client credentials unavailable. Run openclaw doctor --fix before reopening the app.")
        if AppLaunchRuntimePlan.current.allowsActivation {
            let alert = NSAlert()
            alert.alertStyle = .critical
            alert.messageText = AppDistribution.current.branded("OpenClaw client credentials need recovery")
            alert.informativeText = message
            AppActivation.shared.presentAlert(alert)
        } else {
            fputs("OpenClaw client credentials need recovery. \(message)\n", stderr)
        }
        NSApplication.shared.terminate(nil)
    }

    private func showNexusProfileMigrationFailure() {
        let message = String(
            localized: "OpenClaw could not safely move the previous Nexus data. The previous installation was preserved. Quit any running OpenClaw-derived apps, then run this installer again.")
            .replacingOccurrences(of: "Nexus", with: "Ask Pepio")
        if AppLaunchRuntimePlan.current.allowsActivation {
            let alert = NSAlert()
            alert.alertStyle = .critical
            alert.messageText = String(localized: "Nexus data migration needs to be retried")
                .replacingOccurrences(of: "Nexus", with: "Ask Pepio")
            alert.informativeText = message
            AppActivation.shared.presentAlert(alert)
        } else {
            fputs("\(message)\n", stderr)
        }
        NSApplication.shared.terminate(nil)
    }

    private func finishLaunchingWithCredentials(launchPlan: AppLaunchRuntimePlan) {
        // Remote startup can spawn an SSH child. Admit tunnel work only after the
        // singleton check so a short-lived handoff process cannot orphan that child.
        GatewayEndpointStore.admitPrimaryAppLaunch()
        let nativeStart = ContinuousClock.now
        GatewayConnectivityCoordinator.shared.start()
        let state = AppStateStore.shared
        MacNodeModeCoordinator.prepareNodeIdentityProfile(
            isExistingInstallation: state.onboardingSeen || state.connectionMode != .unconfigured)
        DockIconManager.shared.updateDockVisibility()
        if launchPlan.allowsInteractiveServices {
            let controller = StatusMenuController(state: state, updater: updaterController)
            controller.start()
            self.statusMenuController = controller
        }
        AskPepioLaunchTiming.span("native.menu", from: nativeStart)
        traceLog("applicationDidFinishLaunching: status menu started")
        AskPepioLaunchTiming.mark("app.menu")
        let shouldWaitForConnection = state.connectionMode != .unconfigured
        // Keep initial setup and noninteractive hosts independent of dashboard presentation.
        let deferExtras = DesktopAccount.enabled && launchPlan.allowsAutomaticPresentation &&
            state.connectionMode == .local && state.onboardingSeen && !state.isPaused
        let startExtras = { @MainActor in
            let start = ContinuousClock.now
            ChromeExtensionSetup.shared.start(plan: launchPlan)
            if launchPlan.allowsInteractiveServices {
                BundledRuntime.refreshOwnedMacCLILink(
                    allowsPersistentIntegration: ApplicationRelocator.currentBundleAllowsPersistentIntegration())
                CookieSyncManager.shared.start(state: state)
                VoiceWakeGlobalSettingsSync.shared.start()
                QuickChatController.shared.start()
            }
            PresenceReporter.shared.start()
            Task { await HealthStore.shared.refresh(onDemand: true) }
            AskPepioLaunchTiming.span("background.nativeServices", from: start, "deferred=\(deferExtras)")
        }
        Task { @MainActor in
            traceLog("applicationDidFinishLaunching: connection Task started running, shouldWaitForConnection=\(shouldWaitForConnection), connectionMode=\(state.connectionMode)")
            // Validate PATH selection before local startup. Existing installs may not
            // have the validation cache yet, and a stale external CLI must not win.
            if state.connectionMode == .local ||
                (state.connectionMode == .remote && state.hostsLocalGatewayWithRemotePrimary)
            {
                traceLog("applicationDidFinishLaunching: awaiting CLIInstaller.status()")
                _ = await CLIInstaller.status()
                AskPepioLaunchTiming.mark("cli.status")
                traceLog("applicationDidFinishLaunching: CLIInstaller.status() returned")
            }
            // Decide onboarding/reprovisioning *before* asking ConnectionModeCoordinator
            // to stand up (or reattach to) a Gateway for this mode. connectionMode can read
            // .local here (a prior run's persisted state, or a reinstall over preferences
            // that still say so) while nothing is actually installed yet; apply() cannot
            // tell "not installed yet" from "briefly not running" and would retry a Gateway
            // nothing has tried to start for the whole first-run grace window, blocking the
            // "Setting up OpenClaw..." panel. AutoOnboardBootstrap has its own faster path
            // to install/start a Gateway, and scheduleFirstRunOnboardingIfNeeded() returns
            // immediately when the launch is already genuinely ready.
            var deferredFallback = false
            if launchPlan.allowsAutomaticPresentation {
                // Applying .unconfigured stops the Gateway. Never race it against setup.
                deferredFallback = await self.scheduleFirstRunOnboardingIfNeeded(
                    openAfterProvisioning: !shouldWaitForConnection)
                AskPepioLaunchTiming.mark("onboarding.check")
            }
            let connectionStart = ContinuousClock.now
            traceLog("applicationDidFinishLaunching: awaiting ConnectionModeCoordinator.apply()")
            let manager = GatewayProcessManager.shared
            var openedDuringStartup = false
            var preparation: Task<Void, Never>?
            if DesktopAccount.enabled, launchPlan.allowsAutomaticPresentation, shouldWaitForConnection,
               state.connectionMode == .local, !state.isPaused, state.onboardingSeen,
               !AutoOnboardBootstrap.shared.isProvisioning {
                AskPepioStartupChecks.preparingDashboard()
                // Overlap a verified local document load with native attachment.
                preparation = Task { @MainActor in
                    guard !Task.isCancelled, state.connectionMode == .local, !state.isPaused,
                          !DesktopAccount.requiresSignIn(in: DesktopAccount.loginDirectory(.current)),
                          self.terminationCleanupTask == nil, !self.terminationCleanupFinished else { return }
                    _ = DashboardManager.shared.preloadIfConfigured(
                        prepareOnly: AskPepioStartupChecks.prepareShellOnly())
                }
                manager.onAuthenticatedStartup = {
                    guard !openedDuringStartup else { return }
                    preparation?.cancel()
                    guard state.connectionMode == .local, !state.isPaused,
                          !DesktopAccount.requiresSignIn(in: DesktopAccount.loginDirectory(.current)),
                          self.terminationCleanupTask == nil, !self.terminationCleanupFinished else { return }
                    openedDuringStartup = true
                    AskPepioLaunchTiming.mark("dashboard.request", "mode=authenticatedStartup")
                    AppNavigationActions.openDashboard(userGesture: false)
                }
            }
            await ConnectionModeCoordinator.shared.apply(
                mode: state.connectionMode,
                paused: state.isPaused)
            preparation?.cancel()
            manager.onAuthenticatedStartup = nil
            traceLog("applicationDidFinishLaunching: ConnectionModeCoordinator.apply() returned")
            AskPepioLaunchTiming.span("connection.apply", from: connectionStart)
            defer {
                DesktopAccount.startDeferredNexusCheck()
                if deferExtras {
                    Task(priority: .utility) { @MainActor in
                        // Keep extension setup, CLI links and the extra health RPC off WebKit's
                        // first connection. The presentation deadline also covers failed loads.
                        await AskPepioStartupChecks.waitForPresentation()
                        guard !Task.isCancelled, self.terminationCleanupTask == nil,
                              !self.terminationCleanupFinished else { return }
                        startExtras()
                    }
                }
            }
            guard launchPlan.allowsAutomaticPresentation else { return }
            // Bring the dashboard to the front on a normal, already-configured launch
            // (was: DashboardManager.shared.preloadIfConfigured(), which loads in the
            // background and never orders the window front, so an ordinary double-click
            // launch opened silently into the menu bar). Open it here, right after
            // apply() has actually finished, rather than on a flat delay that raced
            // apply()'s own gateway-start/health-probe sequence and showed "Dashboard
            // unavailable" for a Gateway that was still starting. Only for
            // shouldWaitForConnection (already configured): a fresh/unconfigured launch
            // is owned by the bootstrap above, which opens chat itself.
            if shouldWaitForConnection, state.connectionMode != .unconfigured, !openedDuringStartup,
               !AutoOnboardBootstrap.shared.isProvisioning,
               AppStateStore.shared.onboardingSeen
            {
                traceLog("applicationDidFinishLaunching: connection Task opening dashboard after ConnectionModeCoordinator.apply() completed")
                if DesktopAccount.enabled, state.connectionMode == .local, !state.isPaused,
                   let refusal = manager.serviceResumeFailure
                {
                    AskPepioLaunchTiming.mark("dashboard.failure", "cause=service-resume")
                    DashboardManager.shared.showFailure(refusal)
                } else {
                    AskPepioLaunchTiming.mark("dashboard.request")
                    AppNavigationActions.openDashboard(userGesture: false)
                }
            }
            if deferredFallback { AutoOnboardBootstrap.launchLlamaFallbackSetupInBackground() }
            // Attachment must settle before deciding whether this app needs to install a CLI.
            let postUpdateStarted = PostUpdateController.shared.startIfNeeded()
            // Only when this launch was already configured (shouldWaitForConnection):
            // a genuinely fresh/unconfigured launch is already owned end-to-end by the
            // bootstrap above (scheduleFirstRunOnboardingIfNeeded() ->
            // AutoOnboardBootstrap). Running this separate, older CLI-install-prompting
            // path here too raced a second, independent install-cli.sh against
            // AutoOnboardBootstrap's own on a fresh install (a stale onboardingSeen
            // value could let the prompter's guards pass before AutoOnboardBootstrap
            // reached its own onboardingSeen = true).
            if shouldWaitForConnection, !postUpdateStarted {
                CLIInstallPrompter.shared.checkAndPromptIfNeeded()
            }
        }
        // Keep optional services off the initial connection path.
        Task { @MainActor in
            traceLog("applicationDidFinishLaunching: deferred background-services Task started running")
            if !deferExtras { startExtras() }
            MacNodeModeCoordinator.shared.start()
            guard launchPlan.allowsInteractiveServices else { return }
            GatewayBrowserSignInCoordinator.shared.start()
            GatewaysMainMenu.shared.install()
            BackgroundSessionNotifications.shared.start()
            NodePairingApprovalPrompter.shared.start()
            DevicePairingApprovalPrompter.shared.start()
            ExecApprovalsPromptServer.shared.start()
            ExecApprovalsGatewayPrompter.shared.start()
        }
        Task { await PortGuardian.shared.reapOrphanedTunnels() }
        AppStateStore.shared.applyComputerControlHostState()

        #if DEBUG
        // Screenshot/demo helper: show the pairing panel with sample requests.
        if launchPlan.allowsAutomaticPresentation,
           ProcessInfo.processInfo.environment["OPENCLAW_DEBUG_PAIRING_DEMO"] == "1"
        {
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.0) {
                DebugActions.showPairingPanelDemo()
            }
        }
        #endif
        // Developer/testing helper: auto-open chat when launched with --chat (or legacy --webchat).
        if launchPlan.shouldAutoOpenChat(arguments: CommandLine.arguments) {
            AppNavigationActions.openChat()
        }
        if launchPlan.shouldAutoOpenDashboard(arguments: CommandLine.arguments) {
            AppNavigationActions.openDashboard(userGesture: false)
        }
        traceLog("applicationDidFinishLaunching: returning")
    }

    func applicationWillTerminate(_: Notification) {
        ChromeExtensionSetup.shared.stop()
        BackgroundSessionNotifications.shared.stop()
        self.statusMenuController?.stop()
        QuickChatController.shared.stop()
        PresenceReporter.shared.stop()
        NodePairingApprovalPrompter.shared.stop()
        DevicePairingApprovalPrompter.shared.stop()
        ExecApprovalsPromptServer.shared.stop()
        MacControlServer.shared.stop()
        ExecApprovalsGatewayPrompter.shared.stop()
        MacNodeModeCoordinator.shared.stop()
        CookieSyncManager.shared.stop()
        TerminationSignalWatcher.shared.stop()
        VoiceWakeGlobalSettingsSync.shared.stop()
        DashboardManager.shared.close()
        WebChatManager.shared.close()
    }

    static func requestTermination() {
        // terminateLater spins a nested AppKit loop. Calling terminate on the main
        // dispatch queue prevents that loop from running MainActor cleanup or its deadline.
        NSApp.perform(#selector(NSApplication.terminate(_:)), with: nil, afterDelay: 0, inModes: [.common])
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if self.terminationCleanupFinished {
            return .terminateNow
        }
        guard self.terminationCleanupTask == nil else {
            return .terminateLater
        }
        self.credentialsReady = false
        self.pendingOpenURLs.removeAll()
        self.pendingDashboardOpen = false
        // AppKit will not tear down onboarding while its sheet remains attached.
        // Retire it before terminateLater starts the asynchronous cleanup loop.
        OnboardingController.shared.close()
        let cleanupDeadline = AppTerminationTiming.cleanupDeadlineSeconds(
            hasAppHostedGateway: GatewayProcessManager.shared.hasAppHostedGateway,
            operationTimeout: GatewayProcessManager.shared.gatewayOperationShutdownTimeout)
        let credentialStartup = self.credentialStartupTask
        credentialStartup?.cancel()
        self.terminationCleanupTask = Task { @MainActor [weak self] in
            // Settle the migration child before releasing credentials; a late
            // startup completion must not reacquire custody during shutdown.
            await credentialStartup?.value
            async let hostedGatewayCleanup: Void = GatewayProcessManager.shared.shutdownAppHostedGateway()
            async let composerDraftSave: Void = WebChatManager.shared.persistComposerDrafts()
            async let processCleanupResult: Void = Self.cleanUpProcesses()
            async let bridgeCleanupResult: Void = PeekabooBridgeHostCoordinator.shared.shutdown()
            _ = await (hostedGatewayCleanup, processCleanupResult, bridgeCleanupResult, composerDraftSave)
            self?.finishTerminationCleanup(for: sender)
        }
        self.terminationDeadlineTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(cleanupDeadline))
            guard !Task.isCancelled else { return }
            self?.finishTerminationCleanup(for: sender)
        }
        return .terminateLater
    }

    private func finishTerminationCleanup(for sender: NSApplication) {
        guard !self.terminationCleanupFinished else { return }
        // Cleanup may ignore cancellation while transport or input teardown is stuck.
        // The deadline replies without awaiting that loser; this gate keeps the reply single.
        self.terminationCleanupFinished = true
        self.terminationCleanupTask?.cancel()
        self.terminationDeadlineTask?.cancel()
        self.terminationCleanupTask = nil
        self.terminationDeadlineTask = nil
        sender.reply(toApplicationShouldTerminate: true)
    }

    /// Returns true when the connection task owns the remaining background setup.
    @discardableResult
    private func scheduleFirstRunOnboardingIfNeeded(openAfterProvisioning: Bool = true) async -> Bool {
        let connectionMode = AppStateStore.shared.connectionMode
        let onboardingSeen = AppStateStore.shared.onboardingSeen
        let (gateStatus, gateDiagnostics) = await CLIInstaller.launchGateDiagnostics()
        traceLog("scheduleFirstRunOnboardingIfNeeded: connectionMode=\(connectionMode) onboardingSeen=\(onboardingSeen) \(gateDiagnostics)")
        // connectionMode/onboardingSeen live in UserDefaults keyed by bundle
        // id, which survives deleting OpenClaw.app and reinstalling a fresh
        // copy in its place (macOS does not clear a bundle id's preferences
        // just because the .app was trashed) -- so these flags alone can
        // say "already configured" on a machine that's actually back to a
        // blank slate. Only trust them once the managed CLI install is
        // confirmed still there; otherwise fall through exactly as if this
        // were a genuinely fresh launch.
        if connectionMode != .unconfigured, onboardingSeen,
           case let .ready(_, installedVersion) = gateStatus,
           !CLIInstaller.bundledCLIPackageNeedsInstall(installedVersion: installedVersion)
        {
            OnboardingController.markComplete()
            // Account startup already prepared Nexus. Keep the optional mail and
            // local model CLI processes out of the local Gateway plugin load.
            if !openAfterProvisioning, connectionMode == .local, DesktopAccount.enabled {
                return true
            }
            AutoOnboardBootstrap.launchLlamaFallbackSetupInBackground()
            return false
        }
        // Onboarding hasn't completed, or the flags saying it did no longer
        // match reality (see above): try the silent bootstrap first -- same
        // CLI/Gateway/model steps a pkg install's postinstall script does,
        // just run from inside the app so a plain dmg install (or a
        // reinstall over stale preferences) gets them too, with no manual
        // clicks. AutoOnboardBootstrap does its own reality check and
        // idempotent re-run internally. Failed setup keeps the previous connection mode.
        if await AutoOnboardBootstrap.shared.runIfEligible(openAfterProvisioning: openAfterProvisioning) {
            return false
        }
        self.scheduleFirstRunOnboardingPresentation()
        return false
    }

    private func scheduleFirstRunOnboardingPresentation() {
        OnboardingFirstRun.presentIfNeeded(
            connectionMode: AppStateStore.shared.connectionMode,
            onboardingSeen: AppStateStore.shared.onboardingSeen,
            onboardingVersion: AppDefaults.standard.integer(forKey: onboardingVersionKey),
            joinedClaw: MacOpenClawIDJoinCompletion.primaryIsJoinedClaw(
                mode: AppStateStore.shared.connectionMode,
                remoteUrl: AppStateStore.shared.remoteUrl),
            removedClaw: MacOpenClawIDDeviceStore.shared.lastRemoval() != nil,
            markComplete: { OnboardingController.markComplete() },
            show: {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) {
                    guard !AppStateStore.shared.onboardingSeen else { return }
                    OnboardingController.shared.show()
                }
            },
            openDashboard: { AppNavigationActions.openDashboard() },
            showRemoval: { DashboardManager.shared.showFailure(OpenClawIDNodeTransportError.removed) })
    }
}
