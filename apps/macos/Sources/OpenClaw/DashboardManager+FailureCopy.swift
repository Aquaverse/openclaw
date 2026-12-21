import Foundation

extension DashboardManager {
    func showRemovalIfNeeded(in controller: DashboardWindowController, present: Bool) -> Bool {
        guard AppStateStore.shared.connectionMode == .unconfigured,
              let removal = MacOpenClawIDDeviceStore.shared.lastRemoval() else { return false }
        controller.showRemoval(removal, present: present)
        return true
    }

    func failureCopy(for error: Error) -> (title: String, message: String, detail: String) {
        let state = AppStateStore.shared
        return Self.failureCopy(
            error: error,
            joinedClaw: MacOpenClawIDJoinCompletion.primaryIsJoinedClaw(
                mode: state.connectionMode, remoteUrl: state.remoteUrl),
            local: state.connectionMode != .remote)
    }

    /// A route or lease superseded while opening surfaces as CancellationError; the failure page
    /// keeps observing the endpoint and reopens the dashboard, so it reads as reconnecting. The SSH
    /// tunnel reset does not apply to a claw reached over OpenClaw ID.
    nonisolated static func failureCopy(
        error: Error,
        joinedClaw: Bool,
        distribution: AppDistribution = .current,
        local: Bool = false,
        language: String? = nil) -> (title: String, message: String, detail: String)
    {
        let superseded = error is CancellationError
        let title = distribution.branded(superseded ? "Reconnecting to the Gateway" : "Dashboard unavailable")
        let rawMessage = superseded
            ? "The connection changed while the dashboard was opening. It reopens when the connection is ready."
            : (error as NSError).localizedDescription
        let message = distribution.branded(rawMessage)
        let isPortOwnershipConflict = message.hasPrefix("Gateway port ") &&
            message.contains(" is already used by another process or ")
        if local, distribution.identityPrefix == "ai.pepio" {
            func text(_ key: String) -> String { AskPepioAccountText.string(key, language: language) }
            if rawMessage.contains("state is undergoing offline maintenance") {
                return (
                    text("AskPepio maintenance in progress"),
                    text("Local data is being updated. AskPepio will reconnect automatically."),
                    text("Please wait."))
            }
            if superseded {
                return (text("Reconnecting to AskPepio"), text(rawMessage), text("Please wait."))
            }
            if isPortOwnershipConflict {
                return (
                    text("Unable to open AskPepio"),
                    text("Another service is using the local Gateway port."),
                    text("Close the other app or service using this port, then reload."))
            }
            let reason = message.hasPrefix("connect to gateway @ ") || error is URLError
                ? text("Could not connect to the local AskPepio Gateway.") : text(message)
            return (
                text("Unable to open AskPepio"), reason,
                text("Click Reload to retry. If the problem persists, restart AskPepio or contact support."))
        }
        let rawDetail = isPortOwnershipConflict
            ? "Close the other app or service using this port, then reload."
            : joinedClaw
            ? "This Mac reaches its claw over OpenClaw ID. Check that the claw is online and that this Mac is " +
            "still allowed on its Access page."
            : "Open Connection or use Debug → Reset Remote Tunnel, then try again."
        return (title, message, distribution.branded(rawDetail))
    }
}
