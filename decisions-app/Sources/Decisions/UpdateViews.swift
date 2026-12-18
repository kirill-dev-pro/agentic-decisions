import AppKit
import SwiftUI

/// Строка внизу бокового меню, когда на GitHub есть версия новее.
struct UpdateRow: View {
    @EnvironmentObject private var updater: Updater

    var body: some View {
        switch updater.state {
        case .available(let release):
            Button {
                updater.showRelease = true
            } label: {
                Label(tr("Новая версия \(release.version)", "New version \(release.version)"), systemImage: "arrow.down.circle.fill")
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .foregroundStyle(Color.accentColor)
            .padding(.horizontal, 16)
            .padding(.top, 10)
            .help(tr("Что нового и установка", "What's new and install"))
        case .installing:
            HStack(spacing: 8) {
                ProgressView().controlSize(.small)
                Text(tr("Ставлю новую версию…", "Installing the new version…"))
                    .foregroundStyle(.secondary)
                Spacer()
            }
            .padding(.horizontal, 16)
            .padding(.top, 10)
        default:
            EmptyView()
        }
    }
}

/// Короткое состояние проверки для настроек.
struct UpdateStatus: View {
    @EnvironmentObject private var updater: Updater

    var body: some View {
        switch updater.state {
        case .checking, .installing:
            ProgressView().controlSize(.small)
        case .upToDate:
            Text(tr("Последняя версия", "Up to date")).foregroundStyle(.secondary)
        case .available(let release):
            Text(tr("Есть \(release.version)", "\(release.version) is out")).foregroundStyle(Color.accentColor)
        case .failed:
            Text(tr("Не удалось проверить", "Couldn't check")).foregroundStyle(.secondary)
        case .idle:
            EmptyView()
        }
    }
}

/// Что нового в версии и кнопка установки.
struct UpdateSheet: View {
    @EnvironmentObject private var updater: Updater
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            if let release = updater.available {
                HStack(spacing: 12) {
                    Image(nsImage: NSApp.applicationIconImage)
                        .resizable()
                        .frame(width: 48, height: 48)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(tr("Вышла версия \(release.version)", "Version \(release.version) is out"))
                            .font(.title3.bold())
                        Text(tr("У тебя \(Updater.currentVersion)", "You have \(Updater.currentVersion)"))
                            .foregroundStyle(.secondary)
                    }
                }
                ScrollView {
                    Text(notes(release.notes))
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .textSelection(.enabled)
                        .padding(12)
                }
                .frame(minHeight: 120, maxHeight: 260)
                .background(RoundedRectangle(cornerRadius: 8).fill(Color.primary.opacity(0.05)))
                Text(tr(
                    "Приложение скачает новую версию с GitHub, проверит подпись разработчика, заменит себя и перезапустится.",
                    "The app downloads the new version from GitHub, checks the developer signature, replaces itself and restarts."
                ))
                .font(.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
                HStack {
                    Link(tr("Страница релиза", "Release page"), destination: release.page)
                    Spacer()
                    Button(tr("Позже", "Later")) { dismiss() }
                        .keyboardShortcut(.cancelAction)
                    Button(tr("Установить и перезапустить", "Install and Restart")) {
                        updater.install()
                        dismiss()
                    }
                    .keyboardShortcut(.defaultAction)
                }
            } else {
                Text(tr("Новых версий нет.", "No new version."))
                Button("OK") { dismiss() }
            }
        }
        .padding(20)
        .frame(width: 480)
    }

    /// Описание релиза написано в Markdown.
    private func notes(_ text: String) -> AttributedString {
        let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        return (try? AttributedString(markdown: text.isEmpty ? tr("Описания нет.", "No description.") : text, options: options))
            ?? AttributedString(text)
    }
}
