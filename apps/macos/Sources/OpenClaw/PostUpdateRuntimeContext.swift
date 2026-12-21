struct PostUpdateRuntimeContext {
    var connectionMode: AppState.ConnectionMode = .local
    let bundledApp: Bool
    let usesSeededGateway: Bool
    let hasService: Bool
    let installedCLI: GatewayLaunchAgentManager.InstalledServiceCLI?
    let ownsManagedRuntime: Bool
    var localCompanionVerified = false
    var repairedDuringBootstrap = false

    func bundledAction(receipt: PostAppUpdateReceipt, reconciliationOnly: Bool) -> PostUpdateGatewayAction {
        guard localCompanionVerified else { return .prepareBundledRuntime }
        if reconciliationOnly { return .none }
        guard repairedDuringBootstrap, !receipt.coreUpdatePending, !receipt.hasPendingRuntimeMigration else {
            return .prepareBundledRuntime
        }
        return .reuseBundledRuntime
    }
}
