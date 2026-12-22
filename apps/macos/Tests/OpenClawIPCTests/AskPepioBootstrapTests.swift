import Foundation
import Testing
@testable import OpenClaw

@MainActor
struct AskPepioBootstrapTests {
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
