import Foundation

extension GatewayLaunchAgentManager {
    static let resumeCommandKey = "gatewayNodeResumeCommand"

    private struct ResumeCommand: Codable {
        let prefix: [String]
        let sqliteLibrary: String?
        let usesGeneratedEnvironment: Bool?
        let hadRuntimePin: Bool?
        let isInferredLegacyInstall: Bool?
        let sourcePrefix: [String]?
    }

    enum AccountResumeDecision: String {
        case rebuildNode, rebuildBun, invalidRecord, customEnvironment, foreignRuntime
        case environmentPresent, inspectionFailed, missingInstaller

        var rebuild: Bool { self == .rebuildNode || self == .rebuildBun }
    }

    // Preferences survive removal of the profile. A saved pin describes the previous
    // installation only. Never execute its arguments or modify a live runtime pin.
    static func accountResumeDecision(
        _ data: Data, stateDirectory: URL, profile: AppProfile) -> AccountResumeDecision
    {
        guard let command = try? JSONDecoder().decode(ResumeCommand.self, from: data),
              let executable = command.prefix.first,
              let entry = self.serviceCLIEntrypoint(command.prefix)?.path else { return .invalidRecord }
        guard command.usesGeneratedEnvironment == true else { return .customEnvironment }
        guard self.isWithinState(entry, stateDirectory: stateDirectory),
              let runtime = BundledRuntime(serviceEntrypoint: entry),
              entry.hasPrefix(runtime.packageRoot.path + "/") else { return .foreignRuntime }
        let decision: AccountResumeDecision
        if self.isManagedNode(executable, stateDirectory: stateDirectory) {
            guard self.isManagedNode(runtime.root.appendingPathComponent("bin/node").path, stateDirectory: stateDirectory)
            else { return .foreignRuntime }
            decision = .rebuildNode
        } else {
            let root = stateDirectory.appendingPathComponent("runtime")
            guard runtime.root.deletingLastPathComponent().standardizedFileURL.path == root.standardizedFileURL.path,
                  executable == runtime.serviceBun.path || executable == runtime.bun.path,
                  self.isWithinState(executable, stateDirectory: stateDirectory),
                  self.bundledRuntimeReplacementError(
                      appManaged: true, installedRuntimePath: executable, stateDirectory: stateDirectory) == nil
            else { return .foreignRuntime }
            decision = .rebuildBun
        }
        let artifacts = self.generatedEnvironmentArtifacts(
            directory: stateDirectory.appendingPathComponent("service-env"), profile: profile)
        for file in [artifacts.environment, artifacts.wrapper] {
            var info = stat()
            if lstat(file.path, &info) == 0 { return .environmentPresent }
            guard errno == ENOENT else { return .inspectionFailed }
        }
        do {
            // Secondary accounts have no private Node package. They seed the signed app runtime.
            if try self.legacyManagedNodeCommand(stateDirectory: stateDirectory) == nil {
                guard decision == .rebuildBun, BundledRuntime.isBundledApp else { return .missingInstaller }
                _ = try BundledRuntime.resolve(bundle: .main)
            }
        } catch { return .inspectionFailed }
        return decision
    }

    // Only the account installer can rebuild these generated commands after a profile loss.
    // A pending pin migration still requires the original environment.
    static func canDiscardOrphanOnSignOut(
        _ record: Data, stateDirectory: URL, profile: AppProfile, migrationPending: Bool) -> Bool
    {
        !migrationPending && profile.distribution.identityPrefix == "ai.pepio" &&
            self.accountResumeDecision(record, stateDirectory: stateDirectory, profile: profile).rebuild
    }

    static func resumeData(for cli: InstalledServiceCLI) throws -> Data {
        // Credentials remain in core's private service environment file, which uninstall retains.
        try JSONEncoder().encode(ResumeCommand(
            prefix: cli.prefix,
            sqliteLibrary: cli.sqliteLibrary,
            usesGeneratedEnvironment: cli.usesGeneratedEnvironment,
            hadRuntimePin: cli.hadRuntimePin,
            isInferredLegacyInstall: cli.isInferredLegacyInstall ? true : nil,
            sourcePrefix: cli.sourcePrefix))
    }

    static func resumeCLI(
        from data: Data,
        stateDirectory: URL,
        profile: AppProfile = .current) throws -> InstalledServiceCLI
    {
        try self.resumedServiceCLI(
            self.retainedServiceIntent(from: data, stateDirectory: stateDirectory, profile: profile),
            stateDirectory: stateDirectory,
            profile: profile)
    }

    static func retainedServiceIntent(
        from data: Data,
        stateDirectory: URL,
        profile: AppProfile = .current) throws -> InstalledServiceCLI
    {
        let command = try JSONDecoder().decode(ResumeCommand.self, from: data)
        guard let executable = command.prefix.first, let entry = command.prefix.last,
              executable.hasPrefix("/"), ["node", "bun"].contains(URL(fileURLWithPath: executable).lastPathComponent),
              self.isWithinState(entry, stateDirectory: stateDirectory)
        else {
            throw GatewayHostingError(
                message: "The retained Gateway command is invalid; repair its managed installation.")
        }
        let artifacts = self.generatedEnvironmentArtifacts(
            directory: stateDirectory.appendingPathComponent("service-env"), profile: profile)
        var environment: [String: String] = [:]
        if command.usesGeneratedEnvironment == true {
            guard FileManager.default.isReadableFile(atPath: artifacts.environment.path),
                  FileManager.default.isReadableFile(atPath: artifacts.wrapper.path)
            else {
                throw GatewayHostingError(
                    message: "The retained Gateway environment is unavailable; repair its service.")
            }
            environment = LaunchAgentPlist.readGeneratedEnvironment(
                programArguments: [artifacts.wrapper.path, artifacts.environment.path],
                fileURL: artifacts.environment,
                wrapperURL: artifacts.wrapper)
        }
        environment["OPENCLAW_SQLITE_LIBRARY"] = command.sqliteLibrary
        let snapshot = LaunchAgentPlistSnapshot(
            programArguments: command.prefix + ["gateway"],
            environment: environment,
            stdoutPath: nil,
            stderrPath: nil,
            port: nil,
            bind: nil,
            token: nil,
            password: nil)
        guard self.installedServiceCLI(
            snapshot: snapshot, environmentFile: artifacts.environment, environmentWrapper: artifacts.wrapper) != nil
        else {
            throw GatewayHostingError(
                message: "The retained Gateway entrypoint is invalid; repair its managed installation.")
        }
        // These paths were frozen before persistence. Re-resolving them here would adopt a
        // retargeted runtime/package directory before the dispatch guard could detect it.
        let cli = InstalledServiceCLI(
            prefix: command.prefix,
            sqliteLibrary: command.sqliteLibrary,
            environment: environment,
            usesGeneratedEnvironment: command.usesGeneratedEnvironment == true,
            hadRuntimePin: command.hadRuntimePin == true,
            isInferredLegacyInstall: command.isInferredLegacyInstall == true,
            sourcePrefix: command.sourcePrefix)
        if let error = self.serviceCommandPathError(for: cli) { throw GatewayHostingError(message: error) }
        return cli
    }

    static func updatedBundledResumeCLI(
        _ cli: InstalledServiceCLI,
        runtime: BundledRuntime,
        stateDirectory: URL) throws -> InstalledServiceCLI
    {
        if let error = self.bundledRuntimeReplacementError(
            appManaged: true, installedRuntimePath: cli.prefix.first, stateDirectory: stateDirectory)
        {
            throw GatewayHostingError(message: error)
        }
        guard cli.prefix.first.map({ URL(fileURLWithPath: $0).lastPathComponent }) == "bun" else {
            throw GatewayHostingError(
                message: "The retained Gateway uses Node; update it through its existing installation.")
        }
        var environment = cli.environment
        environment["OPENCLAW_SQLITE_LIBRARY"] = runtime.sqliteLibrary.path
        // Resume reinstalls the new build on the stable service Bun, like an active-service update.
        return InstalledServiceCLI(
            prefix: [runtime.serviceBun.path] + runtime.cliCommand.dropFirst(),
            sqliteLibrary: runtime.sqliteLibrary.path,
            environment: environment,
            usesGeneratedEnvironment: cli.usesGeneratedEnvironment,
            hadRuntimePin: cli.hadRuntimePin,
            serviceAuthority: cli.serviceAuthority)
    }

    static func isWithinState(_ path: String, stateDirectory: URL) -> Bool {
        let url = URL(fileURLWithPath: path)
        return url.standardizedFileURL.path.hasPrefix(stateDirectory.standardizedFileURL.path + "/") &&
            url.resolvingSymlinksInPath().path.hasPrefix(stateDirectory.resolvingSymlinksInPath().path + "/")
    }

    static func isManagedNode(_ executable: String, stateDirectory: URL) -> Bool {
        let url = URL(fileURLWithPath: executable)
        guard executable.hasPrefix("/"), url.lastPathComponent == "node" else { return false }
        func owned(_ node: URL, root: URL) -> Bool {
            let tools = root.appendingPathComponent("tools").standardizedFileURL.path + "/"
            let path = node.standardizedFileURL.path
            guard path.hasPrefix(tools) else { return false }
            let parts = path.dropFirst(tools.count).split(separator: "/")
            return parts.count == 3 && (parts[0] == "node" || parts[0].hasPrefix("node-")) &&
                parts[1] == "bin" && parts[2] == "node"
        }
        return owned(url, root: stateDirectory) && owned(
            url.resolvingSymlinksInPath(), root: stateDirectory.resolvingSymlinksInPath())
    }
}
