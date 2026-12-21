import Foundation

extension GatewayLaunchAgentManager {
    struct RuntimeIntent: Decodable, Equatable, Sendable {
        enum Status: String, Decodable, Sendable { case known, migrationPending }

        struct Pin: Decodable, Equatable, Sendable {
            let runtime: String
            let path: String
        }

        let status: Status
        let revision: String?
        let stored: Bool?
        let definition: String?
        let pin: Pin?
        let nextStep: String?
    }

    struct RuntimeIntentStatus: Decodable, Sendable {
        struct Service: Decodable, Sendable {
            let absent: Bool?
            let runtimeIntent: RuntimeIntent

            var pinRecord: RuntimeIntent? {
                self.runtimeIntent.status == .migrationPending || self.runtimeIntent.stored == true
                    ? self.runtimeIntent : nil
            }
        }

        let service: Service
    }

    static func hasRuntimePin(stateDirectory: URL, profile: AppProfile) async throws -> Bool {
        try await self.runtimePinRecord(stateDirectory: stateDirectory, profile: profile) != nil
    }

    static func runtimePinRecord(stateDirectory: URL, profile: AppProfile) async throws -> RuntimeIntent? {
        try await self.runtimeInspection(stateDirectory: stateDirectory, profile: profile).pinRecord
    }
}
