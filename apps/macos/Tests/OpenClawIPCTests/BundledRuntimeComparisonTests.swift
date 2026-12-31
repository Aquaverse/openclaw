import Foundation
import Testing
@testable import OpenClaw

struct BundledRuntimeComparisonTests {
    @Test
    func verifiesTheWholeServiceExecutable() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let bundle = root.appendingPathComponent("bundled")
        let service = root.appendingPathComponent("service")
        var bytes = Data(repeating: 1, count: 1024 * 1024 + 1)
        try bytes.write(to: bundle)
        try bytes.write(to: service)
        #expect(BundledRuntime.sameExecutableBytes(service, bundle))
        bytes[bytes.count - 1] = 2
        try bytes.write(to: service)
        #expect(!BundledRuntime.sameExecutableBytes(service, bundle))
        try bytes.dropLast().write(to: service)
        #expect(!BundledRuntime.sameExecutableBytes(service, bundle))
        try FileManager.default.removeItem(at: service)
        try FileManager.default.createSymbolicLink(at: service, withDestinationURL: bundle)
        #expect(!BundledRuntime.sameExecutableBytes(service, bundle))
    }
}
