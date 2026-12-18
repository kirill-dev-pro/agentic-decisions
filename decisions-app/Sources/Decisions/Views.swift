import AppKit
import SwiftUI
import UniformTypeIdentifiers

// MARK: окно

struct ContentView: View {
    @EnvironmentObject private var store: AppStore
    @EnvironmentObject private var updater: Updater
    @Environment(\.openWindow) private var openWindow

    private var branch: String? {
        store.selection.flatMap { store.listing($0.project)?.branch }
    }

    /// Смена языка перерисовывает окно целиком: строки берутся из tr(), а не из окружения.
    @AppStorage(Lang.key) private var language = Lang.systemChoice

    var body: some View {
        NavigationSplitView {
            Sidebar()
                .navigationSplitViewColumnWidth(min: 240, ideal: 320, max: 480)
        } detail: {
            DetailView()
        }
        .id(language)
        .navigationTitle(store.selection.map { store.displayName($0.project) } ?? tr("Решения", "Decisions"))
        .navigationSubtitle(branch.map { tr("ветка \($0)", "branch \($0)") } ?? "")
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button {
                    store.refresh()
                } label: {
                    Label(tr("Обновить", "Refresh"), systemImage: "arrow.clockwise")
                }
                .help(tr("Обновить (⌘R)", "Refresh (⌘R)"))
                .disabled(store.projects.isEmpty)
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
            store.refresh()
            updater.checkIfDue()
        }
        .sheet(isPresented: $updater.showRelease) { UpdateSheet() }
        .onAppear {
            // Приложение, запущенное не щелчком, может так и не стать активным: проверяем и при открытии окна.
            updater.checkIfDue()
            // Служебный запуск для снимка окна настроек: --settings.
            if CommandLine.arguments.contains("--settings") { openWindow(id: SettingsView.windowID) }
        }
        .onDrop(of: [UTType.fileURL], isTargeted: nil, perform: openDropped)
        .alert(
            store.notice?.title ?? "",
            isPresented: Binding(get: { store.notice != nil }, set: { if !$0 { store.notice = nil } })
        ) {
            Button("OK") {}
        } message: {
            Text(store.notice?.message ?? "")
        }
    }

    private func openDropped(_ providers: [NSItemProvider]) -> Bool {
        guard let provider = providers.first else { return false }
        let store = store
        _ = provider.loadObject(ofClass: URL.self) { url, _ in
            guard let url else { return }
            Task { @MainActor in store.open(url.path) }
        }
        return true
    }
}

// MARK: боковое меню

/// Проекты раскрываются, под каждым лежат его пункты.
struct Sidebar: View {
    @EnvironmentObject private var store: AppStore
    @EnvironmentObject private var updater: Updater

    var body: some View {
        List(selection: Binding(get: { store.selection }, set: { store.select($0) })) {
            Section(tr("Проекты", "Projects")) {
                ForEach(store.projects, id: \.self) { project in
                    DisclosureGroup(
                        isExpanded: Binding(
                            get: { store.expanded.contains(project) },
                            set: { store.setExpanded(project, $0) }
                        )
                    ) {
                        ProjectItems(project: project)
                    } label: {
                        ProjectRow(project: project)
                    }
                }
            }
        }
        .listStyle(.sidebar)
        .safeAreaInset(edge: .bottom, spacing: 0) {
          VStack(spacing: 0) {
            UpdateRow()
            Button {
                store.chooseFolder()
            } label: {
                Label(tr("Добавить проект", "Add Project"), systemImage: "plus.circle")
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .foregroundStyle(.secondary)
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .help(tr("Добавить проект (⌘O)", "Add Project (⌘O)"))
          }
        }
        // Ответ на проверку обновлений, которую человек запустил сам. Отдельно от alert окна,
        // чтобы два alert на одном виде не мешали друг другу.
        .alert(
            tr("Обновления", "Updates"),
            isPresented: Binding(get: { updater.message != nil }, set: { if !$0 { updater.message = nil } })
        ) {
            Button("OK") {}
        } message: {
            Text(updater.message ?? "")
        }
    }
}

struct ProjectRow: View {
    @EnvironmentObject private var store: AppStore
    @Environment(\.openWindow) private var openWindow
    let project: String

    private var isExpanded: Bool { store.expanded.contains(project) }

    /// Решения, которые человек ещё не открывал. Видно у свёрнутого проекта: у раскрытого новые задачи отмечены сами.
    private var fresh: Int {
        isExpanded ? 0 : store.freshCount(project)
    }

    private var failed: Bool {
        if case .failed = store.states[project] { return true }
        return false
    }

    var body: some View {
        HStack(spacing: 6) {
            Text(store.displayName(project))
                .font(.system(size: 13, weight: .medium))
                .lineLimit(1)
            if failed {
                Image(systemName: "exclamationmark.triangle")
                    .font(.system(size: 11))
                    .foregroundStyle(.secondary)
            }
            if store.listing(project)?.rulesOutdated == true {
                Image(systemName: "arrow.triangle.2.circlepath")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(.orange)
                    .help(tr("Инструкции для агента устарели: обновить можно в настройках проекта",
                             "Agent instructions are out of date: update them in the project settings"))
            }
            Spacer(minLength: 4)
            if fresh > 0 {
                Text("\(fresh)")
                    .font(.system(size: 11, weight: .medium))
                    .monospacedDigit()
                    .foregroundStyle(.secondary)
                    .help(tr("Новых решений: \(fresh)", "New decisions: \(fresh)"))
            }
        }
        .padding(.vertical, 2)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
        .onTapGesture { store.setExpanded(project, !isExpanded) }
        .help(project)
        .contextMenu {
            Button(tr("Показать в Finder", "Show in Finder")) {
                NSWorkspace.shared.selectFile(nil, inFileViewerRootedAtPath: project)
            }
            Button(tr("Настройки проекта…", "Project Settings…")) {
                store.showSettings(for: project)
                openWindow(id: SettingsView.windowID)
            }
            Divider()
            Button(tr("Убрать из списка", "Remove from List")) { store.remove(project) }
        }
    }
}

struct ProjectItems: View {
    @EnvironmentObject private var store: AppStore
    let project: String

    var body: some View {
        switch store.states[project] {
        case .loaded(let listing):
            if listing.initialized {
                items(listing)
            } else {
                stub(AppStore.installID, symbol: "book.closed", title: tr("Журнала ещё нет", "No log yet"))
            }
        case .failed:
            stub(AppStore.errorID, symbol: "exclamationmark.triangle", title: tr("Не удалось прочитать", "Couldn't read"))
        case .loading, nil:
            Text(tr("Читаю…", "Reading…"))
                .font(.system(size: 11))
                .foregroundStyle(.secondary)
        }
    }

    /// Под проектом лежит его журнал: по строке на задачу, в которой принимались решения.
    @ViewBuilder private func items(_ listing: Listing) -> some View {
        let shown = store.fullList.contains(project) ? listing.tasks : Array(listing.tasks.prefix(AppStore.tasksPreview))

        if listing.tasks.isEmpty {
            stub(AppStore.emptyID, symbol: "book.closed", title: tr("Решений пока нет", "No decisions yet"))
        }
        ForEach(shown) { task in
            let isNew = store.isNew(task, in: project)
            ItemRow(
                symbol: nil,
                title: task.title,
                subtitle: [Dates.row(task.date), Words.decisions(task.records), Words.redo(task.redo ?? 0)]
                    .compactMap { $0 }.joined(separator: " · "),
                strong: isNew,
                muted: false,
                selected: isSelected(task.id),
                hint: [
                    Dates.full(task.date),
                    task.uncommitted ? tr("Ещё не закоммичено", "Not committed yet") : nil,
                    task.preview.isEmpty ? nil : task.preview,
                ].compactMap { $0 }.joined(separator: "\n")
            )
            .tag(Selection(project: project, item: task.id))
        }
        if shown.count < listing.tasks.count {
            Button(tr("Показать ещё \(listing.tasks.count - shown.count)", "Show \(listing.tasks.count - shown.count) more")) { store.showAllTasks(project) }
                .buttonStyle(.plain)
                .font(.system(size: 11))
                .foregroundStyle(.secondary)
                .padding(.leading, 20)
        }
        if !listing.items.isEmpty {
            branches(listing.items)
        }
    }

    /// Работа, которой ещё нет в основной ветке. Свёрнута: кто работает в одной ветке, её не раскрывает.
    private func branches(_ items: [ReviewItem]) -> some View {
        let isOpen = store.branchesOpen.contains(project)
        return DisclosureGroup(
            isExpanded: Binding(get: { isOpen }, set: { store.setBranchesOpen(project, $0) })
        ) {
            ForEach(items) { item in
                ItemRow(
                    symbol: "arrow.triangle.branch",
                    title: item.title,
                    // Про ветку человеку важно, давно ли её трогали и есть ли в ней что читать.
                    subtitle: [Dates.ago(item.date), (item.records ?? 0) > 0 ? Words.decisions(item.records ?? 0) : tr("решений нет", "no decisions")]
                        .compactMap { $0 }.joined(separator: " · "),
                    strong: false,
                    // Ветка, которую давно не трогали, не должна выглядеть как живая работа.
                    muted: Dates.isOlder(item.date, thanDays: 14),
                    selected: isSelected(item.id),
                    hint: [item.meta, item.preview.isEmpty ? nil : item.preview].compactMap { $0 }.joined(separator: "\n")
                )
                .tag(Selection(project: project, item: item.id))
            }
        } label: {
            HStack(spacing: 6) {
                Text(tr("Ветки", "Branches"))
                    .font(.system(size: 13))
                Spacer(minLength: 4)
                Text("\(items.count)")
                    .font(.system(size: 11, weight: .medium))
                    .monospacedDigit()
            }
            .foregroundStyle(.secondary)
            .padding(.vertical, 2)
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
            .onTapGesture { store.setBranchesOpen(project, !isOpen) }
            .help(tr("Работа, которой ещё нет в основной ветке", "Work that isn't in the main branch yet"))
        }
    }

    private func isSelected(_ item: String) -> Bool {
        store.selection == Selection(project: project, item: item)
    }

    private func stub(_ id: String, symbol: String, title: String) -> some View {
        ItemRow(symbol: symbol, title: title, subtitle: "", strong: false, muted: false, selected: isSelected(id), hint: "")
            .tag(Selection(project: project, item: id))
    }
}

/// Одна строка под проектом: название и под ним мелкая строка с датой и числом решений.
struct ItemRow: View {
    /// Значок пункта. У задач его нет: на этом месте точка, если в задаче есть непрочитанное.
    let symbol: String?
    let title: String
    let subtitle: String
    /// Непрочитанное: жирное название и точка.
    let strong: Bool
    /// Давно не менялось: название серое.
    let muted: Bool
    let selected: Bool
    let hint: String

    private var tint: AnyShapeStyle {
        if selected { return AnyShapeStyle(.primary) }
        return muted ? AnyShapeStyle(.tertiary) : AnyShapeStyle(Color.accentColor)
    }

    var body: some View {
        HStack(alignment: .top, spacing: 6) {
            // Место под значок занято всегда, иначе названия прочитанных задач съезжают влево.
            ZStack {
                if let symbol {
                    Image(systemName: symbol)
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(tint)
                } else if strong {
                    Circle().fill(tint).frame(width: 6, height: 6)
                }
            }
            .frame(width: 14, height: 16)
            VStack(alignment: .leading, spacing: 1) {
                Text(title)
                    .font(.system(size: 13, weight: strong ? .semibold : .regular))
                    .foregroundStyle(muted && !selected ? .secondary : .primary)
                    // Название задачи — главное в строке, ему можно занять две. Имя ветки режем посередине:
                    // у веток одного агента начало одинаковое, различается хвост.
                    .lineLimit(symbol == nil ? 2 : 1)
                    .truncationMode(symbol == nil ? .tail : .middle)
                    .fixedSize(horizontal: false, vertical: true)
                if !subtitle.isEmpty {
                    Text(subtitle)
                        .font(.system(size: 11))
                        .monospacedDigit()
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(.vertical, 3)
        .help(hint)
    }
}

// MARK: страница справа

struct DetailView: View {
    @EnvironmentObject private var store: AppStore

    var body: some View {
        page
            // Новый пункт списка — новая страница, прокрутка начинается сверху.
            .id(store.selection)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Color(nsColor: .textBackgroundColor))
    }

    @ViewBuilder private var page: some View {
        if let error = store.openError {
            MessageView(symbol: "exclamationmark.triangle", title: tr("Не получилось открыть проект", "Couldn't open the project"), text: error)
        } else if let selection = store.selection {
            switch store.states[selection.project] {
            case .failed(let message):
                MessageView(symbol: "exclamationmark.triangle", title: tr("Не получилось прочитать проект", "Couldn't read the project"), text: message)
            case .loaded(let listing) where !listing.initialized:
                InstallView(project: selection.project, listing: listing)
            case .loaded where selection.item == AppStore.emptyID:
                MessageView(
                    symbol: "book.closed",
                    title: tr("Решений пока нет", "No decisions yet"),
                    text: tr(
                        "Журнал установлен, но записей в нём ещё нет. Задача появится здесь, когда агент примет решение, которое стоит записать.",
                        "The log is installed but has no entries yet. A task will show up here once an agent makes a decision worth recording."
                    )
                )
            default:
                report
            }
        } else if store.projects.isEmpty {
            WelcomeView()
        } else {
            Color.clear
        }
    }

    @ViewBuilder private var report: some View {
        switch store.detail {
        case .empty:
            Color.clear
        case .loading:
            ProgressView()
        case .failed(let message):
            MessageView(symbol: "exclamationmark.triangle", title: tr("Не получилось построить отчёт", "Couldn't build the report"), text: message)
        case .report(let report):
            if let task = store.selectedTask, let project = store.selection?.project {
                TaskPage(project: project, caption: caption(for: task), report: report)
            } else {
                ReportView(
                    title: store.selectedItem?.title ?? report.project,
                    caption: store.selectedItem?.range ?? "\(report.base) → \(report.target)",
                    report: report
                )
            }
        }
    }

    private func caption(for task: TaskItem) -> String {
        [Dates.full(task.date), task.uncommitted ? tr("ещё не закоммичено", "not committed yet") : nil].compactMap { $0 }.joined(separator: " · ")
    }
}

/// Страница задачи: постановка, все её решения и то, что замечено в изменениях рядом с ней.
struct TaskPage: View {
    @EnvironmentObject private var store: AppStore
    let project: String
    let caption: String
    let report: Report

    var body: some View {
        Page {
            if store.listing(project)?.rulesOutdated == true {
                RulesBanner(project: project)
            }
            if let task = report.tasks.first {
                let groups = Review.groups(task.records)
                PageHeader(caption: caption, title: task.title, summary: nil)
                if !task.statement.isEmpty {
                    Statement(text: task.statement)
                        .padding(.top, 20)
                }
                // Записи делятся по тому, кто должен что-то сделать: человек, агент или никто.
                RecordGroup(
                    title: tr("Стоит посмотреть", "Worth a look"),
                    note: tr(
                        "Агент выбрал сам: варианты не сравнивал и человека не спрашивал.",
                        "The agent chose on its own, without comparing options or asking anyone."
                    ),
                    records: groups.look,
                    markable: true
                )
                RecordGroup(
                    title: tr("Ждёт агента", "Waiting for the agent"),
                    note: tr(
                        "Отмечено «переделать». В начале следующей сессии агент спросит, что с этим делать.",
                        "Marked for redo. At the start of its next session the agent will ask what to do about it."
                    ),
                    records: groups.waiting,
                    markable: true
                )
                RecordGroup(
                    title: tr("Для сведения", "For the record"),
                    note: tr(
                        "Решено разработчиком или командой, проверено агентом, упирается во внешнее ограничение или уже согласовано.",
                        "Decided by the developer or the team, tested by the agent, bound by an external constraint, or already agreed."
                    ),
                    records: groups.rest,
                    markable: true
                )
            }
            Diagnostics(report: report)
            if !report.stats.files.isEmpty {
                CodeFiles(stats: report.stats)
            }
        }
    }
}

enum Review {
    /// Ждёт человека: агент решил сам, и человек ещё не ответил. Ждёт агента: просили переделать.
    static func groups(_ records: [Record]) -> (look: [Record], waiting: [Record], rest: [Record]) {
        var look: [Record] = []
        var waiting: [Record] = []
        var rest: [Record] = []
        for record in records {
            if record.redoOpen == true {
                waiting.append(record)
            } else if record.review == nil, record.supersededBy == nil, Basis.needsLook(record.basisType) {
                look.append(record)
            } else {
                rest.append(record)
            }
        }
        return (look, waiting, rest)
    }
}

/// Инструкции для агента в проекте старее тех, что принесло приложение.
struct RulesBanner: View {
    @EnvironmentObject private var store: AppStore
    @Environment(\.openWindow) private var openWindow
    let project: String

    private var changes: [String] { store.listing(project)?.rulesChanges ?? [] }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Image(systemName: "arrow.triangle.2.circlepath")
                    .foregroundStyle(.orange)
                Text(tr("Приложение принесло новые инструкции для агента", "The app has new instructions for the agent"))
                    .font(.system(size: 12, weight: .semibold))
                Spacer(minLength: 8)
                Button(tr("Настройки…", "Settings…")) {
                    store.showSettings(for: project)
                    openWindow(id: SettingsView.windowID)
                }
                .controlSize(.small)
                Button(tr("Обновить", "Update")) { store.updateRules(project) }
                    .controlSize(.small)
                    .disabled(store.installing.contains(project))
                    .help(tr(
                        "Перепишет правила и копию утилиты в папке журнала и закоммитит их отдельным коммитом. Записи не меняются.",
                        "Rewrites the rules and the tool copy in the log folder and commits them separately. Entries stay as they are."
                    ))
            }
            ForEach(changes, id: \.self) { change in
                Text("• \(change)")
                    .font(.system(size: 12))
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.leading, 26)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
        .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(Color.orange.opacity(0.12)))
        .padding(.bottom, 14)
    }
}

struct RecordGroup: View {
    let title: String
    let note: String
    let records: [Record]
    var markable = false

    var body: some View {
        if !records.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                VStack(alignment: .leading, spacing: 3) {
                    Text("\(title) · \(records.count)")
                        .font(.system(size: 13, weight: .semibold))
                    Text(note)
                        .font(.system(size: 12))
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(.bottom, 2)
                ForEach(records) { RecordCard(record: $0, markable: markable) }
            }
            .padding(.top, 30)
        }
    }
}

/// Страница ветки: решения, которых ещё нет в основной ветке.
struct ReportView: View {
    let title: String
    let caption: String
    let report: Report

    var body: some View {
        Page {
            PageHeader(caption: caption, title: title, summary: report.stats.line)
            BasisPills(records: report.tasks.flatMap(\.records))

            if report.tasks.isEmpty {
                Text(tr("В этих изменениях решений нет.", "There are no decisions in these changes."))
                    .foregroundStyle(.secondary)
                    .padding(.top, 26)
            }
            ForEach(report.tasks) { TaskSection(task: $0) }

            Diagnostics(report: report)
            if !report.stats.files.isEmpty {
                CodeFiles(stats: report.stats)
            }
        }
    }
}

/// Что стоит перепроверить: изменения без записи и замечания к самим записям.
struct Diagnostics: View {
    let report: Report

    var body: some View {
        if !report.triggers.isEmpty {
            SectionTitle(tr("Возможно, решено молча", "Possibly decided silently"))
            ForEach(report.triggers) { trigger in
                MarkRow(
                    symbol: trigger.mentionedIn == nil ? "questionmark.circle.fill" : "checkmark.circle.fill",
                    color: trigger.mentionedIn == nil ? .orange : .green,
                    text: trigger.text + " — " + (trigger.mentionedIn.map { tr("упомянуто в «\($0)»", "mentioned in “\($0)”") } ?? tr("записи нет", "no entry")),
                    detail: trigger.location
                )
            }
        }

        if !report.issues.isEmpty || !report.notes.isEmpty {
            SectionTitle(tr("Замечания", "Issues"))
            ForEach(Array(report.issues.enumerated()), id: \.offset) { _, issue in
                MarkRow(
                    symbol: issue.level == "error" ? "xmark.circle.fill" : "exclamationmark.triangle.fill",
                    color: issue.level == "error" ? .red : .yellow,
                    text: (issue.heading.map { tr("«\($0)»", "“\($0)”") } ?? issue.file) + ": " + issue.msg,
                    detail: nil
                )
            }
            ForEach(report.notes, id: \.self) { note in
                MarkRow(symbol: "exclamationmark.triangle.fill", color: .yellow, text: note, detail: nil)
            }
        }
    }
}

struct Page<Content: View>: View {
    private let content: Content

    init(@ViewBuilder content: () -> Content) {
        self.content = content()
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) { content }
                .frame(maxWidth: 720, alignment: .leading)
                .padding(.horizontal, 36)
                .padding(.top, 14)
                .padding(.bottom, 40)
                .frame(maxWidth: .infinity)
        }
    }
}

/// Мелкая строка по центру и крупный заголовок под ней, как у заметки.
struct PageHeader: View {
    let caption: String
    let title: String
    let summary: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(caption)
                .font(.system(size: 11))
                .foregroundStyle(.tertiary)
                .frame(maxWidth: .infinity, alignment: .center)
                .padding(.bottom, 20)
            Text(title)
                .font(.system(size: 26, weight: .bold))
                .fixedSize(horizontal: false, vertical: true)
            if let summary {
                Text(summary)
                    .font(.system(size: 12))
                    .foregroundStyle(.secondary)
                    .padding(.top, 6)
            }
        }
        .textSelection(.enabled)
    }
}

struct TaskSection: View {
    let task: TaskGroup

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(task.title)
                .font(.system(size: 17, weight: .semibold))
            if !task.statement.isEmpty { Statement(text: task.statement) }
            ForEach(task.records) { RecordCard(record: $0, markable: false) }
        }
        .padding(.top, 32)
    }
}

/// Постановка — слова человека, поэтому оформлена как цитата.
struct Statement: View {
    let text: String

    var body: some View {
        Text(text)
            .font(.system(size: 13))
            .foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
            .textSelection(.enabled)
            .padding(.leading, 13)
            .overlay(alignment: .leading) {
                RoundedRectangle(cornerRadius: 1.5).fill(.quaternary).frame(width: 3)
            }
            .padding(.bottom, 4)
    }
}

enum Basis {
    /// Те же названия агент пишет в журнале. Старые записи с прежними названиями
    /// («пробовал», «по умолчанию») утилита приводит к тем же типам.
    static func name(_ type: String) -> String {
        switch type {
        case "developer": return tr("решено разработчиком", "developer's decision")
        case "team": return tr("решено командой", "team's decision")
        case "human": return tr("решено человеком", "decided by a person")
        case "tried": return tr("проверено агентом", "tested by agent")
        case "constraint": return tr("внешнее ограничение", "external constraint")
        case "default": return tr("агент решил сам", "agent's decision")
        default: return tr("основание не указано", "no basis given")
        }
    }

    static func hint(_ type: String) -> String {
        switch type {
        case "developer":
            return tr("Так сказал разработчик в разговоре с агентом. В основании его слова.",
                      "The developer said so while working with the agent. The basis quotes their words.")
        case "team":
            return tr("Решение пришло от команды. В основании написано, кто, когда и где это сказал.",
                      "The decision came from the team. The basis says who said it, when and where.")
        case "human":
            return tr("Так сказал человек. Запись сделана по прежним правилам: разработчик это был или команда, в ней не различается.",
                      "A person said so. The entry follows the old rules, which didn't tell the developer from the team.")
        case "tried":
            return tr("Агент запустил другой вариант, и тот не подошёл. В основании написано, что произошло.",
                      "The agent ran another option and it didn't work. The basis says what happened.")
        case "constraint":
            return tr("Другой вариант невозможен: мешает существующий код, документация или внешний сервис. Когда помеха исчезнет, к решению стоит вернуться.",
                      "The other option is impossible: existing code, documentation or an external service rules it out. Worth revisiting once that changes.")
        case "default":
            return tr("Агент выбрал сам: варианты не сравнивал и человека не спрашивал.",
                      "The agent chose on its own, without comparing options or asking anyone.")
        default:
            return tr("Агент не написал, на чём основано решение.", "The agent didn't say what the decision is based on.")
        }
    }

    /// Выбор сделан без человека и без проверки: такие записи читают первыми.
    static func needsLook(_ type: String) -> Bool {
        !["developer", "team", "human", "tried", "constraint"].contains(type)
    }

    static func color(_ type: String) -> Color {
        switch type {
        case "default": return .orange
        case "tried": return .blue
        case "constraint": return .purple
        case "developer", "human": return .green
        case "team": return .teal
        default: return .red
        }
    }
}

struct RecordCard: View {
    let record: Record
    /// Отметки можно ставить только на записи открытой задачи: страница ветки показывает чужую копию файла.
    let markable: Bool

    private var color: Color { Basis.color(record.basisType) }
    private var badge: String { Basis.name(record.basisType) + (record.changed ? tr(" · изменена", " · edited") : "") }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(badge.uppercased())
                .font(.system(size: 10.5, weight: .semibold))
                .kerning(0.5)
                .foregroundStyle(color)
                .help(Basis.hint(record.basisType))
            Text(record.heading)
                .font(.system(size: 15, weight: .semibold))
                .strikethrough(record.supersededBy != nil)
                .fixedSize(horizontal: false, vertical: true)
            VStack(alignment: .leading, spacing: 5) {
                field(tr("вместо", "instead"), record.instead.isEmpty ? "—" : record.instead)
                field(tr("основание", "basis"), record.basisText.isEmpty ? "—" : record.basisText)
                if !record.supersedes.isEmpty { field(tr("заменяет", "supersedes"), record.supersedes) }
                if let newer = record.supersededBy { field(tr("заменено", "superseded by"), newer) }
                if !record.extra.isEmpty { field(tr("ещё", "more"), record.extra) }
            }
            .padding(.top, 1)
            if markable || !(record.marks ?? []).isEmpty {
                ReviewBar(record: record, markable: markable && record.supersededBy == nil)
                    .padding(.top, 4)
            }
        }
        .textSelection(.enabled)
        .padding(.vertical, 14)
        .padding(.leading, 19)
        .padding(.trailing, 16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.primary.opacity(0.055))
        .overlay(alignment: .leading) { color.frame(width: 3) }
        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        .opacity(record.supersededBy == nil ? 1 : 0.55)
    }

    private func field(_ name: String, _ value: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text(name)
                .font(.system(size: 13))
                .foregroundStyle(.secondary)
                .frame(width: 76, alignment: .leading)
            Text(value)
                .font(.system(size: 13))
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

/// Низ карточки: последняя отметка человека и кнопки, чтобы ответить на запись.
struct ReviewBar: View {
    @EnvironmentObject private var store: AppStore
    let record: Record
    let markable: Bool

    @State private var asking = false
    @State private var comment = ""

    private var last: Mark? { record.marks?.last }
    private var busy: Bool { store.marking.contains(record.id) }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Divider()
            HStack(alignment: .center, spacing: 10) {
                if let last { label(last) }
                Spacer(minLength: 8)
                if busy {
                    ProgressView().controlSize(.small)
                } else if markable {
                    buttons
                }
            }
        }
    }

    @ViewBuilder private var buttons: some View {
        switch record.review {
        case "redo":
            Button(tr("Оставить как есть", "Keep as is")) { store.mark(record, "agree") }
                .help(tr("Снять просьбу переделать: решение остаётся, отметка «согласен» уйдёт в журнал.",
                         "Withdraw the redo request: the decision stays, and an “agree” mark goes into the log."))
        case "agree":
            redoButton
        default:
            Button(tr("Согласен", "Agree")) { store.mark(record, "agree") }
                .help(tr("Отметка «согласен» уйдёт в журнал и закоммитится. Агент не будет менять это решение, не спросив.",
                         "An “agree” mark goes into the log and is committed. Agents won't change this decision without asking."))
            redoButton
        }
    }

    private var redoButton: some View {
        Button(tr("Переделать…", "Redo…")) { asking = true }
            .popover(isPresented: $asking, arrowEdge: .bottom) {
                VStack(alignment: .leading, spacing: 10) {
                    Text(tr("Что поменять?", "What should change?"))
                        .font(.headline)
                    TextField(tr("Например: храни напоминания на диске", "For example: keep reminders on disk"), text: $comment, axis: .vertical)
                        .lineLimit(3...6)
                        .textFieldStyle(.roundedBorder)
                    Text(tr("Отметка уйдёт в журнал и закоммитится. В начале следующей сессии агент спросит, что с ней делать.",
                            "The mark goes into the log and is committed. At the start of its next session the agent will ask what to do about it."))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                    HStack {
                        Spacer()
                        Button(tr("Отмена", "Cancel")) { asking = false }
                            .keyboardShortcut(.cancelAction)
                        Button(tr("Отметить", "Mark")) {
                            store.mark(record, "redo", comment: comment.trimmingCharacters(in: .whitespacesAndNewlines))
                            asking = false
                            comment = ""
                        }
                        .keyboardShortcut(.defaultAction)
                        .disabled(comment.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                }
                .padding(14)
                .frame(width: 340)
            }
    }

    private func label(_ mark: Mark) -> some View {
        let byline = [mark.who.isEmpty ? nil : mark.who, Dates.day(mark.date)].compactMap { $0 }.joined(separator: ", ")
        let text: String
        let symbol: String
        let tint: Color
        switch mark.type {
        case "agree":
            text = tr("Согласовано", "Agreed")
            symbol = "checkmark.circle.fill"
            tint = .green
        case "redo":
            let quote = mark.comment.isEmpty ? "" : tr(": «\(mark.comment)»", ": “\(mark.comment)”")
            text = tr("Переделать", "Redo") + quote
            symbol = "arrow.uturn.backward.circle.fill"
            tint = record.redoOpen == true ? .orange : .secondary
        default:
            text = mark.raw
            symbol = "questionmark.circle"
            tint = .secondary
        }
        return HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: symbol).foregroundStyle(tint)
            VStack(alignment: .leading, spacing: 1) {
                Text(text)
                    .fixedSize(horizontal: false, vertical: true)
                if !byline.isEmpty {
                    Text(byline)
                        .font(.system(size: 11))
                        .foregroundStyle(.secondary)
                }
            }
        }
        .font(.system(size: 12.5))
    }
}

struct BasisPills: View {
    let records: [Record]

    // Сначала то, что требует больше внимания.
    private static let order = ["none", "default", "tried", "constraint", "team", "developer", "human"]

    private var pills: [(type: String, text: String)] {
        Self.order.compactMap { type in
            let matching = records.filter { $0.basisType == type }
            guard !matching.isEmpty else { return nil }
            return (type, "\(Basis.name(type)) \(matching.count)")
        }
    }

    var body: some View {
        if !pills.isEmpty {
            HStack(spacing: 6) {
                ForEach(pills, id: \.type) { pill in
                    HStack(spacing: 6) {
                        Circle()
                            .fill(Basis.color(pill.type))
                            .frame(width: 7, height: 7)
                        Text(pill.text)
                            .font(.system(size: 12, weight: .medium))
                    }
                    .padding(.horizontal, 9)
                    .padding(.vertical, 3)
                    .background(Capsule().fill(Basis.color(pill.type).opacity(0.15)))
                    .help(Basis.hint(pill.type))
                }
            }
            .padding(.top, 14)
        }
    }
}

struct SectionTitle: View {
    private let text: String

    init(_ text: String) {
        self.text = text
    }

    var body: some View {
        Text(text)
            .font(.system(size: 13, weight: .semibold))
            .foregroundStyle(.secondary)
            .padding(.top, 36)
            .padding(.bottom, 4)
    }
}

struct MarkRow: View {
    let symbol: String
    let color: Color
    let text: String
    let detail: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .firstTextBaseline, spacing: 9) {
                Image(systemName: symbol)
                    .foregroundStyle(color)
                    .frame(width: 16)
                VStack(alignment: .leading, spacing: 2) {
                    Text(text)
                        .fixedSize(horizontal: false, vertical: true)
                    if let detail {
                        Text(detail)
                            .font(.system(size: 11))
                            .foregroundStyle(.secondary)
                    }
                }
            }
            .padding(.vertical, 8)
            Divider()
        }
        .font(.system(size: 13))
        .textSelection(.enabled)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct CodeFiles: View {
    let stats: Stats
    @State private var expanded = false

    var body: some View {
        DisclosureGroup(isExpanded: $expanded) {
            VStack(alignment: .leading, spacing: 3) {
                ForEach(stats.files) { file in
                    Text("\(file.status)  \(file.path)")
                        .font(.system(size: 12, design: .monospaced))
                        .foregroundStyle(.secondary)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.top, 6)
        } label: {
            Text("\(stats.filesLabel ?? tr("Изменённые файлы", "Changed files")): \(stats.files.count)")
                .font(.system(size: 13))
                .foregroundStyle(.secondary)
        }
        .padding(.top, 36)
    }
}

// MARK: экраны без проекта

struct WelcomeView: View {
    @EnvironmentObject private var store: AppStore

    var body: some View {
        VStack(spacing: 14) {
            Image(systemName: "arrow.triangle.branch")
                .font(.system(size: 40))
                .foregroundStyle(Color.accentColor)
            Text(tr("Решения", "Decisions"))
                .font(.largeTitle.bold())
            Text(tr(
                "Добавь папку проекта, чтобы увидеть, какие решения в нём принимались и на чём они основаны.",
                "Add a project folder to see which decisions were made in it and what they are based on."
            ))
            .foregroundStyle(.secondary)
            .multilineTextAlignment(.center)
            .frame(maxWidth: 420)
            Button(tr("Добавить проект…", "Add Project…")) { store.chooseFolder() }
                .controlSize(.large)
                .keyboardShortcut(.defaultAction)
                .padding(.top, 6)
            Text(tr("Папку можно перетащить прямо в окно.", "You can also drag a folder into the window."))
                .font(.caption)
                .foregroundStyle(.secondary)
        }
        .padding(40)
    }
}

struct InstallView: View {
    @EnvironmentObject private var store: AppStore
    let project: String
    let listing: Listing
    @State private var language = Lang.current

    var body: some View {
        VStack(spacing: 14) {
            Image(systemName: "book.closed")
                .font(.system(size: 40))
                .foregroundStyle(Color.accentColor)
            Text(tr("В проекте «\(listing.project)» пока нет журнала решений", "“\(listing.project)” has no decision log yet"))
                .font(.title2.bold())
                .multilineTextAlignment(.center)
            Text(tr(
                "Установка создаст папку decisions с правилами для агентов, допишет короткий блок в AGENTS.md и CLAUDE.md и закоммитит это отдельным коммитом. Остальные файлы проекта не меняются.",
                "Installing creates a decisions folder with rules for agents, adds a short block to AGENTS.md and CLAUDE.md, and commits that in a separate commit. No other project files change."
            ))
            .foregroundStyle(.secondary)
            .multilineTextAlignment(.center)
            .frame(maxWidth: 460)
            Picker(tr("Агенты пишут решения на языке:", "Agents write decisions in:"), selection: $language) {
                Text("English").tag(Lang.en)
                Text("Русский").tag(Lang.ru)
            }
            .pickerStyle(.segmented)
            .fixedSize()
            Button(tr("Установить журнал решений", "Install the decision log")) { store.installJournal(project, language: language) }
                .controlSize(.large)
                .keyboardShortcut(.defaultAction)
                .disabled(store.installing.contains(project))
                .padding(.top, 6)
        }
        .padding(40)
    }
}

struct MessageView: View {
    let symbol: String
    let title: String
    let text: String

    var body: some View {
        VStack(spacing: 12) {
            Image(systemName: symbol)
                .font(.system(size: 34))
                .foregroundStyle(.secondary)
            Text(title)
                .font(.title3.bold())
            Text(text)
                .font(.system(size: 13))
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .textSelection(.enabled)
                .frame(maxWidth: 520)
        }
        .padding(40)
    }
}

enum Words {
    static func decisions(_ count: Int) -> String {
        Lang.current == .ru
            ? "\(count) \(plural(count, "решение", "решения", "решений"))"
            : "\(count) \(count == 1 ? "decision" : "decisions")"
    }

    /// Для строки задачи: сколько решений ждут переделки. Пусто, если ничего не ждёт.
    static func redo(_ count: Int) -> String? {
        count > 0 ? tr("переделать: \(count)", "to redo: \(count)") : nil
    }

    static func plural(_ count: Int, _ one: String, _ few: String, _ many: String) -> String {
        let mod10 = count % 10
        let mod100 = count % 100
        if mod10 == 1, mod100 != 11 { return one }
        if (2...4).contains(mod10), !(12...14).contains(mod100) { return few }
        return many
    }
}

enum Dates {
    private static let parser = ISO8601DateFormatter()

    /// Форматтер на текущем языке: интерфейс может сменить язык на ходу, поэтому не храним их.
    private static func formatter(_ setup: (DateFormatter) -> Void) -> DateFormatter {
        let formatter = DateFormatter()
        formatter.locale = Lang.current.locale
        setup(formatter)
        return formatter
    }

    private static var time: DateFormatter { formatter { $0.dateFormat = "HH:mm" } }
    private static var shortDay: DateFormatter { formatter { $0.setLocalizedDateFormatFromTemplate("d MMM") } }
    private static var long: DateFormatter {
        formatter {
            $0.dateStyle = .long
            $0.timeStyle = .short
        }
    }

    static func parse(_ iso: String?) -> Date? {
        iso.flatMap { parser.date(from: $0) }
    }

    /// Для строки списка: время у сегодняшних, «вчера», иначе число и месяц.
    static func row(_ iso: String?) -> String? {
        guard let date = parse(iso) else { return nil }
        let calendar = Calendar.current
        if calendar.isDateInToday(date) { return time.string(from: date) }
        if calendar.isDateInYesterday(date) { return tr("вчера", "yesterday") }
        return shortDay.string(from: date)
    }

    /// Дата отметки: в журнале она записана как ГГГГ-ММ-ДД.
    static func day(_ ymd: String?) -> String? {
        guard let ymd, let date = parse("\(ymd)T12:00:00Z") else { return ymd }
        return shortDay.string(from: date)
    }

    static func full(_ iso: String?) -> String? {
        parse(iso).map { long.string(from: $0) }
    }

    /// Для веток: как давно их трогали. Возраст здесь важнее точной даты.
    static func ago(_ iso: String?) -> String? {
        guard let date = parse(iso) else { return nil }
        if date.timeIntervalSinceNow > -60 { return tr("сейчас", "just now") }
        let relative = RelativeDateTimeFormatter()
        relative.locale = Lang.current.locale
        relative.unitsStyle = .short
        return relative.localizedString(for: date, relativeTo: Date())
    }

    static func isOlder(_ iso: String?, thanDays days: Int) -> Bool {
        guard let date = parse(iso) else { return false }
        return date.timeIntervalSinceNow < -Double(days) * 86_400
    }
}
