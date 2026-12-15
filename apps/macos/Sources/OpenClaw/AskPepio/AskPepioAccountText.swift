import Foundation

enum AskPepioAccountText {
    private static let chinese: Bundle? = {
        let resources: Bundle? = if Bundle.main.bundleURL.pathExtension == "app" {
            Bundle.main.resourceURL
                .map { $0.appendingPathComponent("OpenClaw_OpenClaw.bundle") }
                .flatMap(Bundle.init(url:))
        } else {
            Bundle.module
        }
        return resources?.url(
            forResource: "zh-Hans", withExtension: "lproj", subdirectory: "AskPepioAccountStrings")
            .flatMap(Bundle.init(url:))
    }()

    static func resolvedLanguage(_ language: String? = nil) -> String {
        let selected = language ?? Locale.preferredLanguages.first ?? "en"
        return Locale(identifier: selected).language.languageCode?.identifier == "zh" ? "zh-CN" : "en"
    }

    static func string(_ english: String, language: String? = nil) -> String {
        guard self.resolvedLanguage(language) == "zh-CN" else { return english }
        return self.chinese?.localizedString(forKey: english, value: english, table: "AskPepioAccount") ?? english
    }
}
