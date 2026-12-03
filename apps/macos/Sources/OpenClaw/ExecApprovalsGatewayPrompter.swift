import CoreGraphics
import Foundation
import OpenClawChatUI
import OpenClawKit
import OpenClawProtocol
import OSLog

@MainActor
final class ExecApprovalsGatewayPrompter {
    static let shared = ExecApprovalsGatewayPrompter()

    private let logger = Logger(subsystem: "ai.openclaw", category: "exec-approvals.gateway")
    private let gateway: GatewayConnection
    private let activeSessionKey: @MainActor () -> String?
    private let hasVisibleDashboard: @MainActor () -> Bool
    private let hasVisibleChat: @MainActor () -> Bool
    private let hasVisibleInlineApproval: @MainActor (String) -> Bool
    private let awaitInlineApprovalPresentation: @MainActor () async -> Void
    private let promptApproval: @MainActor (
        ExecApprovalPromptRequest,
        ApprovalPromptPresentation,
        Int,
        @escaping @MainActor () -> Bool) async -> ExecApprovalDecision?
    private var task: Task<Void, Never>?
    private var promptTasks: [PromptKey: PromptTask] = [:]

    private struct PromptKey: Hashable {
        let id: String
        let kind: ExecApprovalQueueItem.ApprovalKind
        let serverLease: GatewayConnection.ServerLease
    }

    private struct PromptTask {
        let token: UUID
        let task: Task<Void, Never>
        var phase: PromptPhase
    }

    private enum PromptPhase {
        case presenting
        case resolving
    }

    init(
        gateway: GatewayConnection = .shared,
        activeSessionKey: @escaping @MainActor () -> String? = { WebChatManager.shared.activeSessionKey },
        hasVisibleDashboard: @escaping @MainActor () -> Bool = { DashboardManager.shared.hasVisibleWindows },
        hasVisibleChat: @escaping @MainActor () -> Bool = { WebChatManager.shared.hasVisibleWindows },
        hasVisibleInlineApproval: @escaping @MainActor (String) -> Bool = {
            WebChatManager.shared.hasVisibleInlineApproval(id: $0)
        },
        awaitInlineApprovalPresentation: @escaping @MainActor () async -> Void = {
            try? await Task.sleep(for: .milliseconds(750))
        },
        promptApproval: @escaping @MainActor (
            ExecApprovalPromptRequest,
            ApprovalPromptPresentation,
            Int,
            @escaping @MainActor () -> Bool) async
            -> ExecApprovalDecision? = { request, presentation, timeoutMs, isStillEligible in
                await ExecApprovalsPromptPresenter.prompt(
                    request,
                    presentation: presentation,
                    timeoutMs: timeoutMs,
                    isStillEligible: isStillEligible)
            })
    {
        self.gateway = gateway
        self.activeSessionKey = activeSessionKey
        self.hasVisibleDashboard = hasVisibleDashboard
        self.hasVisibleChat = hasVisibleChat
        self.hasVisibleInlineApproval = hasVisibleInlineApproval
        self.awaitInlineApprovalPresentation = awaitInlineApprovalPresentation
        self.promptApproval = promptApproval
    }

    struct GatewayApprovalRequest: Codable {
        var id: String
        var request: ExecApprovalPromptRequest
        var createdAtMs: Int
        var expiresAtMs: Int
    }

    private struct GatewayPluginApprovalRequest: Decodable {
        struct Request: Decodable {
            var title: String
            var description: String?
            var detail: String?
            var severity: String?
            var pluginId: String?
            var sessionKey: String?
            var agentId: String?
            var allowedDecisions: [String]?
        }

        var id: String
        var request: Request
        var createdAtMs: Int
        var expiresAtMs: Int
    }

    func start() {
        let gateway = self.gateway
        SimpleTaskSupport.start(task: &self.task) { @MainActor [weak self, gateway] in
            await GatewayPushSubscription.consume(connection: gateway, bufferingNewest: 200) { [weak self] delivery in
                self?.handle(delivery: delivery)
            }
        }
    }

    func stop() {
        SimpleTaskSupport.stop(task: &self.task)
        self.cancelAllPrompts()
    }

    private func handle(delivery: GatewayConnection.PushDelivery) {
        guard let push = delivery.push else {
            self.cancelPrompts(serverLease: delivery.serverLease)
            return
        }
        guard delivery.isCurrent, case let .event(evt) = push, let payload = evt.payload else { return }
        let kind: ExecApprovalQueueItem.ApprovalKind
        switch evt.event {
        case "exec.approval.requested", "exec.approval.resolved":
            kind = .exec
        case "plugin.approval.requested", "plugin.approval.resolved":
            kind = .plugin
        case "openclaw.approval.requested", "openclaw.approval.resolved":
            kind = .systemAgent
        default:
            return
        }

        if evt.event.hasSuffix(".resolved") {
            guard let resolved = try? GatewayPayloadDecoding.decode(payload, as: ResolvedApproval.self) else {
                return
            }
            let key = PromptKey(id: resolved.id, kind: kind, serverLease: delivery.serverLease)
            // The Gateway echoes our own successful resolution before its RPC response.
            // Dismiss pending UI, but let an in-flight decision observe that response.
            self.cancelPrompt(key, ifPresentingOnly: true)
            return
        }

        do {
            let request = kind == .plugin
                ? try Self.promptRequest(from: GatewayPayloadDecoding.decode(
                    payload,
                    as: GatewayPluginApprovalRequest.self))
                : try GatewayPayloadDecoding.decode(payload, as: GatewayApprovalRequest.self)
            // The Gateway emitted this event because its own policy requires a
            // decision. If this Mac cannot present UI, leave the request
            // unresolved so the Gateway applies its current timeout fallback.
            // Either main window can show the conversation's original approval.
            // Decide before scheduling a fallback, even if the card has yet to render.
            guard self.shouldPresent(request: request, kind: kind) else {
                if kind == .plugin {
                    self.logger.debug("plugin approval uses in-app presentation")
                }
                return
            }
            let nowMs = Int(Date().timeIntervalSince1970 * 1000)
            let (remainingMs, overflow) = request.expiresAtMs.subtractingReportingOverflow(nowMs)
            guard !overflow, remainingMs > 0 else { return }
            let key = PromptKey(id: request.id, kind: kind, serverLease: delivery.serverLease)
            guard self.promptTasks[key] == nil else { return }
            let token = UUID()
            let gateway = self.gateway
            let task = Task { [weak self, gateway] in
                guard let self else { return }
                defer { self.finishPrompt(key: key, token: token) }
                await self.present(
                    request: request,
                    kind: kind,
                    key: key,
                    token: token,
                    gateway: gateway)
            }
            self.promptTasks[key] = PromptTask(token: token, task: task, phase: .presenting)
        } catch {
            self.logger.error("approval handling failed \(error.localizedDescription, privacy: .public)")
        }
    }

    private func present(
        request: GatewayApprovalRequest,
        kind: ExecApprovalQueueItem.ApprovalKind,
        key: PromptKey,
        token: UUID,
        gateway: GatewayConnection) async
    {
        var hasLocalDecision = false
        do {
            if kind == .plugin {
                await self.awaitInlineApprovalPresentation()
                try Task.checkCancellation()
                guard self.shouldPresent(request: request, kind: kind) else { return }
            }
            let nowMs = Int(Date().timeIntervalSince1970 * 1000)
            let (remainingMs, overflow) = request.expiresAtMs.subtractingReportingOverflow(nowMs)
            guard !overflow, remainingMs > 0 else { return }
            guard let decision = await self.promptApproval(
                request.request,
                kind == .plugin ? .plugin : .command,
                remainingMs,
                { self.shouldPresent(request: request, kind: kind) })
            else {
                return
            }
            guard gateway.serverLeaseMatchesCurrentState(key.serverLease) else {
                self.logger.info("exec approval decision discarded after the Gateway connection changed")
                return
            }
            var params = ["id": AnyCodable(request.id), "decision": AnyCodable(decision.rawValue)]
            if kind == .systemAgent { params["kind"] = AnyCodable("system-agent") }
            let method = Self.resolutionMethod(for: kind)
            hasLocalDecision = true
            self.markResolving(key: key, token: token)
            _ = try await gateway.request(
                method: method,
                params: params,
                timeoutMs: 10000,
                ifCurrentServerLease: key.serverLease)
        } catch is CancellationError {
            // Cancellation before a local decision means another owner won. Once the user
            // decides, retain a diagnostic if ownership changes before the RPC completes.
            if hasLocalDecision {
                self.logger.info("exec approval decision discarded after approval ownership changed")
            }
        } catch {
            self.logger.error("exec approval handling failed \(error.localizedDescription, privacy: .public)")
        }
    }

    private func cancelPrompt(_ key: PromptKey, ifPresentingOnly: Bool = false) {
        guard let promptTask = self.promptTasks[key], !ifPresentingOnly || promptTask.phase == .presenting else {
            return
        }
        self.promptTasks.removeValue(forKey: key)
        promptTask.task.cancel()
    }

    private func cancelPrompts(serverLease: GatewayConnection.ServerLease) {
        let keys = self.promptTasks.keys.filter { $0.serverLease == serverLease }
        for key in keys {
            self.cancelPrompt(key)
        }
    }

    private func cancelAllPrompts() {
        let tasks = self.promptTasks.values.map(\.task)
        self.promptTasks.removeAll()
        for task in tasks {
            task.cancel()
        }
    }

    private func finishPrompt(key: PromptKey, token: UUID) {
        guard self.promptTasks[key]?.token == token else { return }
        self.promptTasks.removeValue(forKey: key)
    }

    private func markResolving(key: PromptKey, token: UUID) {
        guard self.promptTasks[key]?.token == token else { return }
        self.promptTasks[key]?.phase = .resolving
    }

    private struct ResolvedApproval: Decodable {
        let id: String
    }

    private static func promptRequest(from approval: GatewayPluginApprovalRequest) -> GatewayApprovalRequest {
        let text = [approval.request.title, approval.request.description, approval.request.detail]
            .compactMap { value in
                let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                return trimmed.isEmpty ? nil : trimmed
            }
            .joined(separator: "\n\n")
        let decodedDecisions = approval.request.allowedDecisions?
            .compactMap(ExecApprovalDecision.init(rawValue:)) ?? []
        let decisions: [ExecApprovalDecision] = decodedDecisions.isEmpty
            ? [.allowOnce, .deny]
            : decodedDecisions
        return GatewayApprovalRequest(
            id: approval.id,
            request: ExecApprovalPromptRequest(
                command: text,
                cwd: nil,
                host: nil,
                security: approval.request.severity,
                ask: nil,
                agentId: approval.request.agentId ?? approval.request.pluginId,
                resolvedPath: nil,
                sessionKey: approval.request.sessionKey,
                allowedDecisions: decisions),
            createdAtMs: approval.createdAtMs,
            expiresAtMs: approval.expiresAtMs)
    }

    static func resolutionMethod(for kind: ExecApprovalQueueItem.ApprovalKind) -> String {
        switch kind {
        case .exec: GatewayConnection.Method.execApprovalResolve.rawValue
        case .plugin: "plugin.approval.resolve"
        case .systemAgent: GatewayConnection.Method.approvalResolve.rawValue
        }
    }

    private func shouldPresent(
        request: GatewayApprovalRequest,
        kind: ExecApprovalQueueItem.ApprovalKind) -> Bool
    {
        if kind == .plugin {
            return !self.hasVisibleDashboard() &&
                !self.hasVisibleChat() &&
                !self.hasVisibleInlineApproval(request.id)
        }
        return self.shouldPresent(requestSession: request.request.sessionKey)
    }

    private func shouldPresent(requestSession: String?) -> Bool {
        let mode = AppStateStore.shared.connectionMode
        let activeSession = self.activeSessionKey()
        return Self.shouldPresent(
            mode: mode,
            activeSession: activeSession,
            requestSession: requestSession,
            lastInputSeconds: Self.lastInputSeconds(),
            thresholdSeconds: 120)
    }

    static func shouldPresent(
        mode: AppState.ConnectionMode,
        activeSession: String?,
        requestSession: String?,
        lastInputSeconds: Int?,
        thresholdSeconds: Int = 120) -> Bool
    {
        let active = activeSession?.nonEmpty
        let requested = requestSession?.nonEmpty
        let recentlyActive = lastInputSeconds.map { $0 <= thresholdSeconds } ?? (mode == .local)

        if let requested {
            return active.map { $0 == requested } ?? recentlyActive
        }
        return active != nil || mode == .local
    }

    private static func lastInputSeconds() -> Int? {
        let anyEvent = CGEventType(rawValue: UInt32.max) ?? .null
        let seconds = CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: anyEvent)
        if seconds.isNaN || seconds.isInfinite || seconds < 0 {
            return nil
        }
        return Int(seconds.rounded())
    }
}

#if DEBUG
extension ExecApprovalsGatewayPrompter {
    func _testHandle(deliveries: [GatewayConnection.PushDelivery]) {
        for delivery in deliveries {
            self.handle(delivery: delivery)
        }
    }
}
#endif
