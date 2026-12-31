import Darwin
import Foundation

extension BundledRuntime {
    /// Compare both executables in full. The stable service path can outlive a package
    /// replacement, so matching names, versions, sizes or timestamps are insufficient.
    nonisolated static func sameExecutableBytes(_ lhs: URL, _ rhs: URL) -> Bool {
        func executable(_ url: URL) throws -> FileHandle {
            let fd = open(url.path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC)
            guard fd >= 0 else { throw POSIXError(.EIO) }
            let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
            var info = stat()
            guard fstat(fd, &info) == 0, (info.st_mode & S_IFMT) == S_IFREG, info.st_size > 0 else {
                throw POSIXError(.EINVAL)
            }
            return handle
        }
        do {
            let left = try executable(lhs)
            defer { try? left.close() }
            let right = try executable(rhs)
            defer { try? right.close() }
            // Larger reads avoid thousands of small synchronous reads on every launch.
            while true {
                let a = try left.read(upToCount: 1024 * 1024)
                let b = try right.read(upToCount: 1024 * 1024)
                guard a == b else { return false }
                if a == nil { return true }
            }
        } catch {
            return false
        }
    }
}
