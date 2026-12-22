import AppKit
import WebKit

enum DashboardZoom {
    static func scale(key: String, current: CGFloat) -> CGFloat? {
        switch key {
        case "=", "+": min(3, ((current * 10).rounded() + 1) / 10)
        case "-": max(0.5, ((current * 10).rounded() - 1) / 10)
        case "0": 1
        default: nil
        }
    }
}

extension DashboardWindowController {
    func handleDashboardShortcut(_ event: NSEvent) -> Bool {
        let flags = event.modifierFlags.intersection([.command, .control, .option, .shift])
        guard let key = event.characters?.lowercased() else { return false }
        if flags == .command, key == "w" {
            self.closeFocusedPanelOrWindow()
            return true
        }
        guard flags == .command || (flags == [.command, .shift] && key == "+"),
              let scale = DashboardZoom.scale(key: key, current: self.webView.pageZoom)
        else { return false }
        self.webView.pageZoom = scale
        self.publishNativeTitlebarInset()
        return true
    }
}
