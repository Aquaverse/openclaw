import Foundation

extension Notification.Name {
    static let openclawCLIInstalled = Notification.Name("openclaw.cli.installed")
}

enum CLIInstallBuild {
    static var isDebug: Bool {
        #if DEBUG
        true
        #else
        false
        #endif
    }

    static func isStable(appVersion: String?, isDebug: Bool) -> Bool {
        guard let appVersion, !isDebug else { return false }
        guard let separator = appVersion.firstIndex(of: "-") else { return true }
        let suffix = appVersion[appVersion.index(after: separator)...]
        return suffix.split(separator: ".").allSatisfy { Int($0) != nil }
    }
}

enum CLIInstallPolicy {
    struct ManagedUpdateSelection: Equatable, Sendable {
        let installPolicy: String?
        let gatewayUpdateChannel: String?
    }

    static func managedUpdateSelection() -> ManagedUpdateSelection {
        ManagedUpdateSelection(
            installPolicy: self.storedPolicy(),
            gatewayUpdateChannel: OpenClawConfigFile.gatewayUpdateChannel())
    }

    static func permitsManagedUpdate(_ captured: ManagedUpdateSelection) -> Bool {
        let current = self.managedUpdateSelection()
        return current == captured && CLIInstallPrompter.managedRepairGatesOpen(
            launchAgentUsesManagedCLI: true,
            gatewayUpdateChannel: current.gatewayUpdateChannel,
            installPolicy: current.installPolicy,
            launchAgentWriteDisabled: false)
    }

    static func storedPolicy(defaults: UserDefaults = AppDefaults.standard) -> String? {
        defaults.string(forKey: cliInstallPolicyKey)
    }

    static func requiredGatewayVersionString(
        appVersion: String?,
        isDebug: Bool,
        defaults: UserDefaults = AppDefaults.standard) -> String?
    {
        guard !CLIInstallBuild.isStable(appVersion: appVersion, isDebug: isDebug) else {
            return appVersion
        }
        return switch self.storedPolicy(defaults: defaults) {
        case "stable", "beta", "dev": nil
        case "exact", nil: appVersion
        default: appVersion
        }
    }
}

struct ManagedCLIUpdateSummary: Decodable, Equatable {
    enum CoreUpdate: String, Decodable {
        case completed
        case pending
    }

    struct Version: Decodable, Equatable {
        let version: String?
    }

    struct Step: Decodable, Equatable {
        let name: String
        let exitCode: Int?
        let stderrTail: String?
    }

    let status: String
    let coreUpdate: CoreUpdate?
    let reason: String?
    let before: Version?
    let after: Version?
    let steps: [Step]?
}

enum ManagedCLIUpdateOutcome: Equatable {
    case success(fromVersion: String?, toVersion: String)
    case failure(message: String, details: String?)
}

@MainActor
enum CLIInstaller {
    static let managedUpdateTimeout: TimeInterval = 7200

    enum Channel: String, CaseIterable, Equatable {
        case stable
        case beta
        case dev

        var label: String {
            switch self {
            case .stable: "Stable"
            case .beta: "Beta"
            case .dev: "Dev (Git main)"
            }
        }
    }

    enum InstallTarget: Equatable {
        case exact(String)
        case channel(Channel)

        var selector: String {
            switch self {
            case let .exact(version): version
            case .channel(.stable): "latest"
            case .channel(.beta): "beta"
            case .channel(.dev): "main"
            }
        }

        var requiresExactVersion: Bool {
            if case .exact = self { return true }
            return false
        }
    }

    enum LocalGatewayActivation: Equatable {
        case ready
        case deferred
        /// Binds the concrete failure to this activation attempt: GatewayProcessManager's
        /// lastFailureReason is mutable shared state that a later attempt can overwrite before
        /// a caller gets around to rereading it, misattributing a stale or newer reason.
        case failed(reason: String?)
    }

    enum Status: Equatable {
        case ready(location: String, version: String)
        case missing(location: String)
        case unusable(location: String)
        case incompatible(location: String, found: String, required: String)

        var isReady: Bool {
            if case .ready = self { return true }
            return false
        }

        var location: String {
            switch self {
            case let .ready(location, _),
                 let .missing(location),
                 let .unusable(location),
                 let .incompatible(location, _, _):
                location
            }
        }

        var message: String {
            switch self {
            case let .ready(_, version):
                "OpenClaw Gateway \(version) is ready."
            case .missing:
                "OpenClaw Gateway is not installed yet."
            case .unusable:
                "The OpenClaw Gateway could not be verified. Setup will repair it."
            case let .incompatible(_, found, required):
                "Gateway \(found) does not match app \(required). Setup will update it."
            }
        }
    }

    static func installedLocation(
        searchPaths: [String] = CommandResolver.preferredPaths(),
        fileManager: FileManager = .default) -> String?
    {
        self.installedLocations(searchPaths: searchPaths, fileManager: fileManager).first
    }

    static func installedLocations(
        searchPaths: [String],
        fileManager: FileManager) -> [String]
    {
        searchPaths.compactMap { basePath in
            let candidate = URL(fileURLWithPath: basePath).appendingPathComponent("openclaw").path
            var isDirectory: ObjCBool = false
            guard fileManager.fileExists(atPath: candidate, isDirectory: &isDirectory),
                  !isDirectory.boolValue,
                  fileManager.isExecutableFile(atPath: candidate)
            else { return nil }
            return candidate
        }
    }

    static func managedExecutableLocation(
        homeDirectory: URL = FileManager().homeDirectoryForCurrentUser,
        profile: AppProfile = .current) -> String
    {
        URL(fileURLWithPath: self.installPrefix(homeDirectory: homeDirectory, profile: profile))
            .appendingPathComponent("bin/openclaw")
            .path
    }

    static func status() async -> Status {
        if BundledRuntime.isBundledApp { return self.bundledStatus() }
        let preferredPaths = await CommandResolver.preferredPathsAsync()
        let locations = self.installedLocations(
            searchPaths: preferredPaths,
            fileManager: .default)
        guard !locations.isEmpty else {
            return .missing(location: self.managedExecutableLocation())
        }

        var fallbackStatus: Status?
        for location in locations {
            let status = await self.status(
                location: location,
                expectedVersion: GatewayEnvironment.expectedGatewayVersionString(),
                preferredPaths: preferredPaths)
            if status.isReady {
                self.rememberValidated(status, defaults: AppDefaults.standard)
                return status
            }
            fallbackStatus = fallbackStatus ?? status
        }
        return fallbackStatus ?? .missing(location: self.managedExecutableLocation())
    }

    static func managedStatus(
        expectedVersion: String? = GatewayEnvironment.expectedGatewayVersionString(),
        installedCLI: GatewayLaunchAgentManager.InstalledServiceCLI? = nil,
        serviceProfile: AppProfile = .current,
        usesBundledRuntime: Bool = true) async -> Status
    {
        let location = self.managedExecutableLocation()
        if let installedCLI {
            let environment = GatewayLaunchAgentManager.daemonEnvironment(
                installedCLI: installedCLI,
                profile: serviceProfile)
            let response = await ShellExecutor.runDetailed(
                command: installedCLI.prefix + ["--version"], cwd: nil, env: environment, timeout: 15)
            return response.success
                ? self.classifyVersion(location: location, output: response.stdout, expectedVersion: expectedVersion)
                : .unusable(location: location)
        }
        if usesBundledRuntime, BundledRuntime.isBundledApp { return self.bundledStatus() }
        guard FileManager.default.isExecutableFile(atPath: location) else {
            if !FileManager.default.fileExists(atPath: location),
               let authority = try? self.captureCanonicalUpdateAuthority(executable: location),
               authority.file == nil
            {
                return await self.managedStatus(
                    expectedVersion: expectedVersion, installedCLI: authority.cli, usesBundledRuntime: false)
            }
            return .missing(location: location)
        }

        let preferredPaths = await CommandResolver.preferredPathsAsync()
        let status = await self.status(
            location: location,
            expectedVersion: expectedVersion,
            preferredPaths: preferredPaths)
        if status.isReady {
            self.rememberValidated(status, defaults: AppDefaults.standard)
        }
        return status
    }

    static func status(location: String) async -> Status {
        let preferredPaths = await CommandResolver.preferredPathsAsync()
        return await self.status(
            location: location,
            expectedVersion: GatewayEnvironment.expectedGatewayVersionString(),
            preferredPaths: preferredPaths)
    }

    private static func bundledStatus() -> Status {
        let location = self.managedExecutableLocation()
        do {
            guard let runtime = try BundledRuntime.seeded() else {
                // No seeded runtime (<state>/runtime/current). A pkg install never
                // creates one: scripts/mac-pkg-postinstall.sh provisions the CLI
                // package under <prefix> with install-cli.sh and installs the Gateway
                // LaunchAgent against it, and the app then attaches to that Gateway.
                // Reporting that as "missing" made every launch re-run the whole
                // setup pipeline (progress panel + forced Gateway restart). Treat it
                // as ready when the managed CLI is on disk and install-cli.sh's
                // marker says it is this app build's bundled package.
                let appVersion = GatewayEnvironment.appVersionString() ?? "unknown"
                if FileManager.default.isExecutableFile(atPath: location),
                   !self.bundledCLIPackageNeedsInstall(installedVersion: appVersion)
                {
                    return .ready(location: location, version: appVersion)
                }
                return .missing(location: location)
            }
            _ = try BundledRuntime.resolve(root: runtime.root, bundle: .main)
            let version = GatewayEnvironment.appVersionString() ?? "unknown"
            return .ready(location: runtime.packageRoot.appendingPathComponent("openclaw.mjs").path, version: version)
        } catch {
            // A previous recovery can leave runtime/current pointing at an older Bun
            // build. A PKG LaunchAgent uses its own Node installation instead.
            let profile = AppProfile.current
            let state = profile.stateDirectoryURL()
            if DesktopAccount.enabled, !CommandResolver.connectionModeIsRemote(),
               !DesktopAccount.requiresSignIn(in: DesktopAccount.loginDirectory(profile)),
               let package = self.bundledCLIPackage(), let sha = package.sha256,
               PostAppUpdateReceiptStore.pending(currentVersion: package.version)?.coreUpdatePending != true,
               let cli = GatewayLaunchAgentManager.installedServiceCLI(), cli.usesGeneratedEnvironment,
               let env = try? GatewayLaunchAgentManager.retainedServiceEnvironment(stateDirectory: state, profile: profile),
               DesktopAccount.environment(for: profile).allSatisfy({ env[$0.key] == $0.value }),
               self.matchesInstalledPackage(state: state, prefix: cli.prefix, version: package.version, sha: sha)
            {
                AskPepioLaunchTiming.mark("cli.seedFallback", "source=pkgNode")
                return .ready(location: location, version: package.version)
            }
            AskPepioLaunchTiming.mark("cli.seedFallback", "source=repair")
            return .unusable(location: location)
        }
    }

    private static func status(
        location: String,
        expectedVersion: String?,
        preferredPaths: [String]) async -> Status
    {
        let environment = self.probeEnvironment(
            location: location,
            preferredPaths: preferredPaths)
        let response = await ShellExecutor.runDetailed(
            command: [location, "--version"],
            cwd: nil,
            env: environment,
            timeout: 5)
        guard response.success else {
            return .unusable(location: location)
        }
        let versionStatus = self.classifyVersion(
            location: location,
            output: response.stdout,
            expectedVersion: expectedVersion)
        guard versionStatus.isReady else { return versionStatus }
        let paths = environment["PATH"]?.split(separator: ":").map(String.init) ?? []
        guard case .success = await RuntimeLocator.resolve(searchPaths: paths) else {
            return .unusable(location: location)
        }
        return versionStatus
    }

    static func classifyVersion(
        location: String,
        output: String?,
        expectedVersion: String?) -> Status
    {
        let normalized = GatewayEnvironment.normalizeGatewayVersionOutput(output)
        guard let normalized, Semver.parse(normalized) != nil else {
            return .unusable(location: location)
        }
        guard Semver.satisfiesExpectedGatewayVersion(installed: normalized, expected: expectedVersion) else {
            return .incompatible(
                location: location,
                found: normalized,
                required: expectedVersion ?? "unknown")
        }
        return .ready(location: location, version: normalized)
    }

    static func probeEnvironment(
        location: String,
        processEnvironment: [String: String] = ProcessInfo.processInfo.environment,
        preferredPaths: [String] = CommandResolver.preferredPaths(),
        managedExecutable: String? = nil,
        managedRuntimeDirectory: String? = nil) -> [String: String]
    {
        var environment = processEnvironment
        let executableDirectory = URL(fileURLWithPath: location).deletingLastPathComponent().path
        let effectiveManagedExecutable = managedExecutable ?? self.managedExecutableLocation()
        let effectiveManagedRuntimeDirectory = managedRuntimeDirectory ?? URL(fileURLWithPath: self.installPrefix())
            .appendingPathComponent("tools/node/bin")
            .path
        let initialPaths = location == effectiveManagedExecutable
            ? [executableDirectory, effectiveManagedRuntimeDirectory]
            : [executableDirectory]
        var seen = Set<String>()
        let paths = (initialPaths + preferredPaths).filter { seen.insert($0).inserted }
        environment["PATH"] = paths.joined(separator: ":")
        return environment
    }

    static func rememberValidated(_ status: Status, defaults: UserDefaults) {
        guard case let .ready(location, version) = status else { return }
        if defaults.string(forKey: cliValidatedExecutableKey) != location {
            defaults.set(location, forKey: cliValidatedExecutableKey)
        }
        if defaults.string(forKey: cliValidatedVersionKey) != version {
            defaults.set(version, forKey: cliValidatedVersionKey)
        }
    }

    @discardableResult
    static func install(
        target: InstallTarget,
        statusHandler: @escaping @MainActor @Sendable (String) async -> Void) async -> Bool
    {
        if BundledRuntime.isBundledApp {
            await statusHandler("Preparing OpenClaw…")
            do {
                _ = try await self.prepareBundledGateway(statusHandler: statusHandler)
                NotificationCenter.default.post(name: .openclawCLIInstalled, object: nil)
                await statusHandler("OpenClaw is ready.")
                return true
            } catch {
                await statusHandler("Preparation failed: \(error.localizedDescription)")
                return false
            }
        }
        let prefix = Self.installPrefix()
        await statusHandler("Installing OpenClaw CLI (\(target.selector))…")
        guard let installerURL = Bundle.main.url(forResource: "install-cli", withExtension: "sh") else {
            await statusHandler("Install failed: installer resource is missing. Reinstall OpenClaw.")
            return false
        }
        let appVersion = GatewayEnvironment.appVersionString()
        let cmd = self.installScriptCommand(
            target: target,
            prefix: prefix,
            scriptPath: installerURL.path,
            compatibleWith: target.requiresExactVersion ? nil : appVersion)
        let response = await ShellExecutor.runStreamingDetailed(
            command: cmd,
            cwd: nil,
            env: self.bundledNodeTarballEnv(),
            timeout: self.installWatchdogTimeout(for: target))
        { line in
            guard let status = self.installStatus(forEventLine: line) else { return }
            await statusHandler(status)
        }

        if response.success {
            let expectedVersion = target.requiresExactVersion ? GatewayEnvironment.appVersionString() : nil
            let managedStatus = await self.managedStatus(expectedVersion: expectedVersion)
            guard case let .ready(_, verifiedVersion) = managedStatus else {
                await statusHandler("Install failed: \(managedStatus.message)")
                return false
            }
            if case let .channel(channel) = target,
               let appVersion,
               !self.channelInstallIsCompatible(
                   installedVersion: verifiedVersion,
                   appVersion: appVersion)
            {
                await statusHandler(
                    "Install failed: \(channel.label) resolved to Gateway \(verifiedVersion), " +
                        "which is older than this app (\(appVersion)). Choose a newer CLI channel " +
                        "or retry after the channel is updated.")
                return false
            }
            do {
                try self.installBundledMacCLI(prefix: prefix)
            } catch {
                await statusHandler("Install failed: \(error.localizedDescription)")
                return false
            }
            let parsed = self.parseInstallEvents(response.stdout)
            let installedVersion = parsed.last { $0.event == "done" }?.version
            let summary = installedVersion.map { "Installed openclaw \($0)." } ?? "Installed openclaw."
            self.rememberInstallPolicy(target)
            await statusHandler(summary)
            NotificationCenter.default.post(name: .openclawCLIInstalled, object: nil)
            return true
        }

        if let error = self.installErrorMessage(from: response.stdout) {
            await statusHandler("Install failed: \(error)")
            return false
        }

        let detail = response.stderr.trimmingCharacters(in: .whitespacesAndNewlines)
        let fallback = response.errorMessage ?? "install failed"
        await statusHandler("Install failed: \(detail.isEmpty ? fallback : detail)")
        return false
    }

    /// A packaged installer (see scripts/build-mac-installer.sh) can bundle a
    /// pre-downloaded Node tarball for this Mac's CPU architecture into
    /// Contents/Resources/node-runtime/ -- when present, point
    /// scripts/install-cli.sh at it (see its OPENCLAW_NODE_TARBALL support)
    /// so installing Node doesn't need its own network round trip. Also
    /// points install-cli.sh at Contents/Resources/postinstall-bundled-plugins-fixed.mjs
    /// when build-mac-installer.sh bundled one (see its "2b" step and
    /// install-cli.sh's OPENCLAW_POSTINSTALL_SCRIPT_OVERRIDE support): an
    /// interim workaround for a real npm-postinstall bug that a plain
    /// `openclaw@<version>` install can hit on some macOS/APFS setups until
    /// the fix is actually published to npm. scripts/mac-pkg-postinstall.sh
    /// already wires this up for a pkg install's silent provisioning; a dmg
    /// install instead runs entirely through this Swift-driven path, so it
    /// needs its own copy of the same wiring. Each override is added
    /// independently -- one being unavailable (e.g. SKIP_NODE_BUNDLE=1, or
    /// an older app bundle without the fixed-postinstall resource) doesn't
    /// disable the other. Merges onto the current process environment
    /// rather than replacing it -- ShellExecutor treats a non-nil env as
    /// the *entire* child environment, not an overlay, so dropping
    /// PATH/HOME here would break the installer.
    /// This checkout's own CLI build, bundled by scripts/build-mac-installer.sh
    /// step 2d as Contents/Resources/openclaw-cli/openclaw-<version>.tgz.
    struct BundledCLIPackage {
        let path: String
        let version: String
        let sha256: String?
    }

    static func bundledCLIPackage(bundle: Bundle = .main) -> BundledCLIPackage? {
        let directory = bundle.bundleURL.appendingPathComponent("Contents/Resources/openclaw-cli")
        guard let entries = try? FileManager.default.contentsOfDirectory(atPath: directory.path),
              let name = entries.sorted().last(where: { $0.hasPrefix("openclaw-") && $0.hasSuffix(".tgz") })
        else {
            return nil
        }
        let path = directory.appendingPathComponent(name).path
        let version = String(name.dropFirst("openclaw-".count).dropLast(".tgz".count))
        let sha256 = (try? String(contentsOfFile: path + ".sha256", encoding: .utf8))?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return BundledCLIPackage(
            path: path,
            version: version,
            sha256: (sha256?.isEmpty ?? true) ? nil : sha256)
    }

    /// True when an existing managed install should be replaced by this app's
    /// bundled CLI package: e.g. OpenClaw.app was reinstalled/upgraded over a
    /// kept ~/.openclaw. Builds from this checkout all report the same version
    /// string, so the comparison is against the sha256 install-cli.sh records
    /// in <prefix>/.bundled-cli-package.sha256 after installing a bundled
    /// package. Never downgrades: an installed CLI newer than the bundled one
    /// (e.g. from the npm registry) is kept, because an older CLI refuses to
    /// modify config written by a newer one.
    static func bundledCLIPackageNeedsInstall(installedVersion: String) -> Bool {
        guard let package = self.bundledCLIPackage(), let bundledSHA256 = package.sha256 else {
            return false
        }
        if let installed = Semver.parse(installedVersion),
           let bundled = Semver.parse(package.version),
           installed > bundled
        {
            return false
        }
        let markerURL = URL(fileURLWithPath: self.installPrefix())
            .appendingPathComponent(".bundled-cli-package.sha256")
        let installedSHA256 = (try? String(contentsOf: markerURL, encoding: .utf8))?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return installedSHA256 != bundledSHA256
    }

    /// Marks this app build's bundled CLI package as handled. In a bundled-runtime
    /// app, install() runs the app's own preparation instead of install-cli.sh, so
    /// nothing else ever writes <prefix>/.bundled-cli-package.sha256 -- and
    /// bundledCLIPackageNeedsInstall() would then stay true on every launch,
    /// re-running the whole setup pipeline (progress panel included) each time.
    /// Call this once that pipeline has completed. A no-op outside bundled apps
    /// (install-cli.sh records the marker itself there) and for builds without a
    /// bundled CLI package.
    @discardableResult
    static func recordBundledCLIPackageSetupCompleted() -> Bool {
        guard BundledRuntime.isBundledApp, let sha256 = self.bundledCLIPackage()?.sha256 else { return false }
        let prefix = URL(fileURLWithPath: self.installPrefix())
        do {
            try FileManager.default.createDirectory(at: prefix, withIntermediateDirectories: true)
            try (sha256 + "\n").write(
                to: prefix.appendingPathComponent(".bundled-cli-package.sha256"),
                atomically: true,
                encoding: .utf8)
            return true
        } catch {
            traceLog("recordBundledCLIPackageSetupCompleted: write failed: \(error.localizedDescription)")
            return false
        }
    }

    /// One line describing every input of the launch-time "is setup already done?" gate
    /// (managed CLI status, bundled package version/sha, recorded marker sha), for
    /// launch-trace.log only. Lets a report of "the setup panel shows on every launch"
    /// say which clause of the gate keeps failing.
    static func launchGateDiagnostics() async -> String {
        let status = await self.managedStatus()
        let package = self.bundledCLIPackage()
        let markerURL = URL(fileURLWithPath: self.installPrefix())
            .appendingPathComponent(".bundled-cli-package.sha256")
        let marker = (try? String(contentsOf: markerURL, encoding: .utf8))?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        var needsInstall = "n/a (status not ready)"
        if case let .ready(_, version) = status {
            needsInstall = String(self.bundledCLIPackageNeedsInstall(installedVersion: version))
        }
        return "status=\(status) bundledPackageVersion=\(package?.version ?? "nil") " +
            "bundledPackageSHA=\(package?.sha256 ?? "nil") markerSHA=\(marker ?? "nil") " +
            "needsInstall=\(needsInstall) prefix=\(self.installPrefix())"
    }

    private static func bundledNodeTarballEnv() -> [String: String]? {
        var env: [String: String]?

        let arch: String
        #if arch(arm64)
        arch = "arm64"
        #elseif arch(x86_64)
        arch = "x86_64"
        #else
        arch = ""
        #endif
        if !arch.isEmpty {
            let dir = Bundle.main.bundleURL.appendingPathComponent("Contents/Resources/node-runtime")
            if let entries = try? FileManager.default.contentsOfDirectory(atPath: dir.path),
               let tarballName = entries.first(where: {
                   $0.hasPrefix("node-v") && $0.hasSuffix("-darwin-\(arch).tar.gz")
               })
            {
                let tarballPath = dir.appendingPathComponent(tarballName).path
                var updated = env ?? ProcessInfo.processInfo.environment
                updated["OPENCLAW_NODE_TARBALL"] = tarballPath
                if let sha256 = try? String(contentsOfFile: tarballPath + ".sha256", encoding: .utf8) {
                    updated["OPENCLAW_NODE_TARBALL_SHA256"] = sha256.trimmingCharacters(in: .whitespacesAndNewlines)
                }
                env = updated
            }
        }

        // This checkout's own CLI build (scripts/build-mac-installer.sh step
        // 2d): install it instead of resolving the version from the npm
        // registry, so CLI-side changes shipped with this app (e.g. onboard
        // --custom-as-backup for the llama.cpp fallback) are actually present
        // in the installed CLI. See install-cli.sh's OPENCLAW_PACKAGE_TGZ.
        if let package = self.bundledCLIPackage() {
            var updated = env ?? ProcessInfo.processInfo.environment
            updated["OPENCLAW_PACKAGE_TGZ"] = package.path
            if let sha256 = package.sha256 {
                updated["OPENCLAW_PACKAGE_TGZ_SHA256"] = sha256
            }
            env = updated
        }

        let postinstallOverridePath = Bundle.main.bundleURL
            .appendingPathComponent("Contents/Resources/postinstall-bundled-plugins-fixed.mjs").path
        if FileManager.default.fileExists(atPath: postinstallOverridePath) {
            var updated = env ?? ProcessInfo.processInfo.environment
            updated["OPENCLAW_POSTINSTALL_SCRIPT_OVERRIDE"] = postinstallOverridePath
            env = updated
        }

        return env
    }

    private static func installBundledMacCLI(prefix: String) throws {
        let fileManager = FileManager.default
        let source = Bundle.main.bundleURL.appendingPathComponent("Contents/MacOS/openclaw-mac")
        guard fileManager.isExecutableFile(atPath: source.path) else {
            throw CocoaError(.fileNoSuchFile, userInfo: [NSFilePathErrorKey: source.path])
        }
        let destination = URL(fileURLWithPath: prefix).appendingPathComponent("bin/openclaw-mac")
        if let existing = try? fileManager.destinationOfSymbolicLink(atPath: destination.path) {
            if existing == source.path { return }
            try fileManager.removeItem(at: destination)
        }
        // Creation fails on an existing non-link so installation preserves operator-owned files.
        try fileManager.createSymbolicLink(at: destination, withDestinationURL: source)
    }

    static func channelInstallIsCompatible(
        installedVersion: String,
        appVersion: String) -> Bool
    {
        guard let installed = Semver.parse(installedVersion),
              let app = Semver.parse(appVersion)
        else {
            return false
        }
        if installed != app { return installed > app }

        // The CLI's future-config guard permits all same-base stable/correction families.
        // For prerelease app builds, only an older prerelease would block the service write.
        guard let appPrerelease = self.prereleaseTail(appVersion),
              !self.isCorrectionPrerelease(appPrerelease)
        else {
            return true
        }
        guard let installedPrerelease = self.prereleaseTail(installedVersion),
              !self.isCorrectionPrerelease(installedPrerelease)
        else {
            return true
        }
        return installedPrerelease.compare(appPrerelease, options: .numeric) != .orderedAscending
    }

    private static func prereleaseTail(_ version: String) -> String? {
        let withoutBuild = version
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .split(separator: "+", maxSplits: 1, omittingEmptySubsequences: false)[0]
        guard let separator = withoutBuild.firstIndex(of: "-") else { return nil }
        let tail = String(withoutBuild[withoutBuild.index(after: separator)...])
        return tail.isEmpty ? nil : tail
    }

    private static func isCorrectionPrerelease(_ prerelease: String) -> Bool {
        !prerelease.isEmpty && prerelease.allSatisfy(\.isNumber)
    }

    static func installWatchdogTimeout(for target: InstallTarget) -> TimeInterval {
        // Dev installs clone/fetch source, install dependencies, and build the UI
        // plus CLI. Keep that workflow bounded without killing healthy cold builds.
        target == .channel(.dev) ? 7200 : 900
    }

    static func installPrefix(
        homeDirectory: URL = FileManager().homeDirectoryForCurrentUser,
        profile: AppProfile = .current) -> String
    {
        // Managed install identity follows only the profile; a state override must not split
        // the install used by its LaunchAgent.
        profile.stateDirectoryURL(homeDirectory: homeDirectory).path
    }

    static func installScriptCommand(
        target: InstallTarget,
        prefix: String,
        scriptPath: String,
        compatibleWith appVersion: String? = nil) -> [String]
    {
        var command = [
            "/bin/bash",
            scriptPath,
            "--json",
            "--no-onboard",
            "--prefix",
            prefix,
            "--version",
            target.selector,
        ]
        if let appVersion, !target.requiresExactVersion {
            command.append(contentsOf: ["--compatible-with", appVersion])
        }
        if target == .channel(.dev) {
            command.append(contentsOf: [
                "--install-method",
                "git",
                "--git-dir",
                self.devCheckoutLocation(prefix: prefix),
            ])
        }
        return command
    }

    static func managedUpdateCommand(
        executable: String,
        targetVersion: String,
        restartGateway: Bool = true,
        repair: Bool = false,
        profile: AppProfile = .current) -> [String]
    {
        let arguments = repair
            ? ["update", "repair", "--json", "--timeout", "900", "--yes"]
            : ["update", "--tag", targetVersion, "--json", "--timeout", "900"]
        var command = profile.localCLICommand(prefix: [executable], arguments: arguments)
        if !restartGateway {
            command.append("--no-restart")
        }
        return command
    }

    static func updateManaged(
        targetVersion: String,
        restartGateway: Bool = true,
        repair: Bool = false,
        installedCLI: GatewayLaunchAgentManager.InstalledServiceCLI? = nil,
        checkCurrent: (@MainActor @Sendable () async throws -> Void)? = nil,
        onDispatch: (@MainActor @Sendable () throws -> Void)? = nil,
        statusHandler: @escaping @MainActor @Sendable (String) async -> Void) async
        -> ManagedCLIUpdateOutcome
    {
        let executable = self.managedExecutableLocation()
        // A CLI update may have advanced the runtime after the app selected its receipt.
        // Reconcile at the update owner; an unreadable version keeps the existing repair path.
        if !repair,
           case let .ready(_, installedVersion) = await self.managedStatus(
               expectedVersion: nil, installedCLI: installedCLI, usesBundledRuntime: false),
           CLIInstallPrompter.isManagedUpgrade(found: targetVersion, required: installedVersion)
        {
            do { try await checkCurrent?() } catch {
                return .failure(
                    message: String(localized: "Gateway update failed."),
                    details: error.localizedDescription)
            }
            await statusHandler(String(
                format: String(localized: "OpenClaw Gateway %@ is installed."), installedVersion))
            return .success(fromVersion: installedVersion, toVersion: installedVersion)
        }
        await statusHandler(repair
            ? String(localized: "Repairing the OpenClaw Gateway update…")
            : String(format: String(localized: "Updating the OpenClaw Gateway to %@…"), targetVersion))
        var command = self.managedUpdateCommand(
            executable: executable,
            targetVersion: targetVersion,
            restartGateway: restartGateway,
            repair: repair)
        if let installedCLI { command = installedCLI.prefix + command.dropFirst() }
        let environment = installedCLI.map {
            GatewayLaunchAgentManager.daemonEnvironment(installedCLI: $0)
        } ?? self.probeEnvironment(location: executable)
        let canonicalAuthority: CanonicalUpdateAuthority?
        do {
            canonicalAuthority = try installedCLI == nil ? self
                .captureCanonicalUpdateAuthority(executable: executable) : nil
        } catch {
            return .failure(message: String(localized: "Gateway update failed."), details: error.localizedDescription)
        }
        if let canonicalAuthority, canonicalAuthority.file == nil {
            command = canonicalAuthority.cli.prefix + command.dropFirst()
        }
        let beforeSpawn: @Sendable () -> String? = {
            if let installedCLI { return GatewayLaunchAgentManager.serviceUpdateAuthorityError(for: installedCLI) }
            return canonicalAuthority?.currentError()
        }
        do {
            try await checkCurrent?()
            if let error = beforeSpawn() { throw GatewayHostingError(message: error) }
            try onDispatch?()
        } catch {
            let message = String(localized: "Gateway update failed.")
            await statusHandler(message)
            return .failure(message: message, details: error.localizedDescription)
        }
        let response = await ShellExecutor.runDetailed(
            command: command,
            cwd: nil,
            env: environment,
            // The CLI timeout is per step. Keep the aggregate watchdog above
            // the full package, plugin, doctor, and restart sequence.
            timeout: self.managedUpdateTimeout,
            beforeSpawn: beforeSpawn)
        let summary = self.parseManagedUpdateSummary(response.stdout)

        let reportedStatus = summary?.status
        let acceptableStatus = repair
            ? reportedStatus == "ok" || reportedStatus == "warning"
            : reportedStatus != "error" && reportedStatus != "warning"
        guard response.success, acceptableStatus, !repair || summary?.coreUpdate == .completed else {
            let reason = summary?.reason?.trimmingCharacters(in: .whitespacesAndNewlines)
            // Another updater can win between the version probe and CLI dispatch.
            // The CLI's downgrade refusal preserves that newer installation; verify it
            // rather than retrying the obsolete receipt or granting downgrade consent.
            if !repair, reason == "downgrade-confirmation-required",
               case let .ready(_, installedVersion) = await self.managedStatus(
                   expectedVersion: nil, installedCLI: installedCLI, usesBundledRuntime: false),
               CLIInstallPrompter.isManagedUpgrade(found: targetVersion, required: installedVersion)
            {
                do { try await checkCurrent?() } catch {
                    return .failure(
                        message: String(localized: "Gateway update failed."), details: error.localizedDescription)
                }
                await statusHandler(String(
                    format: String(localized: "OpenClaw Gateway %@ is installed."), installedVersion))
                return .success(fromVersion: summary?.before?.version, toVersion: installedVersion)
            }
            let failedStep = summary?.steps?.last(where: { ($0.exitCode ?? 0) != 0 })
            let message = if reportedStatus == "warning" {
                String(localized: "Gateway update needs attention.")
            } else {
                String(localized: "Gateway update failed.")
            }
            let details = [
                failedStep.map { "\($0.name): \($0.stderrTail?.nonEmpty ?? "exit \($0.exitCode ?? -1)")" },
                reason,
                response.stderr,
                response.errorMessage,
                response.stdout,
            ].compactMap { $0?.nonEmpty }.first
            await statusHandler(message)
            return .failure(message: message, details: details.map { String($0.suffix(4000)) })
        }

        let managedStatus = await self.managedStatus(
            expectedVersion: nil,
            installedCLI: installedCLI,
            usesBundledRuntime: false)
        guard case let .ready(_, installedVersion) = managedStatus,
              self.satisfiesUpdateTarget(installedVersion: installedVersion, targetVersion: targetVersion)
        else {
            let message = String(localized: "Gateway update finished, but verification failed.")
            await statusHandler(message)
            return .failure(message: message, details: managedStatus.message)
        }

        self.rememberInstallPolicy(.exact(targetVersion))
        NotificationCenter.default.post(name: .openclawCLIInstalled, object: nil)
        await statusHandler(String(
            format: String(localized: "OpenClaw Gateway %@ is installed."), installedVersion))
        return .success(
            fromVersion: summary?.before?.version,
            toVersion: installedVersion)
    }

    static func satisfiesUpdateTarget(installedVersion: String, targetVersion: String) -> Bool {
        Semver.satisfiesExpectedGatewayVersion(installed: installedVersion, expected: targetVersion) ||
            CLIInstallPrompter.isManagedUpgrade(found: targetVersion, required: installedVersion)
    }

    static func automaticInstallTarget(appVersion: String?, isDebug: Bool) -> InstallTarget? {
        guard let appVersion else { return .channel(.stable) }
        guard CLIInstallBuild.isStable(appVersion: appVersion, isDebug: isDebug) else { return nil }
        return .exact(appVersion)
    }

    static func suggestedChannel(appVersion: String?, isDebug: Bool) -> Channel {
        if isDebug { return .dev }
        if appVersion?.localizedCaseInsensitiveContains("beta") == true { return .beta }
        return .dev
    }

    private static func rememberInstallPolicy(_ target: InstallTarget) {
        let policy = switch target {
        case .exact: "exact"
        case let .channel(channel): channel.rawValue
        }
        AppDefaults.standard.set(policy, forKey: cliInstallPolicyKey)
    }

    private static func devCheckoutLocation(prefix: String) -> String {
        URL(fileURLWithPath: prefix)
            .appendingPathComponent("dev/openclaw")
            .path
    }

    static func activateLocalGateway(
        mode: @autoclosure () -> AppState.ConnectionMode = AppStateStore.shared.connectionMode,
        paused: @autoclosure () -> Bool = AppStateStore.shared.isPaused,
        start: @MainActor () -> Void = { GatewayProcessManager.shared.setActive(true) },
        waitUntilReady: @MainActor () async -> Bool = {
            await GatewayProcessManager.shared.waitForGatewayReady(
                timeout: GatewayLaunchAgentManager.startupMigrationTolerance)
        },
        failureReason: @MainActor () -> String? = { GatewayProcessManager.shared.lastFailureReason }) async
        -> LocalGatewayActivation
    {
        guard mode() == .local, !paused() else { return .deferred }
        start()
        let ready = await waitUntilReady()
        guard mode() == .local, !paused() else { return .deferred }
        return ready ? .ready : .failed(reason: failureReason())
    }

    private static func parseInstallEvents(_ output: String) -> [InstallEvent] {
        let decoder = JSONDecoder()
        return output.split(whereSeparator: \.isNewline).compactMap {
            try? decoder.decode(InstallEvent.self, from: Data($0.utf8))
        }
    }

    nonisolated static func installStatus(forEventLine line: String) -> String? {
        guard let event = try? JSONDecoder().decode(InstallEvent.self, from: Data(line.utf8)),
              event.event == "step",
              let name = event.name,
              let status = event.status
        else {
            return nil
        }

        return switch (name, status) {
        case ("disk-space", "start"): "Checking available disk space…"
        case ("node", "start"): "Installing Node.js runtime…"
        case ("git-tools", "start"): "Preparing Git and pnpm…"
        case ("git-clone", "start"): "Downloading OpenClaw source…"
        case ("git-update", "start"): "Updating OpenClaw source…"
        case ("dependencies", "start"): "Installing dependencies…"
        case ("control-ui", "start"): "Building interface…"
        case ("cli-build", "start"): "Building OpenClaw CLI…"
        case ("openclaw", "retry"): "Retrying OpenClaw CLI install…"
        case ("disk-space", "warn"): "Couldn’t verify free disk space; continuing…"
        case ("git-update", "warn"): "Using the existing modified OpenClaw source…"
        case ("control-ui", "warn"): "Interface build did not finish; continuing…"
        default: nil
        }
    }

    static func installErrorMessage(from output: String) -> String? {
        self.parseInstallEvents(output).last(where: { $0.event == "error" })?.message
    }

    static func parseManagedUpdateSummary(_ output: String) -> ManagedCLIUpdateSummary? {
        let trimmed = output.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        let decoder = JSONDecoder()
        if let result = try? decoder.decode(ManagedCLIUpdateSummary.self, from: Data(trimmed.utf8)) {
            return result
        }
        for line in trimmed.split(whereSeparator: \.isNewline).reversed() {
            guard let result = try? decoder.decode(ManagedCLIUpdateSummary.self, from: Data(line.utf8))
            else { continue }
            return result
        }
        return nil
    }
}

private struct InstallEvent: Decodable {
    let event: String
    let name: String?
    let status: String?
    let version: String?
    let message: String?
}
