import Foundation
import Testing
@testable import OpenClaw

struct AskPepioAccountRestartTests {
    @Test func browserLogoutRequiresFreshLoginBeforeRestoringTheWorkspace() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let user = UUID()
        try DesktopAccount.unlockManagedModel(in: directory, user: user, email: "a@example.org")
        try Data("https://models.invalid".utf8).write(to: directory.appendingPathComponent("sign-in-required"))
        try FileManager.default.removeItem(at: directory.appendingPathComponent("browser-owner"))
        #expect(throws: DesktopAccount.Failure.self) {
            try DesktopAccount.unlockManagedModel(in: directory, user: user, email: "a@example.org", freshLogin: false)
        }
        #expect(DesktopAccount.requiresSignIn(in: directory))
        #expect(!FileManager.default.fileExists(atPath: directory.appendingPathComponent("browser-owner").path))
        try DesktopAccount.unlockManagedModel(in: directory, user: user, email: "a@example.org")
        #expect(!DesktopAccount.requiresSignIn(in: directory))
    }

    @Test func restartPreservesBrowserGrantUntilSignOutOrSwitch() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let record = directory.appendingPathComponent("browser-owner")
        let a = UUID()
        let b = UUID()
        try DesktopAccount.unlockManagedModel(in: directory, user: a, email: "a@example.org")
        let first = try String(contentsOf: record, encoding: .utf8)
        try DesktopAccount.unlockManagedModel(in: directory, user: a, email: "a@example.org")
        #expect(try String(contentsOf: record, encoding: .utf8) == first)

        // Explicit sign-out removes the record before it stops the Gateway.
        try FileManager.default.removeItem(at: record)
        try DesktopAccount.unlockManagedModel(in: directory, user: a, email: "a@example.org")
        let second = try String(contentsOf: record, encoding: .utf8)
        #expect(second != first)
        try DesktopAccount.unlockManagedModel(in: directory, user: b, email: "b@example.org")
        let other = try String(contentsOf: record, encoding: .utf8)
        #expect(other.hasPrefix(b.uuidString.lowercased() + "\n"))
        #expect(other.components(separatedBy: "\n")[1] != second.components(separatedBy: "\n")[1])
        #expect(other.hasSuffix("\nb@example.org"))
    }
}
