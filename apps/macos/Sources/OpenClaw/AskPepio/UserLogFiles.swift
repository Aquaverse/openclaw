import CryptoKit
import Foundation

struct UserLogFiles: Sendable {
    struct Position: Codable, Sendable {
        let inode: UInt64
        let offset: UInt64
        var stream: UUID?
        var day: String?
        var anchor: Data?
        var anchorLength: Int?
        var continuing: Bool?
        var projected: Bool?
    }

    struct Part: Sendable {
        let url: URL
        let next: Position
        let body: Data
    }

    // Persist offsets only. Paths are always rebuilt from the active profile.
    struct Checkpoint: Codable, Sendable {
        let owner: UUID
        var floor: [String: Position]
        var confirmed: [String: Position]
        var pending: [String: Position] = [:]
        var backfill: Date?
        var preparedDay: String?

        // A legacy pending frame may already have reached the server. Replaying
        // different bytes at that offset would permanently conflict with its digest.
        mutating func retireRawPending() -> Int {
            let legacy = self.pending.filter { $0.value.projected != true }
            for (name, var end) in legacy {
                end.stream = nil
                self.confirmed[name] = end
                self.pending[name] = nil
            }
            return legacy.count
        }

        mutating func enable(at now: Date) {
            let day = UserLogFiles.day(now)
            // A new opt-in must not restore yesterday's daily files via the login floor.
            // Keep offsets in multi-day logs so the scan still respects account boundaries.
            self.floor = self.floor.filter { UserLogFiles.includes($0.key, on: day) }
            self.confirmed = self.confirmed.filter { UserLogFiles.includes($0.key, on: day) }
            self.pending = self.pending.filter { $0.value.day == day && UserLogFiles.includes($0.key, on: day) }
            if self.preparedDay != day {
                self.backfill = Calendar.current.startOfDay(for: now)
            }
        }

        mutating func markDeleted(in files: UserLogFiles, at now: Date) throws {
            // A temporarily missing source may return, including after a lost upload response.
            // Retain its last known byte boundary but never retry an old stream after deletion.
            var snapshot = files
            snapshot.positions.removeAll()
            try snapshot.skipExisting(now: now)
            let day = UserLogFiles.day(now)
            var boundaries = self.confirmed
            boundaries.merge(self.pending) { _, pending in pending }
            boundaries.merge(snapshot.offsets) { _, current in current }
            self.confirmed.removeAll()
            for (name, end) in boundaries where UserLogFiles.includes(name, on: day) {
                self.confirmed[name] = Position(inode: end.inode, offset: end.offset)
            }
            self.pending.removeAll()
            self.backfill = nil
            self.preparedDay = day
        }

        mutating func resetShared(to files: UserLogFiles) {
            self.floor = files.offsets
            for name in Set(self.confirmed.keys).union(self.pending.keys) where UserLogFiles.isDesktop(name) {
                self.confirmed[name] = nil
                self.pending[name] = nil
            }
        }
    }

    let runtime: URL
    let desktop: URL
    var profileName: String?
    var positions: [URL: Position] = [:]
    private static let shared = ["gateway-askpepio.log", "launch-trace.log"]

    static func day(_ date: Date) -> String { DesktopDailyLogs.day(date) }

    private static func includes(_ name: String, on day: String) -> Bool {
        self.shared.contains(name) || name == "gateway-restart.log" || name.hasSuffix(day + ".log")
    }

    private static func isDesktop(_ name: String) -> Bool {
        name.hasPrefix("gateway-askpepio") || name.hasPrefix("launch-trace")
    }

    private func desktopFiles(_ day: String) -> [URL] {
        var stems = ["gateway-askpepio", "launch-trace"]
        if let profileName, profileName.wholeMatch(of: /ap-[a-z0-9-]+/) != nil {
            stems.append("gateway-askpepio-" + profileName)
        }
        return stems.map { self.desktop.appendingPathComponent("\($0)-\(day).log") }
    }

    private var dailyPrefix: String {
        guard let profileName, profileName.hasPrefix("ap-") else { return "askpepio-" }
        return "openclaw-" + profileName.replacingOccurrences(of: "-", with: "--") + "-"
    }

    func sources(now: Date = Date()) -> [URL] {
        let today = Self.day(now)
        let yesterday = Self.day(Calendar.current.date(byAdding: .day, value: -1, to: now) ?? now)
        let prefixes = Set(["askpepio-", self.dailyPrefix])
        var urls = Self.shared.map { self.desktop.appendingPathComponent($0) }
        urls += self.desktopFiles(yesterday).filter { self.positions[$0] != nil }
        urls += self.desktopFiles(today)
        urls.append(self.runtime.appendingPathComponent("gateway-restart.log"))
        for prefix in prefixes.sorted() {
            let previous = self.runtime.appendingPathComponent(prefix + yesterday + ".log")
            if self.positions[previous] != nil { urls.append(previous) }
            urls.append(self.runtime.appendingPathComponent(prefix + today + ".log"))
        }
        return urls
    }

    private func openLog(_ url: URL) throws -> (FileHandle, Position)? {
        let fd = Darwin.open(url.path, O_RDONLY | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK)
        guard fd >= 0 else {
            if errno == ENOENT || errno == ELOOP { return nil }
            throw CocoaError(.fileReadUnknown)
        }
        let file = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        var info = stat()
        guard fstat(fd, &info) == 0, info.st_mode & S_IFMT == S_IFREG, info.st_nlink == 1 else { return nil }
        return (file, Position(inode: UInt64(info.st_ino), offset: UInt64(info.st_size)))
    }

    // Called on account entry, even when upload is off. Record sizes only, never read content.
    mutating func begin() throws {
        for url in self.sources() where Self.isDesktop(url.lastPathComponent) {
            self.positions[url] = try self.openLog(url)?.1
        }
    }

    // Freeze each pass so logging caused by uploads cannot keep it alive.
    func batch() throws -> [URL: Position] {
        var ends: [URL: Position] = [:]
        for url in self.sources() {
            guard let (file, end) = try self.openLog(url) else { continue }
            defer { try? file.close() }
            if end.offset > 0, try self.prior(url, file: file, end: end)?.offset != end.offset {
                ends[url] = end
            }
        }
        return ends
    }

    mutating func skipExisting(now: Date = Date()) throws {
        for url in self.sources(now: now) {
            self.positions[url] = try self.openLog(url)?.1
        }
    }

    var offsets: [String: Position] {
        Dictionary(uniqueKeysWithValues: self.positions.map { ($0.key.lastPathComponent, $0.value) })
    }

    mutating func resume(_ checkpoint: Checkpoint, user: UUID, now: Date = Date()) {
        guard checkpoint.owner == user else { return }
        self.positions.removeAll()
        let yesterday = Calendar.current.date(byAdding: .day, value: -1, to: now) ?? now
        for url in self.sources(now: now) + self.sources(now: yesterday) {
            if let saved = checkpoint.confirmed[url.lastPathComponent] ?? checkpoint.floor[url.lastPathComponent] {
                self.positions[url] = saved
            }
        }
    }

    // Non-rolling files can span many days. Only scan on first opt-in, off the main thread.
    // Restart timestamps are UTC, the desktop files use local calendar dates.
    private func firstOffset(_ file: FileHandle, url: URL, from lower: UInt64, end: UInt64,
                             since: Date) throws -> UInt64 {
        let restart = url.lastPathComponent == "gateway-restart.log"
        let local = Self.day(since)
        let utc = ISO8601DateFormatter().string(from: since)
        let boundary = Data((restart ? "[" + String(utc.prefix(19)) : local + "T").utf8)
        try file.seek(toOffset: lower)
        var cursor = lower
        var lineOffset = lower
        var prefix = Data()
        while cursor < end {
            try Task.checkCancellation()
            guard let data = try file.read(upToCount: Int(min(end - cursor, 131072))), !data.isEmpty else { break }
            var index = data.startIndex
            while index < data.endIndex {
                let newline = data[index...].firstIndex(of: 10)
                if prefix.count < boundary.count {
                    let span = data[index..<(newline ?? data.endIndex)]
                    prefix.append(span.prefix(boundary.count - prefix.count))
                    if prefix.count == boundary.count,
                       prefix.starts(with: (restart ? "[20" : "20").utf8),
                       !prefix.lexicographicallyPrecedes(boundary) {
                        return lineOffset
                    }
                }
                guard let newline else { break }
                lineOffset = cursor + UInt64(newline + 1)
                prefix.removeAll(keepingCapacity: true)
                index = newline + 1
            }
            cursor += UInt64(data.count)
        }
        return end
    }

    mutating func prepareBackfill(since: Date) throws {
        let today = Self.day(since)
        self.positions = self.positions.filter { Self.includes($0.key.lastPathComponent, on: today) }
        let files = Self.shared.map { self.desktop.appendingPathComponent($0) }
            + [self.runtime.appendingPathComponent("gateway-restart.log")]
        for url in files {
            guard let (file, end) = try self.openLog(url) else { continue }
            defer { try? file.close() }
            let saved = try self.prior(url, file: file, end: end)
            // An upload spanning midnight may already have confirmed part of today's line.
            if saved?.day == today { continue }
            let start = saved?.offset ?? 0
            let offset = try self.firstOffset(file, url: url, from: start, end: end.offset, since: since)
            self.positions[url] = Position(inode: end.inode, offset: offset)
        }
    }

    private func prior(_ url: URL, file: FileHandle, end: Position) throws -> Position? {
        guard let saved = self.positions[url], saved.inode == end.inode,
              saved.offset <= end.offset, try self.matches(saved, file: file) else { return nil }
        return saved
    }

    // Detect copy-truncate even when the file has already grown past our cursor.
    // Fingerprint only bytes that this account uploaded, never the shared login floor.
    private func matches(_ position: Position, file: FileHandle) throws -> Bool {
        guard let anchor = position.anchor else { return true }
        guard let count = position.anchorLength, (1...64).contains(count), UInt64(count) <= position.offset else { return false }
        try file.seek(toOffset: position.offset - UInt64(count))
        guard let bytes = try file.read(upToCount: count) else { return false }
        return Data(SHA256.hash(data: bytes)) == anchor
    }

    // Restart entries are UTC instants. Desktop entries already carry the local calendar date.
    private static func entryDay(_ line: Data.SubSequence, restart: Bool) -> String? {
        if restart {
            guard line.first == 91, let end = line.prefix(40).firstIndex(of: 93) else { return nil }
            let stamp = String(decoding: line.dropFirst()[..<end], as: UTF8.self)
            let style = Date.ISO8601FormatStyle(includingFractionalSeconds: stamp.contains("."))
            guard let instant = try? style.parse(stamp) else { return nil }
            return Self.day(instant)
        }
        let prefix = line.drop(while: { $0 == 91 }).prefix(11)
        guard prefix.count == 11, prefix.last == 84 || prefix.last == 32 else { return nil }
        let stamp = String(decoding: prefix.dropLast(), as: UTF8.self)
        guard (try? Date.ISO8601FormatStyle().year().month().day().parse(stamp)) != nil else { return nil }
        return stamp
    }

    private func split(_ data: Data, name: String, prior: Position?) -> (Data, String)? {
        let daily = name != "gateway-restart.log" && !Self.shared.contains(name)
        if daily {
            let count = data.lastIndex(of: 10).map { $0 + 1 } ?? (data.count == 524288 ? data.count : 0)
            guard count > 0 else { return nil }
            return (data.prefix(count), String(name.suffix(14).prefix(10)))
        }
        var day: String?
        var start = 0
        while start < data.count {
            if start > 0 || prior?.continuing != true,
               let stamp = Self.entryDay(data[start...], restart: name == "gateway-restart.log") {
                if let day, day != stamp { break }
                day = stamp
            }
            if day == nil { day = prior?.day ?? Self.day(Date()) }
            guard let newline = data[start...].firstIndex(of: 10) else { break }
            start = newline + 1
        }
        // A single oversized line needs several transport frames. The server buffers
        // these until the newline arrives. Ordinary unfinished tails stay local.
        if start == 0, data.count == 524288 { start = data.count }
        guard start > 0, let day else { return nil }
        return (data.prefix(start), day)
    }

    func read(_ url: URL, device: String, pending: Position? = nil, through: Position? = nil) throws -> Part? {
        guard let (file, end) = try self.openLog(url) else { return nil }
        defer { try? file.close() }
        let prior = try self.prior(url, file: file, end: end)
        let offset = prior?.offset ?? 0
        var limit = end.offset
        if let through {
            guard through.inode == end.inode, through.offset <= end.offset else { return nil }
            limit = through.offset
        }
        guard offset < limit else { return nil }
        var retry: Position?
        if let pending, pending.inode == end.inode, pending.offset > offset, pending.offset <= limit,
           pending.stream != nil, pending.day != nil, pending.offset - offset <= 524288,
           prior != nil || self.positions[url]?.stream == nil || pending.stream != self.positions[url]?.stream,
           try self.matches(pending, file: file) {
            retry = pending
            limit = pending.offset
        }
        try file.seek(toOffset: offset)
        let available = Int(min(524288, limit - offset))
        let target = retry == nil ? min(128 * 1024, available) : available
        guard var data = try file.read(upToCount: target), !data.isEmpty else { return nil }
        // Only an oversized first line can require a larger transport frame.
        if retry == nil, data.count < available, !data.contains(10),
           let rest = try file.read(upToCount: available - data.count) {
            if let newline = rest.firstIndex(of: 10) {
                data.append(rest[...newline])
            } else {
                data.append(rest)
            }
        }
        let name = url.lastPathComponent
        let source: String
        if name.hasPrefix("openclaw-") {
            source = "askpepio-" + name.suffix(14)
        } else if Self.isDesktop(name) {
            source = name.hasPrefix("gateway-") ? "gateway-askpepio.log" : "launch-trace.log"
        } else {
            source = name
        }
        let bytes: Data
        let day: String
        if let retry, let originalDay = retry.day {
            guard offset + UInt64(data.count) == retry.offset else { return nil }
            (bytes, day) = (data, originalDay)
        } else {
            guard let slice = self.split(data, name: name, prior: prior) else { return nil }
            (bytes, day) = slice
        }
        let stream = retry?.stream ?? prior?.stream ?? UUID()
        let next = Position(
            inode: end.inode, offset: offset + UInt64(bytes.count), stream: stream,
            day: day, anchor: Data(SHA256.hash(data: bytes.suffix(64))),
            anchorLength: min(64, bytes.count), continuing: bytes.last != 10, projected: true)
        let safe = UserLogPrivacy.project(bytes, continuing: prior?.continuing == true)
        let body = try JSONSerialization.data(withJSONObject: [
            "device_id": device, "source": source, "offset": offset, "data": safe.base64EncodedString(),
            "day": day, "stream_id": stream.uuidString,
        ], options: [.withoutEscapingSlashes, .sortedKeys])
        return Part(url: url, next: next, body: body)
    }
}
