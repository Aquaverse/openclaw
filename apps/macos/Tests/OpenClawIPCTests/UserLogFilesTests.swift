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
        #expect(!files.sources().contains(audit))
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

    @Test func startsAtTodayAndHoldsTheSharedAccountBoundary() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let fm = FileManager.default
        try fm.createDirectory(at: root, withIntermediateDirectories: false)
        defer { try? fm.removeItem(at: root) }
        let formatter = DateFormatter()
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyy-MM-dd"
        let day = formatter.string(from: Date())
        let today = root.appendingPathComponent("askpepio-\(day).log")
        let old = root.appendingPathComponent("askpepio-2001-01-01.log")
        let shared = root.appendingPathComponent("gateway-askpepio.log")
        try Data("old".utf8).write(to: old)
        try Data("other account".utf8).write(to: shared)
        try Data("already failed".utf8).write(to: today)
        var files = UserLogFiles(runtime: root, desktop: root)
        try files.begin()
        #expect(!files.sources().contains(old))
        #expect(try files.read(today, device: "test") != nil)
        #expect(try files.read(shared, device: "test") == nil)
    }

    private func append(_ text: String, to url: URL) throws {
        let writer = try FileHandle(forWritingTo: url)
        defer { try? writer.close() }
        try writer.seekToEnd()
        try writer.write(contentsOf: Data(text.utf8))
    }

    private func text(_ part: UserLogFiles.Part) throws -> String {
        let json = try #require(try JSONSerialization.jsonObject(with: part.body) as? [String: Any])
        let encoded = try #require(json["data"] as? String)
        return String(decoding: try #require(Data(base64Encoded: encoded)), as: UTF8.self)
    }

    @Test func pauseReopenAndRetryWhileLogGrows() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: root) }
        let user = UUID()
        let midnight = Calendar.current.startOfDay(for: Date())
        let stamp = UserLogFiles.day(midnight) + "T11:00:00.001"
        let url = root.appendingPathComponent("gateway-askpepio.log")
        try Data("\(stamp) private\n".utf8).write(to: url)
        var files = UserLogFiles(runtime: root, desktop: root)
        try files.begin()
        var state = UserLogFiles.Checkpoint(owner: user, floor: files.offsets, confirmed: [:])
        try self.append("\(stamp) first\n", to: url)
        try files.prepareBackfill(since: midnight)
        let first = try #require(try files.read(url, device: "test"))
        #expect(try self.text(first) == "\(stamp) first\n")
        state.confirmed[url.lastPathComponent] = first.next
        state.preparedDay = UserLogFiles.day(midnight)
        state.enable(at: midnight)
        #expect(state.backfill == nil)
        let disk = try PropertyListEncoder().encode(state)
        var resumed = UserLogFiles(runtime: root, desktop: root)
        try self.append("\(stamp) second\n", to: url)
        resumed.resume(try PropertyListDecoder().decode(UserLogFiles.Checkpoint.self, from: disk), user: user)
        let batch = try #require(try resumed.batch()[url])
        let second = try #require(try resumed.read(url, device: "test"))
        #expect(try self.text(second) == "\(stamp) second\n")
        try self.append("\(stamp) third\n", to: url)
        let frozen = try #require(try resumed.read(url, device: "test", through: batch))
        #expect(try self.text(frozen) == self.text(second))
        let retry = try #require(try resumed.read(url, device: "test", pending: second.next))
        #expect(try self.text(retry) == self.text(second))
        resumed.positions[url] = retry.next
        #expect(try self.text(#require(try resumed.read(url, device: "test"))) == "\(stamp) third\n")
        try resumed.skipExisting()
        #expect(try resumed.read(url, device: "test") == nil)
        var switched = UserLogFiles(runtime: root, desktop: root)
        try switched.begin()
        switched.resume(state, user: UUID())
        #expect(try switched.read(url, device: "test") == nil)
        state.resetShared(to: switched)
        resumed.resume(state, user: user)
        #expect(try resumed.read(url, device: "test") == nil)
    }

    @Test func localMidnightUTCAndProfileNames() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: root) }
        var files = UserLogFiles(runtime: root, desktop: root, profileName: "ap-ab-cd")
        let midnight = Calendar.current.startOfDay(for: Date())
        let day = UserLogFiles.day(midnight)
        let daily = root.appendingPathComponent("openclaw-ap--ab--cd-\(day).log")
        try Data("runtime".utf8).write(to: daily)
        try files.begin()
        let restart = root.appendingPathComponent("gateway-restart.log")
        let formatter = ISO8601DateFormatter()
        let previous = "[\(formatter.string(from: midnight.addingTimeInterval(-1)))] old\n"
        let current = "[\(formatter.string(from: midnight))] new\n"
        try Data((previous + current).utf8).write(to: restart)
        let launch = root.appendingPathComponent("launch-trace.log")
        let first = String(repeating: "x", count: 131066) + "\n"
        let entry = day + "T00:00:00.000 launch\n"
        try Data((first + entry).utf8).write(to: launch)
        try files.prepareBackfill(since: midnight)
        #expect(files.sources().contains(daily))
        let part = try #require(try files.read(daily, device: "test"))
        let json = try #require(try JSONSerialization.jsonObject(with: part.body) as? [String: Any])
        #expect(json["source"] as? String == "askpepio-\(day).log")
        let trace = try #require(try files.read(launch, device: "test"))
        let reboot = try #require(try files.read(restart, device: "test"))
        #expect(try self.text(trace) == entry)
        #expect(try self.text(reboot) == current)
    }
}
