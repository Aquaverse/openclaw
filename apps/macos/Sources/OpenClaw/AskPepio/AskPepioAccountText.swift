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

    static func gateway(_ value: String, distribution: AppDistribution = .current, language: String? = nil) -> String {
        let branded = distribution.branded(value)
        guard distribution.identityPrefix == "ai.pepio" else { return branded }
        if value.hasPrefix("Health check failed: ") {
            return self.string("Gateway health check failed.", language: language)
        }
        if value.hasPrefix("Cannot reach gateway at "), value.hasSuffix("check that the gateway is running.") {
            return self.string("Could not connect to the local AskPepio Gateway.", language: language)
        }
        let localized = self.string(branded, language: language)
        if value == "Reach your claw from anywhere with your own approval, no VPN or shared token." {
            return localized.replacingOccurrences(of: "your claw", with: "AskPepio")
        }
        return localized
    }

    static func menuTitle(_ key: String) -> String {
        if self.resolvedLanguage() == "zh-CN" {
            return self.string(key)
        }
        return Bundle.main.localizedString(forKey: key, value: key, table: nil)
    }

    static func string(_ english: String, language: String? = nil) -> String {
        guard self.resolvedLanguage(language) == "zh-CN" else { return english }
        return self.chinese?.localizedString(forKey: english, value: english, table: "AskPepioAccount") ?? english
    }
}
