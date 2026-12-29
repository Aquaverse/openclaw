import Foundation
import Testing
@testable import OpenClaw

@MainActor
struct AskPepioBootstrapTests {
    @Test func dashboardZoom() {
        #expect(DashboardZoom.scale(key: "=", current: 1) == 1.1)
        #expect(DashboardZoom.scale(key: "+", current: 3) == 3)
        #expect(DashboardZoom.scale(key: "-", current: 0.5) == 0.5)
        #expect(DashboardZoom.scale(key: "0", current: 2) == 1)
        #expect(DashboardZoom.scale(key: "w", current: 1) == nil)
    }

    @Test(arguments: [true, false], [true, false])
    func repairOnlyOnce(ready: Bool, repaired: Bool) async {
        let context = PostUpdateRuntimeContext(
            bundledApp: true, usesSeededGateway: true, hasService: true,
            installedCLI: nil, ownsManagedRuntime: true, localCompanionVerified: ready,
            repairedDuringBootstrap: repaired)
        for incomplete in [false, true] {
            let resolution = await PostUpdateController.resolveGatewayAction(
                context: context, receipt: PostAppUpdateReceipt(
                    fromVersion: "1", toVersion: "2", recordedAt: .distantPast,
                    gatewayUpdateIncomplete: incomplete))
            {
                Issue.record("Unexpected legacy CLI probe")
                return .missing(location: "/fixture")
            }
            let reuse = ready && repaired && !incomplete
            #expect(resolution.action == (reuse ? .reuseBundledRuntime : .prepareBundledRuntime))
        }
    }

    @Test func interactiveAttachWaitsForPluginStartupOnlyWithAListener() {
        let context = GatewayProcessManager.GatewayReadinessContext(
            purpose: .attach, port: 12345, generation: 1, readinessPID: 123,
            readinessRevision: 0, readinessCandidate: nil, readinessFailure: nil,
            endpointPIDBeforeProbe: 123, launchAgentInstalled: false,
            inspectionFailure: nil, migrationDrain: false)
        #expect(context.canPresentWhileStarting)
        #expect(context.attachTimeout(interactive: true, hasListener: true) == 15)
        #expect(context.attachTimeout(interactive: false, hasListener: true) == 6.5)
        #expect(context.attachTimeout(interactive: true, hasListener: false) == 2)
    }

    @Test func onlyAnUnchangedAccountServiceGetsTheLongAuditProbe() {
        func budget(pid: Int32?, installed: Bool = false, account: Bool = true) -> Double {
            GatewayProcessManager.GatewayReadinessContext(
                purpose: .audit, port: 12345, generation: 1, readinessPID: pid,
                readinessRevision: 0, readinessCandidate: nil, readinessFailure: nil,
                endpointPIDBeforeProbe: 123, launchAgentInstalled: installed,
                inspectionFailure: nil, migrationDrain: false).probeBudgetMs(accountAudit: account)
        }
        #expect(budget(pid: 123) == 12000)
        #expect(budget(pid: 124) == 1500)
        #expect(budget(pid: nil) == 1500)
        #expect(budget(pid: 123, installed: true) == 1500)
        #expect(budget(pid: 123, account: false) == 1500)
    }

    @Test func packageRecoveryRequiresValidatedConfiguration() {
        #expect(CLIInstaller.cleanConfigPreflight(#"{"valid":true,"warnings":[]}"#))
        for output in ["", "{}", #"{"valid":false}"#, #"{"valid":"true"}"#] {
            #expect(!CLIInstaller.cleanConfigPreflight(output))
        }
    }

    @Test func updateWindowDismissesOnlyCleanCompletion() {
        let model = PostUpdateModel()
        for phase in [PostUpdateModel.Phase.checking, .updating, .verifying, .notifying, .deferred, .failed] {
            model.phase = phase
            #expect(!model.shouldCloseAutomatically)
        }
        model.phase = .complete
        #expect(model.shouldCloseAutomatically)
        model.details = "Action required"
        #expect(!model.shouldCloseAutomatically)
    }

    @Test func localizedSetup() {
        let distribution = AppDistribution(infoDictionary: [
            "OpenClawProductIdentityPrefix": "ai.pepio", "OpenClawProductDisplayName": "Ask Pepio",
        ])
        for key in ["Setting up OpenClaw…", "Preparing OpenClaw…", "OpenClaw is ready.", "Starting OpenClaw Gateway…"] {
            let english = AskPepioAccountText.gateway(key, distribution: distribution, language: "en")
            let chinese = AskPepioAccountText.gateway(key, distribution: distribution, language: "zh-CN")
            #expect(english.contains("AskPepio"))
            #expect(chinese.contains("AskPepio"))
            #expect(chinese != english)
        }
    }
}
