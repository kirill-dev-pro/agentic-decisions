import AppKit
import Foundation
import Security

/// Новые версии приложения из релизов на GitHub: проверка, скачивание и замена себя.
/// Репозиторий и команда разработчика, чьей подписи мы доверяем, записаны в Info.plist.
@MainActor
final class Updater: ObservableObject {
    struct Release: Equatable, Sendable {
        let version: String
        let notes: String
        let archive: URL
        let page: URL
    }

    enum State: Equatable {
        case idle
        case checking
        case upToDate
        case available(Release)
        case installing
        case failed(String)
    }

    @Published private(set) var state: State = .idle
    /// Окно с описанием новой версии и кнопкой установки.
    @Published var showRelease = false
    /// Ответ на проверку, которую человек запустил сам: «последняя версия» или ошибка.
    @Published var message: String?
    /// Служебный запуск для проверки обновления целиком: --install-update ставит найденную версию сам.
    private let installWhenFound = CommandLine.arguments.contains("--install-update")

    static let autoCheckKey = "checkForUpdates"
    private static let lastCheckKey = "lastUpdateCheck"
    /// Не спрашиваем GitHub чаще: у API без ключа лимит 60 запросов в час на адрес.
    private static let interval: TimeInterval = 6 * 3600
    /// Имя архива в релизе. Без версии, чтобы ссылка releases/latest/download/Decisions.zip не менялась.
    nonisolated static let archiveName = "Decisions.zip"

    static var currentVersion: String {
        Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0"
    }

    private let repository = Bundle.main.object(forInfoDictionaryKey: "DecisionsUpdateRepository") as? String
    private let teamID = Bundle.main.object(forInfoDictionaryKey: "DecisionsUpdateTeamID") as? String

    var available: Release? {
        if case .available(let release) = state { return release }
        return nil
    }

    var autoCheck: Bool {
        get { UserDefaults.standard.object(forKey: Self.autoCheckKey) as? Bool ?? true }
        set {
            UserDefaults.standard.set(newValue, forKey: Self.autoCheckKey)
            objectWillChange.send()
        }
    }

    // MARK: проверка

    /// При запуске и при возврате в приложение: проверяем, если пора и проверка не выключена.
    func checkIfDue() {
        if installWhenFound { return check(userInitiated: false) }
        guard autoCheck, repository != nil, !CommandLine.arguments.contains("--snapshot") else { return }
        if let last = UserDefaults.standard.object(forKey: Self.lastCheckKey) as? Date, Date().timeIntervalSince(last) < Self.interval {
            return
        }
        check(userInitiated: false)
    }

    func check(userInitiated: Bool) {
        if case .checking = state { return }
        if case .installing = state { return }
        guard let repository, let url = URL(string: "https://api.github.com/repos/\(repository)/releases/latest") else {
            if userInitiated { message = tr("В этой сборке не указан репозиторий для обновлений.", "This build has no update repository set.") }
            return
        }
        state = .checking
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20)
        request.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
        request.setValue("Decisions/\(Self.currentVersion)", forHTTPHeaderField: "User-Agent")
        Task {
            do {
                let (data, response) = try await URLSession.shared.data(for: request)
                guard (response as? HTTPURLResponse)?.statusCode == 200 else {
                    throw UpdateError(tr("GitHub не отдал последний релиз.", "GitHub did not return the latest release."))
                }
                UserDefaults.standard.set(Date(), forKey: Self.lastCheckKey)
                let latest = try JSONDecoder().decode(GitHubRelease.self, from: data)
                let version = latest.tag_name.trimmingCharacters(in: CharacterSet(charactersIn: "vV"))
                guard Self.isNewer(version, than: Self.currentVersion),
                      let asset = latest.assets.first(where: { $0.name == Self.archiveName }),
                      let archive = URL(string: asset.browser_download_url),
                      let page = URL(string: latest.html_url) else {
                    state = .upToDate
                    if userInitiated {
                        message = tr("У тебя последняя версия, \(Self.currentVersion).", "You have the latest version, \(Self.currentVersion).")
                    }
                    return
                }
                state = .available(Release(version: version, notes: latest.body ?? "", archive: archive, page: page))
                if userInitiated { showRelease = true }
                if installWhenFound { install() }
            } catch {
                state = .failed(error.localizedDescription)
                if userInitiated { message = error.localizedDescription }
            }
        }
    }

    /// 0.10.0 новее 0.9.1: сравниваем числа, а не строки.
    static func isNewer(_ candidate: String, than current: String) -> Bool {
        let a = candidate.split(separator: ".").map { Int($0) ?? 0 }
        let b = current.split(separator: ".").map { Int($0) ?? 0 }
        for index in 0..<max(a.count, b.count) {
            let x = index < a.count ? a[index] : 0
            let y = index < b.count ? b[index] : 0
            if x != y { return x > y }
        }
        return false
    }

    // MARK: установка

    /// Скачивает архив, проверяет подпись, заменяет приложение и перезапускает его.
    func install() {
        guard let release = available else { return }
        state = .installing
        let target = Bundle.main.bundleURL
        let teamID = teamID
        let bundleID = Bundle.main.bundleIdentifier
        Task {
            do {
                try await Self.replace(target, with: release, teamID: teamID, bundleID: bundleID)
                Self.relaunch(target)
            } catch {
                state = .available(release)
                message = error.localizedDescription
            }
        }
    }

    private nonisolated static func replace(_ target: URL, with release: Release, teamID: String?, bundleID: String?) async throws {
        // Из карантинной копии macOS запускает приложение по временному пути, заменить его там нельзя.
        if target.path.contains("/AppTranslocation/") {
            throw UpdateError(tr(
                "macOS запустила приложение из временной папки. Перенеси Decisions в «Программы» и обнови оттуда.",
                "macOS is running the app from a temporary location. Move Decisions to Applications and update from there."
            ))
        }
        let parent = target.deletingLastPathComponent()
        guard FileManager.default.isWritableFile(atPath: parent.path) else {
            throw UpdateError(tr("Нет прав на запись в папку \(parent.path).", "No permission to write to \(parent.path)."))
        }
        guard let teamID else {
            throw UpdateError(tr("В этой сборке не указан разработчик, чьей подписи доверять.", "This build doesn't say whose signature to trust."))
        }

        // Временная папка на том же диске, что и приложение: так замена атомарна.
        let work = try FileManager.default.url(for: .itemReplacementDirectory, in: .userDomainMask, appropriateFor: target, create: true)
        defer { try? FileManager.default.removeItem(at: work) }

        let (download, response) = try await URLSession.shared.download(from: release.archive)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else {
            throw UpdateError(tr("Не получилось скачать новую версию.", "Couldn't download the new version."))
        }
        let archive = work.appendingPathComponent(archiveName)
        try FileManager.default.moveItem(at: download, to: archive)

        let unpacked = work.appendingPathComponent("unpacked")
        let ditto = try Tool.run("/usr/bin/ditto", ["-x", "-k", archive.path, unpacked.path], cwd: work.path)
        guard ditto.status == 0 else { throw UpdateError(tr("Архив не распаковался.", "The archive didn't unpack.")) }
        let app = unpacked.appendingPathComponent(target.lastPathComponent)
        let fallback = unpacked.appendingPathComponent("Decisions.app")
        let candidate = FileManager.default.fileExists(atPath: app.path) ? app : fallback

        guard let info = Bundle(url: candidate)?.infoDictionary,
              info["CFBundleIdentifier"] as? String == bundleID,
              info["CFBundleShortVersionString"] as? String == release.version else {
            throw UpdateError(tr("В архиве не то приложение или не та версия.", "The archive holds a different app or version."))
        }
        try verifySignature(candidate, teamID: teamID)

        _ = try FileManager.default.replaceItemAt(target, withItemAt: candidate)
    }

    /// Подпись Developer ID той же команды, что указана в Info.plist. Без неё не ставим.
    private nonisolated static func verifySignature(_ app: URL, teamID: String) throws {
        var code: SecStaticCode?
        var requirement: SecRequirement?
        let text = "anchor apple generic and certificate leaf[subject.OU] = \"\(teamID)\"" as CFString
        guard SecStaticCodeCreateWithPath(app as CFURL, [], &code) == errSecSuccess, let code,
              SecRequirementCreateWithString(text, [], &requirement) == errSecSuccess, let requirement else {
            throw UpdateError(tr("Не получилось прочитать подпись новой версии.", "Couldn't read the new version's signature."))
        }
        let flags = SecCSFlags(rawValue: kSecCSCheckAllArchitectures | kSecCSStrictValidate | kSecCSCheckNestedCode)
        guard SecStaticCodeCheckValidity(code, flags, requirement) == errSecSuccess else {
            throw UpdateError(tr(
                "Новая версия подписана не тем разработчиком. Установка отменена.",
                "The new version is not signed by the expected developer. Installation cancelled."
            ))
        }
    }

    /// Ждёт, пока это приложение закроется, и открывает новое.
    private static func relaunch(_ app: URL) {
        let pid = ProcessInfo.processInfo.processIdentifier
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/bin/sh")
        process.arguments = ["-c", "while kill -0 \(pid) 2>/dev/null; do sleep 0.2; done; /usr/bin/open \"$0\"", app.path]
        try? process.run()
        NSApp.terminate(nil)
    }
}

private struct GitHubRelease: Decodable {
    struct Asset: Decodable {
        let name: String
        let browser_download_url: String
    }

    let tag_name: String
    let html_url: String
    let body: String?
    let assets: [Asset]
}

struct UpdateError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}
