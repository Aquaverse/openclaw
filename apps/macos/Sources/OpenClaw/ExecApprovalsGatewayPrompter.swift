import CoreGraphics
import Foundation
import OpenClawKit
import OpenClawProtocol
import OSLog

@MainActor
final class ExecApprovalsGatewayPrompter {
    static let shared = ExecApprovalsGatewayPrompter()

    private let logger = Logger(subsystem: "ai.openclaw", category: "exec-approvals.gateway")
    private let gateway: GatewayConnection
    private let openPluginApproval: @MainActor (String) -> Void
    private var task: Task<Void, Never>?
    private var promptTasks: [PromptKey: PromptTask] = [:]
    private var pluginApprovalPages: Set<PromptKey> = []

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
        openPluginApproval: @escaping @MainActor (String) -> Void = { path in
            Task { await DashboardManager.shared.show(atPath: path, target: .primary) }
        })
    {
        self.gateway = gateway
        self.openPluginApproval = openPluginApproval
    }

    struct GatewayApprovalRequest: Codable {
        var id: String
        var request: ExecApprovalPromptRequest
        var createdAtMs: Int
        var expiresAtMs: Int
    }

    private struct GatewayPluginApprovalRequest: Decodable {
        struct Request: Decodable {
            var sessionKey: String?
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
            if kind == .plugin {
                self.pluginApprovalPages.remove(key)
                return
            }
            // The Gateway echoes our own successful resolution before its RPC response.
            // Dismiss pending UI, but let an in-flight decision observe that response.
            self.cancelPrompt(key, ifPresentingOnly: true)
            return
        }

        do {
            if kind == .plugin {
                let request = try GatewayPayloadDecoding.decode(payload, as: GatewayPluginApprovalRequest.self)
                // Plugin approvals have their own review page. Once the Gateway routes one to
                // this authorized client, present it even when the dashboard is not represented
                // by WebChatManager or the Mac has been idle. The old activity/session gate was
                // for inline exec prompts and silently dropped email approvals after two minutes.
                guard request.expiresAtMs > Int(Date().timeIntervalSince1970 * 1000) else { return }
                let key = PromptKey(id: request.id, kind: kind, serverLease: delivery.serverLease)
                guard self.pluginApprovalPages.insert(key).inserted else { return }
                self.openPluginApproval(Self.pluginApprovalPath(id: request.id))
                return
            }
            let request = try GatewayPayloadDecoding.decode(payload, as: GatewayApprovalRequest.self)
            // The Gateway emitted this event because its own policy requires a
            // decision. If this Mac cannot present UI, leave the request
            // unresolved so the Gateway applies its current timeout fallback.
            guard self.shouldPresent(request: request) else { return }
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
            let nowMs = Int(Date().timeIntervalSince1970 * 1000)
            let (remainingMs, overflow) = request.expiresAtMs.subtractingReportingOverflow(nowMs)
            guard !overflow, remainingMs > 0 else { return }
            guard let decision = await ExecApprovalsPromptPresenter.prompt(
                request.request,
                timeoutMs: remainingMs,
                isStillEligible: { self.shouldPresent(request: request) })
            else {
                return
            }
            guard gateway.serverLeaseMatchesCurrentState(key.serverLease) else {
                self.logger.info("exec approval decision discarded after the Gateway connection changed")
                return
            }
            var params = ["id": AnyCodable(request.id), "decision": AnyCodable(decision.rawValue)]
            if kind == .systemAgent { params["kind"] = AnyCodable("system-agent") }
            let method: GatewayConnection.Method = kind == .systemAgent ? .approvalResolve : .execApprovalResolve
            hasLocalDecision = true
            self.markResolving(key: key, token: token)
            _ = try await gateway.request(
                method: method.rawValue,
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
        self.pluginApprovalPages = self.pluginApprovalPages.filter { $0.serverLease != serverLease }
    }

    private func cancelAllPrompts() {
        let tasks = self.promptTasks.values.map(\.task)
        self.promptTasks.removeAll()
        for task in tasks {
            task.cancel()
        }
        self.pluginApprovalPages.removeAll()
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

    private func shouldPresent(request: GatewayApprovalRequest) -> Bool {
        self.shouldPresent(requestSession: request.request.sessionKey)
    }

    private func shouldPresent(requestSession: String?) -> Bool {
        let mode = AppStateStore.shared.connectionMode
        let activeSession = WebChatManager.shared.activeSessionKey
        return Self.shouldPresent(
            mode: mode,
            activeSession: activeSession,
            requestSession: requestSession,
            lastInputSeconds: Self.lastInputSeconds(),
            thresholdSeconds: 120)
    }

    static func pluginApprovalPath(id: String) -> String {
        let unreserved = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-._~"))
        let encoded = id.addingPercentEncoding(withAllowedCharacters: unreserved) ?? ""
        return "/approve/\(encoded)"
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
