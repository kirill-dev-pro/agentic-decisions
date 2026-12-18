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
    /// Читаем настройку здесь, чтобы меню и заголовок окна сменили язык вместе с остальным.
    @AppStorage(Lang.key) private var language = Lang.systemChoice

    var body: some Scene {
        Window(tr("Решения", "Decisions"), id: "main") {
            ContentView()
                .environmentObject(store)
                .frame(minWidth: 820, minHeight: 520)
                .onAppear { store.start(delegate: delegate) }
        }
        .defaultSize(width: 1120, height: 780)
        .commands {
            CommandGroup(replacing: .newItem) {
                Button(tr("Добавить проект…", "Add Project…")) { store.chooseFolder() }
                    .keyboardShortcut("o")
            }
            CommandGroup(after: .sidebar) {
                Button(tr("Обновить", "Refresh")) { store.refresh() }
                    .keyboardShortcut("r")
            }
        }

        Settings {
            SettingsView()
        }
    }
}

struct SettingsView: View {
    @AppStorage(Lang.key) private var language = Lang.systemChoice

    var body: some View {
        Form {
            Picker(tr("Язык интерфейса", "Interface language"), selection: $language) {
                Text(tr("Как в системе", "System")).tag(Lang.systemChoice)
                Text("English").tag(Lang.en.rawValue)
                Text("Русский").tag(Lang.ru.rawValue)
            }
            Text(tr(
                "Меню приложения сменят язык после перезапуска. Язык, на котором агенты пишут журнал, у каждого проекта свой: его меняют правым щелчком по проекту в списке.",
                "The app menus switch language after a restart. The language agents write the log in is set per project: right-click the project in the list to change it."
            ))
            .font(.caption)
            .foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
        }
        .padding(20)
        .frame(width: 420)
        .onChange(of: language) { Lang.apply(choice: $0) }
    }
}
