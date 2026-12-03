import Foundation
import OpenClawProtocol
import Testing
@testable import OpenClaw
@testable import OpenClawKit

@MainActor
private final class ApprovalPrompterGatewayFixture {
    let gateway: GatewayConnection

    init() {
        let session = GatewayTestWebSocketSession(taskFactory: {
            GatewayTestWebSocketTask(sendHook: { socket, message, sendIndex in
                guard sendIndex > 0, let id = GatewayWebSocketTestSupport.requestID(from: message) else { return }
                socket.emitReceiveSuccess(.data(GatewayWebSocketTestSupport.okResponseData(id: id)))
            }, receiveHook: { socket, receiveIndex in
                if receiveIndex == 0 { return .data(GatewayWebSocketTestSupport.connectChallengeData()) }
                return .data(GatewayWebSocketTestSupport.connectOkData(
                    id: socket.snapshotConnectRequestID() ?? "connect"))
            })
        })
        self.gateway = GatewayConnection(
            configProvider: { (URL(string: "ws://127.0.0.1:49258")!, nil, nil) },
            sessionBox: WebSocketSessionBox(session: session))
    }

    func connect() async throws {
        _ = try await self.gateway.request(method: "health", params: nil, retryTransportFailures: false)
    }

    func sendRequested(id: String, systemAgent: Bool = false) async {
        let nowMs = Int(Date().timeIntervalSince1970 * 1000)
        let payload = AnyCodable([
            "id": id,
            "request": ["command": "echo safe"],
            "createdAtMs": nowMs,
            "expiresAtMs": nowMs + 60000,
        ])
        await self.sendEvent(
            name: systemAgent ? "openclaw.approval.requested" : "exec.approval.requested",
            payload: payload)
    }

    func pluginRequestedDelivery(
        id: String,
        sessionKey: String? = nil) async throws -> GatewayConnection.PushDelivery
    {
        let nowMs = Int(Date().timeIntervalSince1970 * 1000)
        var request: [String: Any] = [
            "title": "Send email?",
            "description": "Send a message through the configured mailbox.",
            "detail": "To: reviewer@example.com",
            "pluginId": "imap",
            "allowedDecisions": ["allow-once", "deny"],
        ]
        if let sessionKey {
            request["sessionKey"] = sessionKey
        }
        let event = EventFrame(
            type: "event",
            event: "plugin.approval.requested",
            payload: AnyCodable([
                "id": id,
                "request": request,
                "createdAtMs": nowMs,
                "expiresAtMs": nowMs + 60000,
            ]))
        return try #require(await self.gateway.makePushDelivery(.event(event)))
    }

    func pluginResolvedDelivery(id: String) async throws -> GatewayConnection.PushDelivery {
        let event = EventFrame(
            type: "event",
            event: "plugin.approval.resolved",
            payload: AnyCodable(["id": id]))
        return try #require(await self.gateway.makePushDelivery(.event(event)))
    }

    func sendResolved(id: String, systemAgent: Bool = false) async {
        await self.sendEvent(
            name: systemAgent ? "openclaw.approval.resolved" : "exec.approval.resolved",
            payload: AnyCodable(["id": id]))
    }

    func disconnect() async {
        await self.gateway._test_handleDisconnect(socketGeneration: 1)
    }

    func waitForSubscriber() async {
        await self.gateway._test_waitForSubscriber()
    }

    func resolvedThenRequestedDeliveries(id: String) async throws -> [GatewayConnection.PushDelivery] {
        let resolved = try #require(await self.gateway.makePushDelivery(.event(Self.resolvedEvent(id: id))))
        let requested = try #require(await self.gateway.makePushDelivery(.event(Self.requestedEvent(id: id))))
        return [resolved, requested]
    }

    private func sendEvent(name: String, payload: AnyCodable) async {
        await self.gateway._test_handlePush(
            .event(EventFrame(type: "event", event: name, payload: payload)),
            socketGeneration: 1)
    }

    private static func requestedEvent(id: String) -> EventFrame {
        let nowMs = Int(Date().timeIntervalSince1970 * 1000)
        return EventFrame(
            type: "event",
            event: "exec.approval.requested",
            payload: AnyCodable([
                "id": id,
                "request": ["command": "echo safe"],
                "createdAtMs": nowMs,
                "expiresAtMs": nowMs + 60000,
            ]))
    }

    private static func resolvedEvent(id: String) -> EventFrame {
        EventFrame(type: "event", event: "exec.approval.resolved", payload: AnyCodable(["id": id]))
    }
}

@MainActor
struct ExecApprovalsGatewayPrompterTests {
    @Test func `plugin approval immediately presents compact prompt and deduplicates until resolution`() async throws {
        var prompts: [(ExecApprovalPromptRequest, ApprovalPromptPresentation)] = []
        try await self.withPrompter(
            promptApproval: { request, presentation, _, _ in
                prompts.append((request, presentation))
                try? await Task.sleep(for: .seconds(10))
                return nil
            },
            { fixture, prompter in
                let id = "plugin:mail/东京 100%"
                let requested = try await fixture.pluginRequestedDelivery(
                    id: id,
                    sessionKey: "agent:main:dashboard:mail")
                prompter._testHandle(deliveries: [requested])
                try await TestWait.observed("plugin approval prompt") { prompts.count == 1 }
                #expect(prompts[0].1 == .plugin)
                #expect(prompts[0].0
                    .command ==
                    "Send email?\n\nSend a message through the configured mailbox.\n\nTo: reviewer@example.com")
                #expect(prompts[0].0.sessionKey == "agent:main:dashboard:mail")
                #expect(prompts[0].0.allowedDecisions == [.allowOnce, .deny])

                prompter._testHandle(deliveries: [requested])
                #expect(prompts.count == 1)

                let resolved = try await fixture.pluginResolvedDelivery(id: id)
                prompter._testHandle(deliveries: [resolved, requested])
                try await TestWait.observed("replacement plugin approval prompt") { prompts.count == 2 }
            })
    }

    @Test func `rendered inline approval owns the request without a second native prompt`() async throws {
        var presentations: [ApprovalPromptPresentation] = []
        try await self.withPrompter(
            hasVisibleInlineApproval: { $0 == "plugin:mail-inline" },
            promptApproval: { _, presentation, _, _ in
                presentations.append(presentation)
                return nil
            },
            { fixture, prompter in
                let requested = try await fixture.pluginRequestedDelivery(
                    id: "plugin:mail-inline",
                    sessionKey: "agent:main:dashboard:mail")
                prompter._testHandle(deliveries: [requested])

                await Task.yield()
                #expect(presentations.isEmpty)
            })
    }

    @Test func `visible chat owns plugin approval before the inline receipt arrives`() async throws {
        var presentations: [ApprovalPromptPresentation] = []
        try await self.withPrompter(
            hasVisibleChat: { true },
            promptApproval: { _, presentation, _, _ in
                presentations.append(presentation)
                return nil
            },
            { fixture, prompter in
                let requested = try await fixture.pluginRequestedDelivery(
                    id: "plugin:mail-visible-chat",
                    sessionKey: "agent:main:dashboard:mail")
                prompter._testHandle(deliveries: [requested])

                await Task.yield()
                #expect(presentations.isEmpty)
            })
    }

    @Test func `visible dashboard owns plugin approval before the inline receipt arrives`() async throws {
        var presentations: [ApprovalPromptPresentation] = []
        try await self.withPrompter(
            hasVisibleDashboard: { true },
            promptApproval: { _, presentation, _, _ in
                presentations.append(presentation)
                return nil
            },
            { fixture, prompter in
                let requested = try await fixture.pluginRequestedDelivery(
                    id: "plugin:mail-dashboard-inline",
                    sessionKey: "agent:main:dashboard:mail")
                prompter._testHandle(deliveries: [requested])

                await Task.yield()
                #expect(presentations.isEmpty)
            })
    }

    @Test func `plugin approval presents even when its session is not active and app is idle`() async throws {
        var presentations: [ApprovalPromptPresentation] = []
        try await self.withPrompter(
            promptApproval: { _, presentation, _, _ in
                presentations.append(presentation)
                return nil
            },
            { fixture, prompter in
                let previousMode = AppStateStore.shared.connectionMode
                AppStateStore.shared.connectionMode = .remote
                defer { AppStateStore.shared.connectionMode = previousMode }

                let requested = try await fixture.pluginRequestedDelivery(
                    id: "plugin:mail-idle",
                    sessionKey: "agent:main:dashboard:another-session")
                prompter._testHandle(deliveries: [requested])

                try await TestWait.observed("idle plugin approval prompt") { presentations == [.plugin] }
            })
    }

    @Test func `plugin decisions use plugin approval resolver`() {
        #expect(ExecApprovalsGatewayPrompter.resolutionMethod(for: .plugin) == "plugin.approval.resolve")
        #expect(ExecApprovalsGatewayPrompter.resolutionMethod(for: .exec) == "exec.approval.resolve")
        #expect(ExecApprovalsGatewayPrompter.resolutionMethod(for: .systemAgent) == "approval.resolve")
    }

    @Test func `session match prefers active session`() {
        let matches = ExecApprovalsGatewayPrompter.shouldPresent(
            mode: .remote,
            activeSession: " main ",
            requestSession: "main",
            lastInputSeconds: nil)
        #expect(matches)

        let mismatched = ExecApprovalsGatewayPrompter.shouldPresent(
            mode: .remote,
            activeSession: "other",
            requestSession: "main",
            lastInputSeconds: 0)
        #expect(!mismatched)
    }

    @Test func `session fallback uses recent activity`() {
        let recent = ExecApprovalsGatewayPrompter.shouldPresent(
            mode: .remote,
            activeSession: nil,
            requestSession: "main",
            lastInputSeconds: 10,
            thresholdSeconds: 120)
        #expect(recent)

        let stale = ExecApprovalsGatewayPrompter.shouldPresent(
            mode: .remote,
            activeSession: nil,
            requestSession: "main",
            lastInputSeconds: 200,
            thresholdSeconds: 120)
        #expect(!stale)
    }

    @Test func `remote gateway requests without presentable UI are left unresolved`() {
        let local = ExecApprovalsGatewayPrompter.shouldPresent(
            mode: .local,
            activeSession: nil,
            requestSession: nil,
            lastInputSeconds: 400)
        #expect(local)

        let remote = ExecApprovalsGatewayPrompter.shouldPresent(
            mode: .remote,
            activeSession: nil,
            requestSession: nil,
            lastInputSeconds: 400)
        #expect(!remote)
    }

    @Test func `external resolution cancels only the matching queued prompt`() async throws {
        try await self.withPrompter { fixture, _ in
            await fixture.sendRequested(id: "approval-a")
            await ExecApprovalsPromptPresenter.waitForPendingPromptCountForTesting(1)

            await fixture.sendResolved(id: "approval-a", systemAgent: true)
            await fixture.sendResolved(id: "approval-b")
            await fixture.sendRequested(id: "approval-barrier")
            await ExecApprovalsPromptPresenter.waitForPendingPromptCountForTesting(2)

            await fixture.sendResolved(id: "approval-barrier")
            await ExecApprovalsPromptPresenter.waitForPendingPromptCountForTesting(1)

            await fixture.sendResolved(id: "approval-a")
            await ExecApprovalsPromptPresenter.waitForPendingPromptCountForTesting(0)
        }
    }

    @Test func `visible chat without a rendered inline approval still presents the native fallback`() async throws {
        var presentations: [ApprovalPromptPresentation] = []
        try await self.withPrompter(
            activeSessionKey: { nil },
            promptApproval: { _, presentation, _, _ in
                presentations.append(presentation)
                return nil
            },
            { fixture, prompter in
                let requested = try await fixture.pluginRequestedDelivery(
                    id: "plugin:mail-chat-inline",
                    sessionKey: "agent:main:dashboard:mail")
                prompter._testHandle(deliveries: [requested])

                try await TestWait.observed("chat plugin approval fallback") {
                    presentations == [.plugin]
                }
            })
    }

    @Test func `connection retirement cancels its queued prompt`() async throws {
        try await self.withPrompter { fixture, _ in
            await fixture.sendRequested(id: "approval-a")
            await ExecApprovalsPromptPresenter.waitForPendingPromptCountForTesting(1)

            await fixture.disconnect()
            await ExecApprovalsPromptPresenter.waitForPendingPromptCountForTesting(0)
        }
    }

    @Test func `replacement survives stale task completion and stop cancels it`() async throws {
        try await self.withPrompter { fixture, prompter in
            await fixture.sendRequested(id: "approval-a")
            await ExecApprovalsPromptPresenter.waitForPendingPromptCountForTesting(1)

            let replacement = try await fixture.resolvedThenRequestedDeliveries(id: "approval-a")
            prompter._testHandle(deliveries: replacement)

            await fixture.sendResolved(id: "approval-a")
            await ExecApprovalsPromptPresenter.waitForPendingPromptCountForTesting(0)

            await fixture.sendRequested(id: "approval-a")
            await ExecApprovalsPromptPresenter.waitForPendingPromptCountForTesting(1)

            prompter.stop()
            await ExecApprovalsPromptPresenter.waitForPendingPromptCountForTesting(0)
        }
    }

    private func withPrompter(
        activeSessionKey: @escaping @MainActor () -> String? = { nil },
        hasVisibleDashboard: @escaping @MainActor () -> Bool = { false },
        hasVisibleChat: @escaping @MainActor () -> Bool = { false },
        hasVisibleInlineApproval: @escaping @MainActor (String) -> Bool = { _ in false },
        promptApproval: (@MainActor (
            ExecApprovalPromptRequest,
            ApprovalPromptPresentation,
            Int,
            @escaping @MainActor () -> Bool) async -> ExecApprovalDecision?)? = nil,
        _ body: (ApprovalPrompterGatewayFixture, ExecApprovalsGatewayPrompter) async throws -> Void) async throws
    {
        try await TestIsolation.withIsolatedState {
            let previousMode = AppStateStore.shared.connectionMode
            AppStateStore.shared.connectionMode = .local
            defer { AppStateStore.shared.connectionMode = previousMode }

            let reservation = try #require(ExecApprovalsPromptPresenter.reservePromptForTesting())
            let fixture = ApprovalPrompterGatewayFixture()
            let prompter = if let promptApproval {
                ExecApprovalsGatewayPrompter(
                    gateway: fixture.gateway,
                    activeSessionKey: activeSessionKey,
                    hasVisibleDashboard: hasVisibleDashboard,
                    hasVisibleChat: hasVisibleChat,
                    hasVisibleInlineApproval: hasVisibleInlineApproval,
                    awaitInlineApprovalPresentation: {},
                    promptApproval: promptApproval)
            } else {
                ExecApprovalsGatewayPrompter(
                    gateway: fixture.gateway,
                    activeSessionKey: activeSessionKey,
                    hasVisibleDashboard: hasVisibleDashboard,
                    hasVisibleChat: hasVisibleChat,
                    hasVisibleInlineApproval: hasVisibleInlineApproval,
                    awaitInlineApprovalPresentation: {})
            }
            try await fixture.connect()
            prompter.start()
            await fixture.waitForSubscriber()

            do {
                try await body(fixture, prompter)
            } catch {
                prompter.stop()
                await ExecApprovalsPromptPresenter.waitForPendingPromptCountForTesting(0)
                ExecApprovalsPromptPresenter.releasePromptForTesting(id: reservation)
                await fixture.gateway.shutdown()
                throw error
            }

            prompter.stop()
            await ExecApprovalsPromptPresenter.waitForPendingPromptCountForTesting(0)
            ExecApprovalsPromptPresenter.releasePromptForTesting(id: reservation)
            await fixture.gateway.shutdown()
        }
    }
}
