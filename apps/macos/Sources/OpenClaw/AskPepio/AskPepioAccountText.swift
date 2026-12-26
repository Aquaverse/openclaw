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
        if localized != branded { return localized }
        let login = "Not linked — run openclaw login"
        if value.hasSuffix(login) {
            var prefix = String(value.dropLast(login.count))
            if self.resolvedLanguage(language) == "zh-CN", prefix.hasSuffix(" ok · ") {
                prefix = prefix.dropLast(6) + " 正常 · "
            }
            return prefix + self.string("Not linked. Sign in under Apps & connections.", language: language)
        }
        if self.resolvedLanguage(language) == "zh-CN" {
            if value.hasPrefix("The gateway control port ("), value.hasSuffix("isn’t listening — restart OpenClaw to bring it back.") {
                return "Gateway 控制端口未响应，请重新启动 AskPepio。"
            }
            if !value.hasPrefix("linked · auth "), let range = branded.range(of: " degraded · ") {
                return branded.replacingCharacters(in: range, with: " 异常 · ")
            }
            let states = [
                (" disabled", " 已停用"), (" not configured", " 未配置"), (" configured", " 已配置"),
                (" ready", " 已就绪"), (" running", " 运行中"),
            ]
            for (suffix, label) in states where branded.hasSuffix(suffix) && !branded.contains(" · ") {
                return branded.dropLast(suffix.count) + label
            }
            if value.hasPrefix("linked · auth ") {
                let parts = branded.dropFirst("linked · auth ".count).components(separatedBy: " · ")
                let age = parts[0]
                let units: [Character: String] = ["m": "分钟", "h": "小时", "d": "天"]
                let auth: String
                if let unit = age.last.flatMap({ units[$0] }), let count = Int(age.dropLast()) {
                    auth = "\(count) \(unit)前已认证"
                } else {
                    auth = age == "just now" ? "刚刚认证" : "认证时间未知"
                }
                let details = parts.dropFirst().map { part in
                    if part == "check degraded" { return "检查异常" }
                    if part.hasPrefix("status ") { return "状态码 " + part.dropFirst(7) }
                    return part
                }
                return (["已连接", auth] + details).joined(separator: " · ")
            }
            for (prefix, label) in [("Running (", "运行中 ("), ("Using existing gateway (", "使用现有网关 ("), ("Failed: ", "失败：")]
                where branded.hasPrefix(prefix)
            {
                return label + branded.dropFirst(prefix.count)
            }
        }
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
