import Foundation

struct UserLogFiles: Sendable {
    struct Position: Codable, Sendable {
        let inode: UInt64
        let offset: UInt64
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

        mutating func enable(at now: Date) {
            let day = UserLogFiles.day(now)
            if self.preparedDay != day {
                self.backfill = Calendar.current.startOfDay(for: now)
            }
        }

        mutating func resetShared(to files: UserLogFiles) {
            self.floor = files.offsets
            for name in UserLogFiles.shared {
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

    static func day(_ date: Date) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyy-MM-dd"
        return formatter.string(from: date)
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
        for name in Self.shared {
            let url = self.desktop.appendingPathComponent(name)
            self.positions[url] = try self.openLog(url)?.1
        }
    }

    // Freeze each pass so logging caused by uploads cannot keep it alive.
    func batch() throws -> [URL: Position] {
        var ends: [URL: Position] = [:]
        for url in self.sources() {
            if let (_, end) = try self.openLog(url), self.offset(url, end: end) < end.offset {
                ends[url] = end
            }
        }
        return ends
    }

    mutating func skipExisting() throws {
        for url in self.sources() {
            self.positions[url] = try self.openLog(url)?.1
        }
    }

    var offsets: [String: Position] {
        Dictionary(uniqueKeysWithValues: self.positions.map { ($0.key.lastPathComponent, $0.value) })
    }

    mutating func resume(_ checkpoint: Checkpoint, user: UUID, now: Date = Date()) {
        guard checkpoint.owner == user else { return }
        for name in Self.shared {
            let url = self.desktop.appendingPathComponent(name)
            self.positions[url] = checkpoint.floor[name]
        }
        let yesterday = Calendar.current.date(byAdding: .day, value: -1, to: now) ?? now
        for url in self.sources(now: now) + self.sources(now: yesterday) {
            if let saved = checkpoint.confirmed[url.lastPathComponent] {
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
        self.positions = self.positions.filter { url, _ in
            !url.lastPathComponent.hasPrefix("askpepio-") && !url.lastPathComponent.hasPrefix("openclaw-")
                || url.lastPathComponent.hasSuffix(today + ".log")
        }
        let files = Self.shared.map { self.desktop.appendingPathComponent($0) }
            + [self.runtime.appendingPathComponent("gateway-restart.log")]
        for url in files {
            guard let (file, end) = try self.openLog(url) else { continue }
            defer { try? file.close() }
            let start = self.offset(url, end: end)
            let offset = try self.firstOffset(file, url: url, from: start, end: end.offset, since: since)
            self.positions[url] = Position(inode: end.inode, offset: offset)
        }
    }

    private func offset(_ url: URL, end: Position) -> UInt64 {
        guard let prior = self.positions[url], prior.inode == end.inode, prior.offset <= end.offset else { return 0 }
        return prior.offset
    }

    func read(_ url: URL, device: String, pending: Position? = nil, through: Position? = nil) throws -> Part? {
        guard let (file, end) = try self.openLog(url) else { return nil }
        defer { try? file.close() }
        let offset = self.offset(url, end: end)
        guard offset < end.offset else { return nil }
        // Retrying an unacknowledged part must use the original byte range even after new writes.
        var limit = end.offset
        if let through {
            guard through.inode == end.inode, through.offset <= end.offset, through.offset > offset else { return nil }
            limit = through.offset
        }
        if let pending, pending.inode == end.inode, pending.offset > offset {
            limit = min(end.offset, pending.offset)
        }
        try file.seek(toOffset: offset)
        guard let bytes = try file.read(upToCount: Int(min(524288, limit - offset))), !bytes.isEmpty else {
            return nil
        }
        let name = url.lastPathComponent
        let source = name.hasPrefix("openclaw-") ? "askpepio-" + name.suffix(14) : name
        let body = try JSONSerialization.data(withJSONObject: [
            "device_id": device, "source": source, "offset": offset, "data": bytes.base64EncodedString(),
        ], options: .withoutEscapingSlashes)
        return Part(url: url, next: Position(inode: end.inode, offset: offset + UInt64(bytes.count)), body: body)
    }
}
