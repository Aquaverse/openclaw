import ConcurrencyExtras
import Foundation
@testable import OpenClawKit
import Testing
@testable import OpenClaw

@Suite(.testWaitLimit)
struct GatewayHealthReadsTests {
    @Test @MainActor func concurrentHealthChecksShareOnlyMatchingDeadlines() async throws {
        let ids = LockIsolated<[String]>([])
        let session = GatewayTestWebSocketSession {
            GatewayTestWebSocketTask(sendHook: { _, message, _ in
                if GatewayWebSocketTestSupport.requestMethod(from: message) == "health",
                   let id = GatewayWebSocketTestSupport.requestID(from: message) {
                    ids.withValue { $0.append(id) }
                }
            })
        }
        let connection = GatewayConnection(
            configProvider: { (url: URL(string: "ws://127.0.0.1:1")!, token: nil, password: nil) },
            sessionBox: WebSocketSessionBox(session: session))
        func respond(_ id: String) {
            session.latestTask()?.emitReceiveSuccess(.data(GatewayWebSocketTestSupport.okResponseData(id: id)))
        }
        // Establish the socket first. No completed result can be reused.
        let initial = Task { try await connection.healthOK() }
        try await TestWait.state("first health") { !ids.value.isEmpty }
        respond(try #require(ids.value.first))
        _ = try await initial.value

        let reads = [8000, 8000, 5000, 8000].map { timeout in
            Task { try await connection.healthOK(timeoutMs: timeout) }
        }
        try await TestWait.state("two distinct deadlines") { ids.value.count >= 3 }
        for id in ids.value.dropFirst() { respond(id) }
        for read in reads { _ = try await read.value }
        #expect(ids.value.count == 3)
        await connection.shutdown()
    }
}
