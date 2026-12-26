import SwiftUI

@MainActor
struct DashboardGatewayCommands: Commands {
    var body: some Commands {
        CommandMenu(AskPepioAccountText.menuTitle("Gateways")) {
            Button(AskPepioAccountText.menuTitle("Manage Gateways…")) {
                AppNavigationActions.openConnection(tab: .gateways)
            }
        }
    }
}
