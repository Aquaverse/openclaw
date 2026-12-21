// Run with "swift scripts/check-mac-palette-ax.swift" from an AX-enabled terminal.
// Read only. With the palette initially closed, click Search, type a test word,
// press Tab twice, close with Escape, then open with Cmd-K. No text is captured.
import AppKit
import ApplicationServices

func fail(_ reason: String) -> Never {
    FileHandle.standardError.write(Data((reason + "\n").utf8))
    exit(1)
}

func attribute(_ node: AXUIElement, _ key: String) -> CFTypeRef? {
    var result: CFTypeRef?
    AXUIElementCopyAttributeValue(node, key as CFString, &result)
    return result
}

func palette(_ node: AXUIElement) -> [AXUIElement]? {
    let children = attribute(node, kAXChildrenAttribute) as? [AXUIElement] ?? []
    if attribute(node, kAXRoleAttribute) as? String == kAXTabGroupRole, children.count == 2 {
        let labels = children.map { tab in
            (attribute(tab, kAXTitleAttribute) as? String) ??
                (attribute(tab, kAXDescriptionAttribute) as? String) ?? ""
        }
        if labels == ["搜索", "撰写"] || labels == ["Search", "Compose"] {
            return children
        }
    }
    for child in children {
        if let tabs = palette(child) { return tabs }
    }
    return nil
}

guard AXIsProcessTrusted() else { fail("Terminal needs macOS Accessibility permission.") }
let apps = NSRunningApplication.runningApplications(withBundleIdentifier: "ai.pepio.mac")
guard apps.count == 1, let app = apps.first else { fail("Expected one running AskPepio app.") }
let root = AXUIElementCreateApplication(app.processIdentifier)
let steps = ["Click Search", "Type a word and press Tab", "Press Tab again", "Press Escape", "Press Cmd-K"]
for (index, expected) in [[0], [1], [0], [], [0]].enumerated() {
    print(steps[index])
    let deadline = Date().addingTimeInterval(30)
    var stable = 0
    while stable < 2 {
        guard Date() < deadline else { fail("Timed out waiting for the expected palette state.") }
        Thread.sleep(forTimeInterval: 0.2)
        guard let windows = attribute(root, kAXWindowsAttribute) as? [AXUIElement],
              let window = windows.first else {
            stable = 0
            continue
        }
        let tabs = palette(window)
        let selected = (tabs ?? []).indices.filter { i in
            guard let tabs else { return false }
            return attribute(tabs[i], kAXSelectedAttribute) as? Bool == true
        }
        if tabs != nil && selected.count != 1 {
            fail("Expected a single selected mode, found \(selected.count).")
        }
        stable = selected == expected ? stable + 1 : 0
    }
}
print("PASS: Search → Compose → Search → closed → Search")
