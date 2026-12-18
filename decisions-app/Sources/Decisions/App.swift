import AppKit
import SwiftUI

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    weak var store: AppStore?
    /// Папка, которую передали до появления окна (перетащили на значок или открыли через `open -a`).
    var pendingPath: String?

    func application(_ application: NSApplication, open urls: [URL]) {
        guard let path = urls.first?.path else { return }
        if let store {
            store.open(path)
        } else {
            pendingPath = path
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        true
    }
}

@main
struct DecisionsApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @StateObject private var store = AppStore()
    @StateObject private var updater = Updater()
    /// Читаем настройку здесь, чтобы меню и заголовок окна сменили язык вместе с остальным.
    @AppStorage(Lang.key) private var language = Lang.systemChoice

    var body: some Scene {
        Window(tr("Решения", "Decisions"), id: "main") {
            ContentView()
                .environmentObject(store)
                .environmentObject(updater)
                .frame(minWidth: 820, minHeight: 520)
                .onAppear { store.start(delegate: delegate) }
        }
        .defaultSize(width: 1120, height: 780)
        .commands {
            CommandGroup(after: .appInfo) {
                Button(tr("Проверить обновления…", "Check for Updates…")) { updater.check(userInitiated: true) }
            }
            CommandGroup(replacing: .appSettings) {
                SettingsButton(store: store)
            }
            CommandGroup(replacing: .newItem) {
                Button(tr("Добавить проект…", "Add Project…")) { store.chooseFolder() }
                    .keyboardShortcut("o")
            }
            CommandGroup(after: .sidebar) {
                Button(tr("Обновить", "Refresh")) { store.refresh() }
                    .keyboardShortcut("r")
            }
        }

        // Обычное окно, а не сцена Settings: его можно открыть из кода сразу на нужном проекте.
        Window(tr("Настройки", "Settings"), id: SettingsView.windowID) {
            SettingsView()
                .environmentObject(store)
                .environmentObject(updater)
        }
        .windowResizability(.contentSize)
        .defaultPosition(.center)
    }
}

/// Пункт «Настройки…» в меню приложения.
struct SettingsButton: View {
    @Environment(\.openWindow) private var openWindow
    let store: AppStore

    var body: some View {
        Button(tr("Настройки…", "Settings…")) {
            store.showSettings(for: store.selection?.project)
            openWindow(id: SettingsView.windowID)
        }
        .keyboardShortcut(",")
    }
}

struct SettingsView: View {
    static let windowID = "settings"
    /// Пункт боковой панели с общими настройками. Остальные пункты — пути проектов.
    static let generalID = "general"

    @EnvironmentObject private var store: AppStore
    /// Смена языка перерисовывает окно: строки берутся из tr().
    @AppStorage(Lang.key) private var language = Lang.systemChoice

    private var selected: String {
        if let item = store.settingsItem, item == Self.generalID || store.projects.contains(item) { return item }
        return store.projects.first ?? Self.generalID
    }

    var body: some View {
        HStack(spacing: 0) {
            VStack(spacing: 0) {
                List(selection: Binding(get: { selected }, set: { store.settingsItem = $0 })) {
                    Label(tr("Общие", "General"), systemImage: "gearshape")
                        .tag(Self.generalID)
                    Section(tr("Проекты", "Projects")) {
                        ForEach(store.projects, id: \.self) { project in
                            HStack(spacing: 6) {
                                Label(store.displayName(project), systemImage: "folder")
                                    .lineLimit(1)
                                Spacer(minLength: 4)
                                if store.listing(project)?.rulesOutdated == true {
                                    Image(systemName: "arrow.triangle.2.circlepath")
                                        .foregroundStyle(.orange)
                                        .help(tr("Инструкции для агента устарели", "Agent instructions are out of date"))
                                }
                            }
                            .tag(project)
                        }
                    }
                }
                .listStyle(.sidebar)
                let outdated = store.outdatedProjects.count
                if outdated > 1 {
                    Divider()
                    Button(tr("Обновить во всех: \(outdated)", "Update all: \(outdated)")) { store.updateAllRules() }
                        .padding(10)
                        .help(tr("Обновить инструкции для агента во всех проектах, где они устарели",
                                 "Update agent instructions in every project where they are out of date"))
                }
            }
            .frame(width: 220)
            Divider()
            if selected == Self.generalID {
                GeneralSettings()
            } else {
                ProjectSettings(project: selected)
            }
        }
        .id(language)
        .frame(width: 760, height: 520)
    }
}

/// Подпись под секцией формы. По умолчанию macOS выравнивает её вправо, а текст здесь длинный.
struct FormNote: View {
    let text: String

    init(_ text: String) {
        self.text = text
    }

    var body: some View {
        Text(text)
            .font(.caption)
            .foregroundStyle(.secondary)
            .multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, alignment: .leading)
            .fixedSize(horizontal: false, vertical: true)
    }
}

struct GeneralSettings: View {
    @AppStorage(Lang.key) private var language = Lang.systemChoice
    @EnvironmentObject private var updater: Updater

    var body: some View {
        Form {
            Section {
                Picker(tr("Язык интерфейса", "Interface language"), selection: $language) {
                    Text(tr("Как в системе", "System")).tag(Lang.systemChoice)
                    Text("English").tag(Lang.en.rawValue)
                    Text("Русский").tag(Lang.ru.rawValue)
                }
            } footer: {
                FormNote(tr(
                    "Меню приложения сменят язык после перезапуска. Язык, на котором агенты пишут журнал, у каждого проекта свой: он в настройках проекта.",
                    "The app menus switch language after a restart. The language agents write the log in is set per project, in the project's settings."
                ))
            }
            Section {
                LabeledContent(tr("Версия", "Version"), value: Updater.currentVersion)
                Toggle(tr("Проверять обновления автоматически", "Check for updates automatically"), isOn: Binding(
                    get: { updater.autoCheck },
                    set: { updater.autoCheck = $0 }
                ))
                HStack {
                    Button(tr("Проверить сейчас", "Check Now")) { updater.check(userInitiated: true) }
                    if let release = updater.available {
                        Button(tr("Установить \(release.version)…", "Install \(release.version)…")) { updater.showRelease = true }
                    }
                    Spacer()
                    UpdateStatus()
                }
            } header: {
                Text(tr("Обновления", "Updates"))
            } footer: {
                FormNote(tr(
                    "Приложение спрашивает GitHub о последнем релизе не чаще раза в шесть часов. Новая версия ставится, только если подписана тем же разработчиком.",
                    "The app asks GitHub for the latest release at most every six hours. A new version is installed only if it is signed by the same developer."
                ))
            }
        }
        .formStyle(.grouped)
        .onChange(of: language) { Lang.apply(choice: $0) }
    }
}

struct ProjectSettings: View {
    @EnvironmentObject private var store: AppStore
    let project: String

    @State private var installLanguage = Lang.current

    private var busy: Bool { store.installing.contains(project) }

    var body: some View {
        Form {
            Section {
                LabeledContent(tr("Папка", "Folder")) {
                    HStack(spacing: 8) {
                        Text(project)
                            .lineLimit(1)
                            .truncationMode(.middle)
                            .textSelection(.enabled)
                        Button(tr("Показать", "Show")) {
                            NSWorkspace.shared.selectFile(nil, inFileViewerRootedAtPath: project)
                        }
                        .controlSize(.small)
                    }
                }
            } header: {
                Text(store.displayName(project)).font(.headline)
            }

            switch store.states[project] {
            case .loaded(let listing) where listing.initialized:
                journal(listing)
                instructions(listing)
            case .loaded:
                install
            case .failed(let message):
                Section { Text(message).foregroundStyle(.secondary) }
            case .loading, nil:
                Section { ProgressView().frame(maxWidth: .infinity) }
            }

            Section {
                Button(tr("Убрать из списка", "Remove from List"), role: .destructive) { store.remove(project) }
            } footer: {
                FormNote(tr("Папка и журнал останутся на месте, проект пропадёт только из приложения.",
                            "The folder and the log stay where they are; the project only disappears from the app."))
            }
        }
        .formStyle(.grouped)
        .disabled(busy)
        .overlay(alignment: .topTrailing) {
            if busy { ProgressView().controlSize(.small).padding(14) }
        }
    }

    private func journal(_ listing: Listing) -> some View {
        Section {
            Picker(tr("Язык записей", "Entry language"), selection: Binding(
                get: { Lang(rawValue: listing.journalLanguage ?? "en") ?? .en },
                set: { store.setJournalLanguage(project, $0) }
            )) {
                Text("English").tag(Lang.en)
                Text("Русский").tag(Lang.ru)
            }
        } header: {
            Text(tr("Журнал", "Log"))
        } footer: {
            FormNote(tr(
                "На этом языке агенты пишут решения и ставятся отметки. Уже написанные записи остаются на своём языке. Правила для агента всегда на английском.",
                "Agents write decisions and marks are added in this language. Existing entries keep their language. Agent rules are always in English."
            ))
        }
    }

    private func instructions(_ listing: Listing) -> some View {
        Section {
            if listing.rulesOutdated == true {
                Label(
                    tr("Устарели: в проекте версия \(listing.rulesVersion ?? 0), в приложении \(listing.kitVersion ?? 0)",
                       "Out of date: version \(listing.rulesVersion ?? 0) in the project, \(listing.kitVersion ?? 0) in the app"),
                    systemImage: "arrow.triangle.2.circlepath"
                )
                .foregroundStyle(.orange)
                if let changes = listing.rulesChanges, !changes.isEmpty {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(tr("Что нового", "What's new")).font(.system(size: 12, weight: .semibold))
                        ForEach(changes, id: \.self) { change in
                            Text("• \(change)")
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    .font(.system(size: 12))
                }
                Button(tr("Обновить инструкции", "Update instructions")) { store.updateRules(project) }
            } else {
                Label(tr("Актуальны, версия \(listing.kitVersion ?? 0)", "Up to date, version \(listing.kitVersion ?? 0)"),
                      systemImage: "checkmark.circle")
            }
            LabeledContent(tr("Блок правил", "Rules block")) {
                Text((listing.agentFiles ?? []).isEmpty ? "—" : (listing.agentFiles ?? []).joined(separator: ", "))
            }
        } header: {
            Text(tr("Инструкции для агента", "Agent instructions"))
        } footer: {
            FormNote(tr(
                "Обновление и смена языка сразу коммитятся отдельным коммитом. В него попадают только правила журнала и блок правил в файлах агентов; чужие незакоммиченные правки остаются как были.",
                "Updates and language changes are committed right away in a separate commit. It holds only the log rules and the rules block in the agent files; other uncommitted changes stay as they were."
            ))
        }
    }

    private var install: some View {
        Section {
            Picker(tr("Язык записей", "Entry language"), selection: $installLanguage) {
                Text("English").tag(Lang.en)
                Text("Русский").tag(Lang.ru)
            }
            Button(tr("Установить журнал решений", "Install the decision log")) {
                store.installJournal(project, language: installLanguage)
            }
        } header: {
            Text(tr("Журнала ещё нет", "No log yet"))
        } footer: {
            FormNote(tr(
                "Установка создаст папку decisions с правилами для агентов, допишет короткий блок в AGENTS.md и CLAUDE.md и закоммитит это отдельным коммитом.",
                "Installing creates a decisions folder with rules for agents, adds a short block to AGENTS.md and CLAUDE.md, and commits that in a separate commit."
            ))
        }
    }
}
