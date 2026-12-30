import Foundation

struct UserLogPreference {
    private let defaults: UserDefaults
    let key: String

    init(user: UUID, defaults: UserDefaults = .standard) {
        self.defaults = defaults
        self.key = "AskPepio.userLogs.\(user.uuidString)"
    }

    var isConfigured: Bool { self.defaults.object(forKey: self.key) != nil }

    var enabled: Bool {
        get { !self.isConfigured || self.defaults.bool(forKey: self.key) }
        nonmutating set { self.defaults.set(newValue, forKey: self.key) }
    }
}
