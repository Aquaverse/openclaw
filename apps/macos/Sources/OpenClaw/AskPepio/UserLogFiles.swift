import Foundation

/// Only read bytes written during this account's opt-in. The two desktop files
/// are shared by profiles, so never replay an existing file on account switch.
struct UserLogFiles: Sendable {
    struct Position: Sendable {
        let inode: UInt64
        let offset: UInt64
    }

    struct Part: Sendable {
        let url: URL
        let next: Position
        let body: Data
    }

    let runtime: URL
    let desktop: URL
    var positions: [URL: Position] = [:]

    func sources() throws -> [URL] {
        let dates: [String]
        do {
            dates = try FileManager.default.contentsOfDirectory(atPath: self.runtime.path)
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile {
            dates = []
        }
        let daily = dates.filter { $0.wholeMatch(of: /askpepio-[0-9]{4}-[0-9]{2}-[0-9]{2}\.log/) != nil }
        return ["gateway-askpepio.log", "launch-trace.log"].map { self.desktop.appendingPathComponent($0) }
            + (["gateway-restart.log"] + daily.sorted().suffix(3)).map { self.runtime.appendingPathComponent($0) }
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

    mutating func begin() throws {
        for url in try self.sources() {
            self.positions[url] = try self.openLog(url)?.1
        }
    }

    func read(_ url: URL, device: String) throws -> Part? {
        guard let (file, end) = try self.openLog(url) else { return nil }
        defer { try? file.close() }
        var offset: UInt64 = 0
        if let prior = self.positions[url], prior.inode == end.inode, prior.offset <= end.offset {
            offset = prior.offset
        }
        guard offset < end.offset else { return nil }
        try file.seek(toOffset: offset)
        guard let bytes = try file.read(upToCount: Int(min(524288, end.offset - offset))), !bytes.isEmpty else {
            return nil
        }
        let body = try JSONSerialization.data(withJSONObject: [
            "device_id": device, "source": url.lastPathComponent, "offset": offset, "data": bytes.base64EncodedString(),
        ])
        return Part(url: url, next: Position(inode: end.inode, offset: offset + UInt64(bytes.count)), body: body)
    }
}
