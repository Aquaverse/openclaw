import AppKit
import CryptoKit
import Foundation
import Security

/// The running process never changes profile. Switching starts a fresh process after the old one exits.
enum DesktopAccount {
    struct Session: Codable {
        let user: UUID
        let email: String
        var token: String
        var accessExpiresAt: TimeInterval?
        var refreshToken: String?
        var refreshExpiresAt: TimeInterval?
        var accessRefreshLeftDays: Int?
        var instanceID: UUID?
        var agentID: UUID?

        var needsRefresh: Bool {
            guard refreshToken != nil, let accessExpiresAt else { return false }
            // Sessions issued before the server supplied this setting used ten days.
            let days = accessRefreshLeftDays ?? 10
            let now = Date().timeIntervalSince1970
            if let refreshExpiresAt, refreshExpiresAt <= now { return false }
            return days > 0 && accessExpiresAt - now < Double(days) * 86400
        }

        func needsRegistration(_ identity: AskPepioAccounts.Identity) -> Bool {
            identity.apUserId == self.user && identity.orgId != nil && identity.instanceId == nil &&
                self.instanceID == nil && self.refreshToken != nil
        }

        @MainActor func verified(with identity: AskPepioAccounts.Identity) throws -> Self {
            guard identity.apUserId == self.user else { throw AskPepioAccounts.Failure.rejected(403) }
            // Older account servers omit both fields. Never infer an instance from a previous workspace.
            guard identity.instanceId != nil || identity.orgId != nil else { return self }
            if self.needsRegistration(identity) { return self }
            var result = self
            guard let id = identity.instanceId.flatMap(UUID.init(uuidString:)),
                  self.instanceID == nil || self.instanceID == id, self.refreshToken != nil else {
                AskPepioLaunchTiming.mark("instance.reporting.unavailable", "reason=missing-or-conflicting-binding")
                result.instanceID = nil
                return result
            }
            result.instanceID = id
            return result
        }

        func renewed(using client: AskPepioAccounts) async throws -> Self {
            guard let refreshToken else { return self }
            let access = try await client.refresh(refreshToken)
            var result = self
            result.token = access.accessToken
            result.accessExpiresAt = access.accessExpiresAt
            result.accessRefreshLeftDays = access.accessRefreshLeftDays
            return result
        }
    }

    enum Failure: LocalizedError {
        case keychain(OSStatus), identity, setup, gateway(String)
        var errorDescription: String? { self.message(language: nil) }

        func message(language: String?) -> String {
            switch self {
            case let .keychain(status): String(format: AskPepioAccountText.string("Cannot access the system keychain (%d).", language: language), status)
            case .identity: AskPepioAccountText.string("The account credentials do not match. Sign in again.", language: language)
            case .setup: AskPepioAccountText.string("Could not configure the managed model. Check the installation and local disk, then try again.", language: language)
            case let .gateway(message):
                if message.contains("build cannot open your existing data") || message.contains("uses newer schema version") {
                    AskPepioAccountText.string(
                        "The local service cannot read this newer data format. Install the latest AskPepio over this copy and reopen it to finish signing out. Keep your local data.",
                        language: language)
                } else {
                    AskPepioAccountText.string(
                        "AskPepio could not stop the local service. Reopen the app to retry signing out. If this continues, contact support.",
                        language: language)
                }
            }
        }
    }

    static let provider: [String: String] = {
        guard let url = Bundle.main.url(forResource: "default-ai-provider", withExtension: "env"),
              let content = try? String(contentsOf: url, encoding: .utf8) else { return [:] }
        var values: [String: String] = [:]
        for line in content.split(whereSeparator: \.isNewline) {
            guard let split = line.firstIndex(of: "=") else { continue }
            values[String(line[..<split])] = String(line[line.index(after: split)...])
        }
        return values
    }()

    static var enabled: Bool {
        AppDistribution.current.stateDirectoryName == ".askpepio" &&
            Bundle.main.url(forResource: "askpepio-accounts", withExtension: "url") != nil
    }

    enum LaunchDestination {
        case workspace, signIn, exit, failure(title: String, message: String)
    }

    @MainActor static func launchDestination() -> LaunchDestination {
        guard self.enabled else { return .workspace }
        // App.main() owns the main event loop. Enter it only after the account
        // task returns, so AppKit can dispatch the delegate's main-actor tasks.
        var destination: LaunchDestination?
        Task { @MainActor in
            destination = await self.prepareLaunch()
            CFRunLoopStop(CFRunLoopGetMain())
        }
        while true {
            if let destination { return destination }
            CFRunLoopRun()
        }
    }

    @MainActor private static func prepareLaunch() async -> LaunchDestination {
        var resumingSignOut = false
        do {
            if let stored = try self.session() {
                AskPepioLaunchTiming.mark("account.keychain")
                let profile = try self.profile(for: stored.user)
                for (key, value) in self.environment(for: profile) {
                    setenv(key, value, 1)
                }
                let directory = self.loginDirectory(profile)
                AskPepioLaunchTiming.mark("account.profile")
                if self.requiresSignIn(in: directory) {
                    resumingSignOut = true
                    try await self.endSession(stored)
                    return self.signInDestination
                }
                UserLogUpload.shared.prepareLaunch(user: stored.user, profile: profile)
                var verifying = stored
                do {
                    let client = try AskPepioAccounts()
                    let session = try await self.authorizedSession(client: client, duringLaunch: true)
                    AskPepioLaunchTiming.mark("account.token")
                    guard session.user == stored.user else { throw Failure.identity }
                    verifying = session
                    var answered = false
                    let owner = Task { @MainActor in
                        defer { answered = true }
                        do {
                            return try await client.sessionOwner(session.token)
                        } catch let error as URLError where Self.retryIdentityRead(error.code) {
                            try await Task.sleep(for: .milliseconds(350))
                            guard let current = try self.session(), current.user == session.user,
                                  current.token == session.token, !self.requiresSignIn(in: directory)
                            else { throw Failure.identity }
                            AskPepioLaunchTiming.mark("account.validation.retry", "code=\(error.errorCode)")
                            return try await client.sessionOwner(session.token)
                        }
                    }
                    async let listener = self.nexusListener(profile: profile)
                    // Let both requests start before synchronous AppKit initialization.
                    await Task.yield()
                    let windowStart = ContinuousClock.now
                    let window: NSWindow?
                    if AppLaunchRuntimePlan.current.allowsAutomaticPresentation {
                        // This runs before SwiftUI enters App.main(). Initialize AppKit first.
                        _ = NSApplication.shared
                        window = DashboardWindowController.emptyWindow()
                    } else {
                        window = nil
                    }
                    AskPepioLaunchTiming.span("dashboard.shell", from: windowStart, "prepared=\(window != nil)")
                    let service = await listener
                    var resume = false
                    if let service, !answered, stored.token == session.token,
                       await self.runningWorkspace(profile: profile, service: service, ownerAnswered: { answered }), !answered {
                        resume = session.canResume(in: directory, current: try self.session(),
                                                   now: Date().timeIntervalSince1970)
                    }
                    if resume { AskPepioStartupChecks.workspaceResumed() }
                    AskPepioLaunchTiming.mark("account.validation", resume ? "mode=background" : "mode=foreground")
                    let identity = try await (resume ? nil : owner.value)
                    if let identity {
                        verifying = try session.verified(with: identity)
                        AskPepioLaunchTiming.mark("account.verified")
                    }
                    // Browser logout can arrive while the account server is checking this session.
                    if self.requiresSignIn(in: directory) {
                        resumingSignOut = true
                        try await self.endSession(session)
                        return self.signInDestination
                    }
                    if let identity {
                        try self.restoreVerifiedWorkspace(in: directory, verified: verifying, current: self.session(),
                                                           identity: identity)
                    }
                    AskPepioLaunchTiming.mark("account.binding")
                    await self.prepareNexus(profile: profile, user: session.user, listener: service?.pid)
                    if resume {
                        Task { @MainActor in await self.finishVerification(owner, session: session) }
                    }
                    DashboardWindowController.launchWindow = window
                    return .workspace
                } catch AskPepioAccounts.Failure.rejected(401), AskPepioAccounts.Failure.rejected(403) {
                    guard let current = try self.session(), current.user == verifying.user,
                          current.token == verifying.token else { throw Failure.identity }
                    resumingSignOut = true
                    try await self.endSession(current)
                }
            } else if try !self.hasClaimedData() {
                let profile = AppProfile(environment: [:], bundledDefaultProfile:
                    Bundle.main.object(forInfoDictionaryKey: "OpenClawDefaultProfile") as? String)
                try self.lockManagedModel(profile)
            }
            return self.signInDestination
        } catch {
            AskPepioLaunchTiming.mark(resumingSignOut ? "account.signout.failed" : "account.failed")
            if AppLaunchRuntimePlan.current.allowsAutomaticPresentation && AppLaunchRuntimePlan.current.allowsActivation {
                let title = resumingSignOut
                    ? AskPepioAccountText.string("Could not sign out. Please try again.")
                    : AskPepioAccountText.string("AskPepio could not verify the account.")
                return .failure(title: title, message: error.localizedDescription)
            }
            return .exit
        }
    }

    @MainActor private static var signInDestination: LaunchDestination {
        let plan = AppLaunchRuntimePlan.current
        return plan.allowsAutomaticPresentation && plan.allowsActivation ? .signIn : .exit
    }

    static func requiresSignIn(in directory: URL) -> Bool {
        FileManager.default.fileExists(atPath: directory.appendingPathComponent("sign-in-required").path)
    }

    private static func query(_ name: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "ai.pepio.desktop.accounts",
         kSecAttrAccount as String: name]
    }

    private static func read(_ name: String) throws -> Data? {
        var query = self.query(name)
        query[kSecReturnData as String] = true
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = item as? Data else { throw Failure.keychain(status) }
        return data
    }

    private static func insert(_ name: String, _ value: Data) throws {
        var query = self.query(name)
        query[kSecValueData as String] = value
        query[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(query as CFDictionary, nil)
        guard status == errSecSuccess || status == errSecDuplicateItem else { throw Failure.keychain(status) }
    }

    static func retryIdentityRead(_ code: URLError.Code) -> Bool {
        [.timedOut, .networkConnectionLost, .cannotConnectToHost, .dnsLookupFailed, .cannotFindHost].contains(code)
    }

    static func session() throws -> Session? {
        try self.read("session").map { try JSONDecoder().decode(Session.self, from: $0) }
    }

    // Concurrent account requests share the same rotation and Keychain write.
    @MainActor private static var renewal: (token: String, task: Task<Session, Error>)?

    @MainActor static func authorizedSession(
        client: AskPepioAccounts, rejectedToken: String? = nil, duringLaunch: Bool = false) async throws -> Session
    {
        guard let current = try self.session() else { throw Failure.identity }
        guard current.needsRefresh || (current.token == rejectedToken && current.refreshToken != nil) else { return current }
        if let renewal, renewal.token == current.token { return try await renewal.task.value }
        let task = Task { @MainActor in
            var refreshed = try await current.renewed(using: client)
            guard let latest = try self.session(), latest.user == current.user, latest.token == current.token,
                  latest.refreshToken == current.refreshToken else { throw Failure.identity }
            refreshed.instanceID = latest.instanceID
            refreshed.agentID = latest.agentID
            try self.updateSession(refreshed)
            let directory = self.loginDirectory(.current)
            if !duringLaunch, refreshed.ownsUnlockedWorkspace(in: directory) {
                let saved = refreshed
                Task { @MainActor in
                    do {
                        let identity = try await client.sessionOwner(saved.token)
                        try self.restoreVerifiedWorkspace(in: directory, verified: saved.verified(with: identity),
                                                           current: self.session(), identity: identity)
                    } catch {
                        AskPepioLaunchTiming.mark("instance.reporting.unavailable", "reason=refresh-binding")
                    }
                }
            }
            return refreshed
        }
        self.renewal = (current.token, task)
        defer { if self.renewal?.token == current.token { self.renewal = nil } }
        return try await task.value
    }

    private static func updateSession(_ next: Session) throws {
        let update = [kSecValueData as String: try JSONEncoder().encode(next)]
        let status = SecItemUpdate(self.query("session") as CFDictionary, update as CFDictionary)
        guard status == errSecSuccess else { throw Failure.keychain(status) }
    }

    static func hasClaimedData() throws -> Bool {
        try self.read("legacy-owner") != nil
    }

    static func loginDirectory(_ profile: AppProfile) -> URL {
        profile.stateDirectoryURL().appendingPathComponent("desktop-account", isDirectory: true)
    }

    static func lockManagedModel(_ profile: AppProfile) throws {
        guard let endpoint = self.provider["DEFAULT_AI_BASE_URL"] else { throw Failure.setup }
        let directory = self.loginDirectory(profile)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true,
                                               attributes: [.posixPermissions: 0o700])
        // Publish the lock first so interrupted sign-out resumes before any workspace startup.
        try Data(endpoint.utf8).write(to: directory.appendingPathComponent("sign-in-required"), options: .atomic)
        let owner = directory.appendingPathComponent("browser-owner")
        do {
            try FileManager.default.removeItem(at: owner)
        } catch let error as CocoaError where error.code == .fileNoSuchFile {}
    }

    // A launch in progress must never restore a grant after sign-out or a session change.
    @MainActor static func restoreVerifiedWorkspace(
        in directory: URL, verified: Session, current: Session?, identity: AskPepioAccounts.Identity? = nil) throws
    {
        guard let current, current.user == verified.user, current.token == verified.token,
              current.refreshToken == verified.refreshToken else {
            throw Failure.identity
        }
        try self.unlockManagedModel(
            in: directory,
            user: verified.user,
            email: verified.email,
            freshLogin: false,
            refresh: verified.refreshToken,
            instanceID: verified.instanceID)
        if let identity, current.needsRegistration(identity) {
            // Pre-instance enterprise sessions only. Registration must never delay login or sign out the user.
            Task { @MainActor in
                do {
                    guard let saved = try self.session(), saved.user == current.user, saved.token == current.token,
                          saved.refreshToken == current.refreshToken, saved.needsRegistration(identity),
                          saved.ownsUnlockedWorkspace(in: directory) else { return }
                    let registered = try await AskPepioAccounts().registerDevice(saved.token)
                    var repaired = saved
                    repaired.instanceID = registered.instanceId
                    repaired.agentID = registered.agentId
                    guard saved.ownsUnlockedWorkspace(in: directory), let latest = try self.session(),
                          latest.instanceID == nil else { return }
                    try self.restoreVerifiedWorkspace(in: directory, verified: repaired, current: latest)
                } catch AskPepioAccounts.Failure.rejected(let status) {
                    AskPepioLaunchTiming.mark("instance.registration.failed", "status=\(status)")
                } catch {
                    AskPepioLaunchTiming.mark("instance.registration.failed", "reason=request-or-binding")
                }
            }
        }
        if current.instanceID == nil, verified.instanceID != nil {
            do { try self.updateSession(verified) }
            catch { AskPepioLaunchTiming.mark("instance.reporting.unavailable", "reason=save-binding") }
        }
    }

    static func accountGrants(origin: URL, refresh: String, instanceID: UUID?) -> [String] {
        let digest = SHA256.hash(data: Data(refresh.utf8))
        func proof(_ domain: String) -> String {
            var seed = Data(domain.utf8)
            seed.append(contentsOf: digest)
            return SHA256.hash(data: seed).map { String(format: "%02x", $0) }.joined()
        }
        var grants = [
            origin.absoluteString, proof("askpepio-share-v1:"), proof("askpepio-models-v1:"),
            proof("askpepio-privacy-v1:"), proof("askpepio-directory-v1:"),
        ]
        // Gateway can report while the app is closed. Renewal stays in Keychain.
        if let instanceID {
            grants += [
                proof("askpepio-instance-v1:"),
                instanceID.uuidString.lowercased(),
                AskPepioAccountText.resolvedLanguage(),
            ]
        }
        return grants
    }

    static func unlockManagedModel(
        in directory: URL,
        user: UUID,
        email: String,
        freshLogin: Bool = true,
        refresh: String? = nil,
        instanceID: UUID? = nil) throws
    {
        guard freshLogin || !self.requiresSignIn(in: directory) else { throw Failure.identity }
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true,
                                                attributes: [.posixPermissions: 0o700])
        let owner = directory.appendingPathComponent("browser-owner")
        let userID = user.uuidString.lowercased()
        var previous: String?
        do { previous = try String(contentsOf: owner, encoding: .utf8) }
        catch let error as CocoaError where error.code == .fileReadNoSuchFile {}
        let fields = previous?.components(separatedBy: "\n") ?? []
        let secret: String
        if fields.count >= 2, fields[0] == userID, fields[1].utf8.count == 64,
           fields[1].utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) {
            secret = fields[1]
        } else {
            secret = SymmetricKey(size: .bits256).withUnsafeBytes { Data($0).map { String(format: "%02x", $0) }.joined() }
        }
        var fieldsToWrite = [userID, secret, email]
        if let refresh, let origin = try? AskPepioAccounts().origin {
            var reportingID = instanceID
            if reportingID != nil {
                do {
                    let file = directory.appendingPathComponent("device-id")
                    let device = try Data(AskPepioAccounts.deviceID().utf8)
                    if (try? Data(contentsOf: file)) != device {
                        try device.write(to: file, options: .atomic)
                    }
                } catch {
                    // A stale device file must never receive a new grant or block other account features.
                    reportingID = nil
                    traceLog("[AskPepio] Instance reporting unavailable reason=device-file")
                }
            }
            fieldsToWrite += self.accountGrants(origin: origin, refresh: refresh, instanceID: reportingID)
        }
        let updated = fieldsToWrite.joined(separator: "\n")
        if updated != previous { try Data(updated.utf8).write(to: owner, options: .atomic) }
        guard freshLogin else { return }
        let marker = directory.appendingPathComponent("sign-in-required")
        do { try FileManager.default.removeItem(at: marker) }
        catch let error as CocoaError where error.code == .fileNoSuchFile { }
    }

    @MainActor static func desktopSession(for url: URL) throws -> AskPepioDesktopSession? {
        guard self.enabled else { return nil }
        let directory = self.loginDirectory(.current)
        let owner = directory.appendingPathComponent("browser-owner")
        guard !self.requiresSignIn(in: directory), let account = try self.session(),
              let record = try? String(contentsOf: owner, encoding: .utf8) else { return nil }
        return AskPepioDesktopSession(
            url: url, gatewayPort: GatewayEnvironment.gatewayPort(), owner: record, account: account)
    }

    static func profile(for user: UUID) throws -> AppProfile {
        guard let owner = try self.read("legacy-owner"),
              let value = String(data: owner, encoding: .utf8), let first = UUID(uuidString: value)
        else { throw Failure.identity }
        let name = user == first
            ? (Bundle.main.object(forInfoDictionaryKey: "OpenClawDefaultProfile") as? String ?? "default")
            : "ap-" + user.uuidString.lowercased()
        return AppProfile(environment: ["OPENCLAW_PROFILE": name])
    }

    static func environment(for profile: AppProfile) -> [String: String] {
        let dir = profile.stateDirectoryURL()
        var env = ["OPENCLAW_PROFILE": profile.name ?? "default", "OPENCLAW_STATE_DIR": dir.path,
                   "OPENCLAW_CONFIG_PATH": dir.appendingPathComponent("openclaw.json").path,
                   "OPENCLAW_LAUNCHD_LABEL": profile.gatewayLaunchAgentLabel]
        if profile.name?.hasPrefix("ap-") == true {
            env["OPENCLAW_GATEWAY_PORT"] = String(profile.defaultGatewayPort)
            env["OPENCLAW_WORKSPACE_DIR"] = dir.appendingPathComponent("workspace").path
        }
        return env
    }

    @MainActor static func signIn(_ login: AskPepioAccounts.Login) async throws {
        let session = Session(user: login.apUserId, email: login.email, token: login.accessToken,
                                        accessExpiresAt: login.accessExpiresAt, refreshToken: login.refreshToken,
                                        refreshExpiresAt: login.refreshExpiresAt, accessRefreshLeftDays: login.accessRefreshLeftDays,
                                        instanceID: login.instanceId, agentID: login.agentId)
        guard !login.virtualKey.isEmpty,
              login.models.allSatisfy({ !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty })
        else { throw Failure.setup }
        try self.insert("legacy-owner", Data(login.apUserId.uuidString.utf8))
        let profile = try self.profile(for: login.apUserId)
        try self.lockManagedModel(profile)
        let runtime = try BundledRuntime.resolve(bundle: .main)
        guard let script = Bundle.main.url(forResource: "mac-default-provider-setup", withExtension: "sh"),
              let base = self.provider["DEFAULT_AI_BASE_URL"]
        else { throw Failure.setup }
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false,
                                               attributes: [.posixPermissions: 0o700])
        defer { try? FileManager.default.removeItem(at: directory) }
        let file = directory.appendingPathComponent("credential")
        try Data(login.virtualKey.utf8).write(to: file)
        let catalog = directory.appendingPathComponent("models.json")
        struct Catalog: Encodable {
            let models: [String]
            let modelConfigurations: [String: AskPepioAccounts.ModelLimits]?
        }
        let encoder = JSONEncoder()
        encoder.keyEncodingStrategy = .convertToSnakeCase
        try encoder.encode(Catalog(models: login.models, modelConfigurations: login.modelConfigurations)).write(to: catalog)
        var args = ["/bin/bash", script.path, "--openclaw-bin", runtime.bun.path,
                    "--bundled-entrypoint", runtime.cliCommand[1], "--base-url", base, "--model-id", login.models.first ?? "",
                    "--api-key-file", file.path, "--account-models-file", catalog.path, "--skip-daemon"]
        if let name = profile.name { args += ["--profile", name] }
        if let provider = self.provider["DEFAULT_AI_PROVIDER"], !provider.isEmpty {
            args += ["--provider-id", provider]
        }
        let env = ProcessInfo.processInfo.environment.merging(self.environment(for: profile)) { _, new in new }
            .merging(["OPENCLAW_SQLITE_LIBRARY": runtime.sqliteLibrary.path]) { _, new in new }
        let setupStart = ContinuousClock.now
        let result = await ShellExecutor.runDetailed(command: args, cwd: nil, env: env, timeout: 180)
        traceLog("[startup] phase=account.setup durationMs=\(AskPepioLaunchTiming.milliseconds(.now - setupStart)) ok=\(result.success)")
        for line in result.stdout.split(separator: "\n") {
            let fields = line.split(separator: " ")
            if fields.count == 2, ["account.onboard", "account.catalog", "account.credential"].contains(String(fields[0])),
               let seconds = Int(fields[1]) {
                traceLog("[startup] phase=\(fields[0]) durationSec=\(seconds)")
            }
        }
        guard result.success else { throw Failure.setup }
        try self.insert("session", JSONEncoder().encode(session))
        guard try self.session()?.token == session.token else { throw Failure.identity }
        try self.unlockManagedModel(
            in: self.loginDirectory(profile),
            user: session.user,
            email: session.email,
            refresh: session.refreshToken,
            instanceID: session.instanceID)
    }

    @MainActor private static var signingOut = false

    @MainActor static func signOutAndReturnToLogin() async throws {
        guard !self.signingOut else { return }
        guard let session = try self.session() else { throw Failure.identity }
        self.signingOut = true
        UserLogUpload.shared.stop()
        do {
            try await self.endSession(session)
            try self.reopenAfterExit()
            AppDelegate.requestTermination()
        } catch {
            self.signingOut = false
            UserLogUpload.shared.start()
            throw error
        }
    }

    @MainActor private static func endSession(_ session: Session) async throws {
        let profile = try self.profile(for: session.user)
        guard profile == .current else { throw Failure.identity }
        try self.lockManagedModel(profile)
        // An upgrade can leave runtime/current pointing at yesterday's build. Use the same
        // signed CLI as the runtime pin checks, including when retrying a pending sign-out.
        let runtime: BundledRuntime
        do {
            runtime = try BundledRuntime.resolve(bundle: .main)
        } catch {
            traceLog("[signout] phase=runtime.invalid")
            throw Failure.setup
        }
        let manager = GatewayProcessManager.shared
        let start = ContinuousClock.now
        traceLog("[signout] phase=gateway.stop runtime=bundle hosting=\(manager.gatewayHosting.rawValue)")
        manager.stop(shutdownRuntime: runtime)
        await manager.waitForStartupAttempt()
        if let failure = manager.lastFailureReason {
            // Old releases can exit after launchd removal but before deleting the Keychain
            // session. Never infer absence from a failed stop or a missing plist alone.
            guard await AskPepioGatewayListener.confirmedAbsent(manager: manager),
                  let port = UInt16(exactly: GatewayEnvironment.gatewayPort()),
                  RemotePortTunnel.portIsFree(port)
            else {
                traceLog("[signout] phase=gateway.failed reason=stopUnconfirmed")
                throw Failure.gateway(failure)
            }
            AskPepioLaunchTiming.mark("account.signout.recovered", "reason=serviceAbsent")
        }
        traceLog("[signout] phase=gateway.stopped durationMs=\(AskPepioLaunchTiming.milliseconds(.now - start))")
        UserLogUpload.shared.didSignOut()
        let status = SecItemDelete(self.query("session") as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw Failure.keychain(status) }
        // Local logout must work offline. Remote revocation is best effort when disconnected.
        if let client = try? AskPepioAccounts() { try? await client.logout(session: session) }
    }

    @MainActor static func reopenAfterExit() throws {
        let helper = Process()
        helper.executableURL = URL(fileURLWithPath: "/bin/sh")
        helper.arguments = ["-c", "while /bin/kill -0 \"$1\" 2>/dev/null; do /bin/sleep 0.1; done; exec /usr/bin/open -n \"$2\"",
                            "askpepio-account", String(ProcessInfo.processInfo.processIdentifier), Bundle.main.bundlePath]
        try helper.run()
    }
}
