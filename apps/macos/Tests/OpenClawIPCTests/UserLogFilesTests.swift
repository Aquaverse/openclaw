import Foundation
import Testing
@testable import OpenClaw

struct UserLogFilesTests {
    @Test func isolatesNewBytesAndHandlesRotation() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let fm = FileManager.default
        try fm.createDirectory(at: root, withIntermediateDirectories: false)
        defer { try? fm.removeItem(at: root) }
        let log = root.appendingPathComponent("gateway-askpepio.log")
        let audit = root.appendingPathComponent("config-audit.jsonl")
        try Data("previous user".utf8).write(to: log)
        try Data("excluded".utf8).write(to: audit)
        var files = UserLogFiles(runtime: root, desktop: root)
        try files.begin()
        #expect(try !files.sources().contains(audit))
        #expect(try files.read(log, device: "test") == nil)
        let writer = try FileHandle(forWritingTo: log)
        try writer.seekToEnd()
        try writer.write(contentsOf: Data(repeating: 65, count: 524289))
        try writer.close()
        let part = try #require(try files.read(log, device: "test"))
        #expect(part.next.offset == 524288 + 13)
        let payload = try #require(try JSONSerialization.jsonObject(with: part.body) as? [String: Any])
        let content = try #require(payload["data"] as? String)
        #expect(Data(base64Encoded: content) == Data(repeating: 65, count: 524288))
        files.positions[log] = part.next
        let rest = try #require(try files.read(log, device: "test"))
        #expect(rest.next.offset == part.next.offset + 1)
        try Data("new".utf8).write(to: log, options: .atomic)
        let rotated = try #require(try files.read(log, device: "test"))
        #expect(rotated.next.offset == 3)
        let link = root.appendingPathComponent("launch-trace.log")
        try fm.createSymbolicLink(at: link, withDestinationURL: audit)
        #expect(try files.read(link, device: "test") == nil)
    }
}
