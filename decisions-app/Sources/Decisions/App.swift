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

    var body: some Scene {
        Window("Решения", id: "main") {
            ContentView()
                .environmentObject(store)
                .frame(minWidth: 820, minHeight: 520)
                .onAppear { store.start(delegate: delegate) }
        }
        .defaultSize(width: 1120, height: 780)
        .commands {
            CommandGroup(replacing: .newItem) {
                Button("Добавить проект…") { store.chooseFolder() }
                    .keyboardShortcut("o")
            }
            CommandGroup(after: .sidebar) {
                Button("Обновить") { store.refresh() }
                    .keyboardShortcut("r")
            }
        }
    }
}
