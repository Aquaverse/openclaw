import Foundation
import OpenClawChatUI
import OpenClawKit

extension GatewayConnection {
    struct HealthRead: Hashable {
        let client: ObjectIdentifier
        let generation: UInt64
        let revision: UInt64?
        let socket: UInt64?
        let timeoutMs: Double
        let retry: Bool
    }

    /// Share the wire read only. Each caller keeps its own recovery and lease
    /// checks. A new connection, credential, deadline or socket cannot join.
    func readHealth(client: GatewayChannelActor, generation: UInt64, revision: UInt64?,
                    timeoutMs: Double, retry: Bool) async throws -> Data {
        try Task.checkCancellation()
        let key = HealthRead(client: ObjectIdentifier(client), generation: generation, revision: revision,
                             socket: self.socketGenerationState.activeGeneration, timeoutMs: timeoutMs, retry: retry)
        let task: Task<Data, Error>
        if let pending = self.healthReads[key] {
            task = pending
        } else {
            task = Task {
                defer { self.healthReads[key] = nil }
                return try await client.request(method: Method.health.rawValue, params: nil, timeoutMs: timeoutMs)
            }
            self.healthReads[key] = task
        }
        let result = try await task.value
        try Task.checkCancellation()
        return result
    }

    func healthOK(timeoutMs: Int = 8000) async throws -> Bool {
        let data = try await requestRaw(method: .health, timeoutMs: Double(timeoutMs))
        return (try? JSONDecoder().decode(OpenClawGatewayHealthOK.self, from: data))?.ok ?? true
    }
}
