import CryptoKit
import Foundation
import Testing
@testable import OpenClaw

struct UserLogFilesTests {
    @Test func removesPrivateContentBeforeEncodingAndPreservesSourceBoundaries() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: root) }
        let file = root.appendingPathComponent("gateway-askpepio.log")
        let input = """
        {"time":"2026-12-31T12:30:00.123+08:00","1":"Bearer sample-auth elapsedMs=352","_meta":{"logLevelName":"WARN","path":"/Users/example"},"access_token":"sample-private"}
        https://example.invalid/?key=sample-private alex@example.invalid 中文业务正文
        -----BEGIN PRIVATE KEY-----
        sample-opaque
        -----END PRIVATE KEY-----
        Cookie: session=sample-cookie
        """ + "\n"
        try Data(input.utf8).write(to: file)
        let files = UserLogFiles(runtime: root, desktop: root)
        let part = try #require(try files.read(file, device: "test"))
        let output = try self.text(part)
        #expect(!output.contains("sample"))
        #expect(!output.contains("example"))
        #expect(!output.contains("业务"))
        #expect(output.contains("elapsedMs=352"))
        #expect(output.contains("WARN"))
        #expect(output.contains("2026-12-31T12:30:00.123+08:00"))
        #expect(output.utf8.count == input.utf8.count)
        #expect(output.utf8.filter { $0 == 10 }.count == 6)
        #expect(try files.read(file, device: "test", pending: part.next)?.body == part.body)
        #expect(try Data(contentsOf: file) == Data(input.utf8))
    }

    @Test func defaultsOnOnlyForUnconfiguredAccounts() throws {
        let suite = UUID().uuidString
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let user = UUID()
        let preference = UserLogPreference(user: user, defaults: defaults)
        #expect(preference.enabled)
        #expect(!preference.isConfigured)

        // Existing settings and the disable/delete choice survive a relaunch.
        let legacyKey = "AskPepio.userLogs.\(user.uuidString)"
        defaults.set(true, forKey: legacyKey)
        #expect(preference.isConfigured)
        #expect(preference.enabled)
        preference.enabled = false
        #expect(!UserLogPreference(user: user, defaults: defaults).enabled)
        #expect(UserLogPreference(user: UUID(), defaults: defaults).enabled)
        #expect(defaults.object(forKey: legacyKey) as? Bool == false)
    }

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
        try writer.write(contentsOf: Data(repeating: 65, count: 524289) + Data([10]))
        try writer.close()
        let part = try #require(try files.read(log, device: "test"))
        #expect(part.next.offset == 524288 + 13)
        let payload = try #require(try JSONSerialization.jsonObject(with: part.body) as? [String: Any])
        let content = try #require(payload["data"] as? String)
        #expect(Data(base64Encoded: content) == Data(repeating: 32, count: 524288))
        files.positions[log] = part.next
        let rest = try #require(try files.read(log, device: "test"))
        #expect(rest.next.offset == part.next.offset + 2)
        try Data("new\n".utf8).write(to: log, options: .atomic)
        let rotated = try #require(try files.read(log, device: "test"))
        #expect(rotated.next.offset == 4)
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
        try Data("already failed\n".utf8).write(to: today)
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

    @Test func oldPendingFramesCannotBlockRedactedProgress() {
        let old = UserLogFiles.Position(inode: 1, offset: 128, stream: UUID())
        let safe = UserLogFiles.Position(inode: 2, offset: 256, stream: UUID(), projected: true)
        var state = UserLogFiles.Checkpoint(owner: UUID(), floor: [:], confirmed: [:], pending: ["old": old, "safe": safe])
        #expect(state.retireRawPending() == 1)
        #expect(state.retireRawPending() == 0)
        #expect(state.confirmed["old"]?.offset == 128)
        #expect(state.confirmed["old"]?.stream == nil)
        #expect(state.pending["safe"]?.stream == safe.stream)
    }

    private func matches(_ part: UserLogFiles.Part, source: String) throws -> Bool {
        let raw = Data(source.utf8)
        let uploaded = try self.text(part)
        return part.next.anchor == Data(SHA256.hash(data: raw.suffix(64))) &&
            raw.count == uploaded.utf8.count && Data(uploaded.utf8) == UserLogPrivacy.project(raw, continuing: false)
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
        #expect(try self.matches(first, source: "\(stamp) first\n"))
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
        #expect(try self.matches(second, source: "\(stamp) second\n"))
        try self.append("\(stamp) third\n", to: url)
        let frozen = try #require(try resumed.read(url, device: "test", through: batch))
        #expect(try self.text(frozen) == self.text(second))
        let retry = try #require(try resumed.read(url, device: "test", pending: second.next))
        #expect(try self.text(retry) == self.text(second))
        resumed.positions[url] = retry.next
        #expect(try self.matches(#require(try resumed.read(url, device: "test")), source: "\(stamp) third\n"))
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
        try Data("runtime\n".utf8).write(to: daily)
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
        #expect(try self.matches(trace, source: entry))
        #expect(try self.matches(reboot, source: current))
        #expect(reboot.next.day == day)

        formatter.formatOptions.insert(.withFractionalSeconds)
        let before = "[\(formatter.string(from: midnight.addingTimeInterval(-0.5)))] previous\n"
        try Data((before + current).utf8).write(to: restart)
        files.positions[restart] = nil
        let firstDay = try #require(try files.read(restart, device: "test"))
        #expect(firstDay.next.day == UserLogFiles.day(midnight.addingTimeInterval(-1)))
        #expect(try self.matches(firstDay, source: before))
        #expect(try files.read(restart, device: "test", pending: firstDay.next)?.body == firstDay.body)
        files.positions[restart] = firstDay.next
        let secondDay = try #require(try files.read(restart, device: "test"))
        #expect(secondDay.next.day == day)
        #expect(try self.matches(secondDay, source: current))
    }

    @Test func wholeLinesAcrossSizeLimitMidnightAndRetries() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: root) }
        let url = root.appendingPathComponent("gateway-askpepio.log")
        let first = String(repeating: "a", count: 524285) + "\r\n"
        let second = "中文\n"
        try Data((first + second + "incomplete").utf8).write(to: url)
        var files = UserLogFiles(runtime: root, desktop: root)
        let part = try #require(try files.read(url, device: "test"))
        #expect(part.next.offset == UInt64(first.utf8.count))
        try self.append(" end\n", to: url)
        let retry = try #require(try files.read(url, device: "test", pending: part.next))
        #expect(retry.body == part.body)
        files.positions[url] = part.next
        let next = try #require(try files.read(url, device: "test"))
        #expect(try self.matches(next, source: second + "incomplete end\n"))
        files.positions[url] = next.next
        try self.append("2026-12-28T23:59:59 a\n2026-12-29T00:00:01 b\nwriting", to: url)
        let before = try #require(try files.read(url, device: "test"))
        #expect(try self.matches(before, source: "2026-12-28T23:59:59 a\n"))
        files.positions[url] = before.next
        let after = try #require(try files.read(url, device: "test"))
        #expect(try self.matches(after, source: "2026-12-29T00:00:01 b\n"))
        files.positions[url] = after.next
        #expect(try files.read(url, device: "test") == nil)
    }

    @Test func detectsSameInodeTruncationEvenAtTheSameSize() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: root) }
        let url = root.appendingPathComponent("launch-trace.log")
        try Data("old\n".utf8).write(to: url)
        var files = UserLogFiles(runtime: root, desktop: root)
        let original = try #require(try files.read(url, device: "test"))
        files.positions[url] = original.next
        #expect(try files.batch().isEmpty)
        let writer = try FileHandle(forWritingTo: url)
        try writer.truncate(atOffset: 0)
        try writer.write(contentsOf: Data("new\n".utf8))
        try writer.close()
        let end = try #require(try files.batch()[url])
        let rotated = try #require(try files.read(url, device: "test", through: end))
        #expect(rotated.next.inode == original.next.inode)
        #expect(rotated.next.stream != original.next.stream)
        #expect(try self.matches(rotated, source: "new\n"))
    }

    @Test func dailyFilesResumeAndRespectAccountBoundaries() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: root) }
        let now = Date()
        let day = UserLogFiles.day(now)
        let url = root.appendingPathComponent("gateway-askpepio-\(day).log")
        try Data("other user\n".utf8).write(to: url)
        var files = UserLogFiles(runtime: root, desktop: root)
        try files.begin()
        let user = UUID()
        var state = UserLogFiles.Checkpoint(owner: user, floor: files.offsets, confirmed: [:])
        let row = String(repeating: "a", count: 65535) + "\n"
        try self.append(row + row + "next\n", to: url)
        let first = try #require(try files.read(url, device: "test"))
        #expect(try self.matches(first, source: row + row))
        let json = try #require(try JSONSerialization.jsonObject(with: first.body) as? [String: Any])
        #expect(json["day"] as? String == day)
        #expect(json["source"] as? String == "gateway-askpepio.log")
        state.confirmed[url.lastPathComponent] = first.next
        let tomorrow = try #require(Calendar.current.date(byAdding: .day, value: 1, to: now))
        files.resume(state, user: user, now: tomorrow)
        #expect(files.sources(now: tomorrow).contains(url))
        #expect(try self.matches(#require(try files.read(url, device: "test")), source: "next\n"))
        var returned = UserLogFiles(runtime: root, desktop: root)
        try returned.begin()
        state.resetShared(to: returned)
        returned.resume(state, user: user)
        #expect(try returned.read(url, device: "test") == nil)
    }

    @Test func reenableDropsYesterdayEvenAfterSecondStartAndRestoresTodayOnly() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: root) }
        let user = UUID()
        let midnight = Calendar.current.startOfDay(for: Date())
        let yesterday = UserLogFiles.day(midnight.addingTimeInterval(-1))
        let today = UserLogFiles.day(midnight)
        let old = root.appendingPathComponent("gateway-askpepio-\(yesterday).log")
        let current = root.appendingPathComponent("askpepio-\(today).log")
        let shared = root.appendingPathComponent("gateway-askpepio.log")
        var files = UserLogFiles(runtime: root, desktop: root)
        try Data("old\n".utf8).write(to: old)
        let floor = try #require(try files.read(old, device: "test")).next
        try self.append("missed\n", to: old)
        try Data("\(yesterday)T23:59:59 missed\n".utf8).write(to: shared)
        let stale = try #require(try files.read(shared, device: "test")).next
        try self.append("\(today)T00:00:00 current\n", to: shared)
        try Data("today\n".utf8).write(to: current)
        let retry = try #require(try files.read(current, device: "test"))
        var state = UserLogFiles.Checkpoint(
            owner: user, floor: [old.lastPathComponent: floor], confirmed: [:],
            pending: [shared.lastPathComponent: stale, current.lastPathComponent: retry.next])
        for _ in 0..<2 {
            state.enable(at: midnight)
            files.resume(state, user: user, now: midnight)
            if let since = state.backfill {
                try files.prepareBackfill(since: since)
                state.confirmed = files.offsets
                state.preparedDay = today
                state.backfill = nil
            }
            #expect(state.pending[shared.lastPathComponent] == nil)
            #expect(!files.sources(now: midnight).contains(old))
            let pending = try #require(state.pending[current.lastPathComponent])
            #expect(try files.read(current, device: "test", pending: pending)?.body == retry.body)
            let part = try #require(try files.read(shared, device: "test"))
            #expect(try self.matches(part, source: "\(today)T00:00:00 current\n"))
        }
    }

    @Test func deletionSurvivesMissingSourcesRestartAndRepeatedOptIn() throws {
        let fm = FileManager.default
        let root = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try fm.createDirectory(at: root, withIntermediateDirectories: false)
        defer { try? fm.removeItem(at: root) }
        let now = Date()
        let user = UUID()
        let trace = root.appendingPathComponent("launch-trace.log")
        let moved = root.appendingPathComponent("away")
        let daily = root.appendingPathComponent("askpepio-\(UserLogFiles.day(now)).log")
        var files = UserLogFiles(runtime: root, desktop: root)
        var state = UserLogFiles.Checkpoint(owner: user, floor: [:], confirmed: [:])
        try state.markDeleted(in: files, at: now)
        #expect(try files.batch().isEmpty)
        try Data("sent\n".utf8).write(to: trace)
        try Data("before deletion\n".utf8).write(to: daily)
        let sent = try #require(try files.read(trace, device: "test"))
        files.positions[trace] = sent.next
        state.confirmed = files.offsets
        try self.append("response lost\n", to: trace)
        state.pending[trace.lastPathComponent] = try #require(try files.read(trace, device: "test")).next
        try fm.moveItem(at: trace, to: moved)
        try state.markDeleted(in: files, at: now)
        #expect(state.pending.isEmpty)
        let disk = try PropertyListEncoder().encode(state)
        state = try PropertyListDecoder().decode(UserLogFiles.Checkpoint.self, from: disk)
        state.enable(at: now)
        files.resume(state, user: user, now: now)
        #expect(try files.batch().isEmpty)
        try fm.moveItem(at: moved, to: trace)
        state.enable(at: now)
        files.resume(state, user: user, now: now)
        #expect(try files.batch().isEmpty)
        try self.append("new\n", to: trace)
        #expect(try Set(files.batch().keys) == [trace])
        let next = try #require(try files.read(trace, device: "test"))
        #expect(next.next.stream != sent.next.stream)
        #expect(try self.matches(next, source: "new\n"))
        try self.append("new daily\n", to: daily)
        #expect(try self.matches(#require(try files.read(daily, device: "test")), source: "new daily\n"))
    }

    @Test func keepsThirtyCalendarDaysAndOnlyPrunesKnownFiles() throws {
        let fm = FileManager.default
        let root = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try fm.createDirectory(at: root, withIntermediateDirectories: false)
        defer { try? fm.removeItem(at: root) }
        let now = Date()
        let expired = UserLogFiles.day(try #require(Calendar.current.date(byAdding: .day, value: -30, to: now)))
        let keep = UserLogFiles.day(try #require(Calendar.current.date(byAdding: .day, value: -29, to: now)))
        let old = root.appendingPathComponent("gateway-askpepio-\(expired).log")
        let recent = root.appendingPathComponent("launch-trace-\(keep).log")
        let unknown = root.appendingPathComponent("unrelated-\(expired).log")
        for file in [old, recent, unknown] { try Data("test\n".utf8).write(to: file) }
        let link = root.appendingPathComponent("askpepio-preset-\(expired).log")
        try fm.createSymbolicLink(at: link, withDestinationURL: unknown)
        DesktopDailyLogs.prune(root, now: now)
        #expect(!fm.fileExists(atPath: old.path))
        for file in [link, recent, unknown] { #expect(fm.fileExists(atPath: file.path)) }
    }
}
