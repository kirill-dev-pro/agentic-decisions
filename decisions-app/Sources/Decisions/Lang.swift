import Foundation

/// Язык интерфейса. По умолчанию как в системе, в настройках можно выбрать другой.
/// Строки лежат прямо в коде парами: так перевод видно рядом с оригиналом.
enum Lang: String, CaseIterable, Sendable {
    case en, ru

    /// Ключ настройки: "system", "en" или "ru".
    static let key = "language"
    static let systemChoice = "system"

    /// Служебный запуск для снимков окна задаёт язык явно: --language en.
    private static let launchOverride: Lang? = {
        let arguments = CommandLine.arguments
        guard let index = arguments.firstIndex(of: "--language"), index + 1 < arguments.count else { return nil }
        return Lang(rawValue: arguments[index + 1])
    }()

    static var current: Lang {
        if let launchOverride { return launchOverride }
        return Lang(rawValue: UserDefaults.standard.string(forKey: key) ?? systemChoice) ?? system
    }

    /// Язык системы. Свой AppleLanguages приложение меняет само, поэтому смотрим общие настройки.
    static var system: Lang {
        let global = UserDefaults.standard.persistentDomain(forName: UserDefaults.globalDomain)
        let preferred = global?["AppleLanguages"] as? [String] ?? Locale.preferredLanguages
        return preferred.first?.hasPrefix("ru") == true ? .ru : .en
    }

    /// Системные меню AppKit берёт язык из AppleLanguages при запуске. Свои строки меняются сразу.
    static func apply(choice: String) {
        if let lang = Lang(rawValue: choice) {
            UserDefaults.standard.set([lang.rawValue], forKey: "AppleLanguages")
        } else {
            UserDefaults.standard.removeObject(forKey: "AppleLanguages")
        }
    }

    var locale: Locale { Locale(identifier: self == .ru ? "ru_RU" : "en_US") }
}

/// Строка на текущем языке интерфейса.
func tr(_ ru: String, _ en: String) -> String {
    Lang.current == .ru ? ru : en
}
