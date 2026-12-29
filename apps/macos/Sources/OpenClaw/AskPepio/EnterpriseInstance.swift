import Foundation
import OpenClawKit

extension AskPepioAccounts {
    /// One installation ID across profiles. The service scopes it by organization and member.
    static func deviceID(in root: URL = FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent(".askpepio")) throws -> String
    {
        let file = root.appendingPathComponent("device-id")
        if !FileManager.default.fileExists(atPath: file.path) {
            try FileManager.default.createDirectory(
                at: root,
                withIntermediateDirectories: true,
                attributes: [.posixPermissions: 0o700])
            do {
                try Data(UUID().uuidString.lowercased().utf8).write(to: file, options: .withoutOverwriting)
            } catch let error as CocoaError where error.code == .fileWriteFileExists {}
        }
        let raw = try String(contentsOf: file, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines)
        guard let id = UUID(uuidString: raw), id.uuid.6 >> 4 == 4, id.uuid.8 >> 6 == 2 else {
            throw Failure.configuration
        }
        return id.uuidString.lowercased()
    }
}
