import AppKit
import SwiftUI

/// Что выбрано в боковом меню: проект и пункт внутри него.
struct Selection: Hashable, Sendable {
    let project: String
    let item: String
}

enum ProjectState {
    case loading
    case loaded(Listing)
    case failed(String)
}

enum DetailState {
    case empty
    case loading
    case report(Report)
    case failed(String)
}

@MainActor
final class AppStore: ObservableObject {
    /// Единственный пункт у проекта с пустым журналом: справа объяснение, когда появятся задачи.
    static let emptyID = "empty"
    /// Единственный пункт у проекта без журнала: справа предложение его установить.
    static let installID = "install"
    /// Единственный пункт у проекта, который не удалось прочитать: справа причина.
    static let errorID = "error"
    /// Сколько задач видно под проектом, пока не нажали «Показать ещё».
    static let tasksPreview = 10

    /// Служебный запуск со снимком окна держит свои настройки и не трогает список проектов пользователя.
    private static let defaults: UserDefaults = CommandLine.arguments.contains("--snapshot")
        ? UserDefaults(suiteName: "local.decisions.viewer.snapshot") ?? .standard
        : .standard

    /// Проекты в боковом меню. Порядок постоянный, по имени: список не прыгает при переключении.
    @Published private(set) var projects: [String] = AppStore.loadProjects()
    @Published private(set) var expanded: Set<String> = AppStore.loadExpanded()
    @Published private(set) var states: [String: ProjectState] = [:]
    /// Проекты, у которых список задач раскрыт целиком.
    @Published private(set) var fullList: Set<String> = []
    /// Проекты, у которых раскрыта группа «Ветки». По умолчанию она свёрнута.
    @Published private(set) var branchesOpen: Set<String> = []
    /// Что человек уже открывал: проект → файл задачи → подпись её записей на тот момент.
    @Published private(set) var seen: [String: [String: String]] = AppStore.loadSeen()
    @Published private(set) var installing: Set<String> = []
    /// Записи, на которые сейчас ставится отметка.
    @Published private(set) var marking: Set<String> = []
    /// Что сказать человеку после действия: например, что отметка записана, но не закоммичена.
    @Published var notice: Notice?
    /// Что открыто в окне настроек: путь проекта или SettingsView.generalID.
    @Published var settingsItem: String?
    @Published private(set) var selection: Selection?
    @Published private(set) var detail: DetailState = .empty
    /// Почему не открылась папка, которой нет в списке проектов.
    @Published private(set) var openError: String?

    private var started = false
    private var listGenerations: [String: Int] = [:]
    private var openGeneration = 0
    private var detailGeneration = 0
    /// Что выбрать, когда дочитается нужный проект. Пустой пункт значит «первый по порядку».
    private var wanted: Selection?
    // Служебные параметры запуска: снять окно в PNG и выйти, заранее выбрать пункт.
    private var snapshotPath: String?
    private var wantedItem: String?

    func listing(_ project: String) -> Listing? {
        if case .loaded(let listing) = states[project] { return listing }
        return nil
    }

    var selectedItem: ReviewItem? {
        guard let selection else { return nil }
        return listing(selection.project)?.items.first { $0.id == selection.item }
    }

    var selectedTask: TaskItem? {
        guard let selection else { return nil }
        return listing(selection.project)?.tasks.first { $0.id == selection.item }
    }

    /// В задаче есть записи, которых человек ещё не открывал.
    func isNew(_ task: TaskItem, in project: String) -> Bool {
        seen[project]?[task.file] != task.signature
    }

    /// Сколько решений лежит в задачах, которые человек ещё не открывал.
    func freshCount(_ project: String) -> Int {
        (listing(project)?.tasks ?? []).filter { isNew($0, in: project) }.reduce(0) { $0 + $1.records }
    }

    /// Имя для бокового меню. Одноимённые проекты различаются по папке, в которой лежат.
    func displayName(_ path: String) -> String {
        let url = URL(fileURLWithPath: path)
        let name = url.lastPathComponent
        let twins = projects.filter { URL(fileURLWithPath: $0).lastPathComponent == name }
        guard twins.count > 1 else { return name }
        return "\(name) — \(url.deletingLastPathComponent().lastPathComponent)"
    }

    // MARK: запуск

    func start(delegate: AppDelegate) {
        guard !started else { return }
        started = true
        delegate.store = self

        let arguments = Array(CommandLine.arguments.dropFirst())
        var fromArguments: String?
        var index = 0
        while index < arguments.count {
            let argument = arguments[index]
            if argument == "--snapshot", index + 1 < arguments.count {
                snapshotPath = arguments[index + 1]
                index += 2
            } else if argument == "--select", index + 1 < arguments.count {
                wantedItem = arguments[index + 1]
                index += 2
            } else if argument == "--appearance", index + 1 < arguments.count {
                NSApp.appearance = NSAppearance(named: arguments[index + 1] == "light" ? .aqua : .darkAqua)
                index += 2
            } else {
                if argument.hasPrefix("/"), fromArguments == nil { fromArguments = argument }
                index += 1
            }
        }

        // Возвращаемся туда, где остановились в прошлый раз, иначе к первому проекту.
        let defaults = Self.defaults
        if let project = defaults.string(forKey: "lastProject"), projects.contains(project) {
            wanted = Selection(project: project, item: defaults.string(forKey: "lastItem") ?? "")
        } else if let first = projects.first(where: expanded.contains) ?? projects.first {
            wanted = Selection(project: first, item: "")
        }
        // Читаем все проекты сразу: у свёрнутых видно, есть ли новые решения.
        projects.forEach(load)

        if let path = delegate.pendingPath ?? fromArguments {
            open(path)
        } else if projects.isEmpty {
            takeSnapshotIfAsked()
        }
    }

    // MARK: проекты

    /// Открывает папку из Finder, перетаскивания или диалога. В список она попадает,
    /// только если её удалось прочитать: случайная папка без репозитория там не остаётся.
    func open(_ path: String) {
        var isDirectory: ObjCBool = false
        guard FileManager.default.fileExists(atPath: path, isDirectory: &isDirectory) else {
            fail(tr("Папка \(path) не найдена.", "Folder \(path) not found."))
            return
        }
        let folder = isDirectory.boolValue ? path : URL(fileURLWithPath: path).deletingLastPathComponent().path
        openError = nil
        // Человек сам открыл папку: возврат к прошлому месту при запуске больше не нужен.
        wanted = nil
        if projects.contains(folder) {
            reveal(folder)
            return
        }

        openGeneration += 1
        let generation = openGeneration
        Task.detached(priority: .userInitiated) {
            let result = Result { try Tool.json(Listing.self, ["list"], cwd: folder) }
            await self.finishOpen(result, generation: generation)
        }
    }

    private func finishOpen(_ result: Result<Listing, Error>, generation: Int) {
        guard generation == openGeneration else { return }
        switch result {
        case .failure(let error):
            fail(error.localizedDescription)
        case .success(let listing):
            // Открыть могли вложенную папку: проектом считается корень репозитория.
            let root = listing.root
            if !projects.contains(root) {
                projects = Self.sorted(projects + [root])
                Self.defaults.set(projects, forKey: "projects")
            }
            listGenerations[root, default: 0] += 1
            states[root] = .loaded(listing)
            baseline(root, listing)
            reveal(root)
        }
    }

    private func fail(_ message: String) {
        selection = nil
        detailGeneration += 1
        detail = .empty
        openError = message
        takeSnapshotIfAsked()
    }

    /// Раскрывает проект в боковом меню и переходит в него.
    private func reveal(_ project: String) {
        if !expanded.contains(project) {
            expanded.insert(project)
            saveExpanded()
        }
        let item = wantedItem ?? ""
        wantedItem = nil
        switch states[project] {
        case .loaded, .failed:
            wanted = nil
            choose(Selection(project: project, item: valid(item, in: project) ? item : defaultItem(project)))
        default:
            wanted = Selection(project: project, item: item)
            load(project)
        }
    }

    func chooseFolder() {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = false
        panel.prompt = tr("Добавить", "Add")
        panel.message = tr("Выбери папку проекта", "Choose the project folder")
        if panel.runModal() == .OK, let url = panel.url {
            open(url.path)
        }
    }

    func remove(_ project: String) {
        projects.removeAll { $0 == project }
        Self.defaults.set(projects, forKey: "projects")
        expanded.remove(project)
        saveExpanded()
        states[project] = nil
        listGenerations[project] = nil
        fullList.remove(project)
        branchesOpen.remove(project)
        installing.remove(project)
        if seen.removeValue(forKey: project) != nil { saveSeen() }
        if wanted?.project == project { wanted = nil }
        if selection?.project == project {
            selection = nil
            detailGeneration += 1
            detail = .empty
            Self.defaults.removeObject(forKey: "lastProject")
            Self.defaults.removeObject(forKey: "lastItem")
        }
    }

    func setExpanded(_ project: String, _ isExpanded: Bool) {
        guard expanded.contains(project) != isExpanded else { return }
        if isExpanded {
            expanded.insert(project)
            load(project)
        } else {
            expanded.remove(project)
        }
        saveExpanded()
    }

    func showAllTasks(_ project: String) {
        fullList.insert(project)
    }

    func setBranchesOpen(_ project: String, _ isOpen: Bool) {
        if isOpen { branchesOpen.insert(project) } else { branchesOpen.remove(project) }
    }

    // MARK: чтение проектов

    /// Обновляет то, что видно: раскрытые проекты и тот, что открыт справа.
    func refresh() {
        var targets = expanded.intersection(projects)
        if let selection { targets.insert(selection.project) }
        targets.forEach(load)
    }

    private func load(_ project: String) {
        listGenerations[project, default: 0] += 1
        let generation = listGenerations[project]
        if states[project] == nil { states[project] = .loading }
        Task.detached(priority: .userInitiated) {
            let result: Result<Listing, Error>
            if FileManager.default.fileExists(atPath: project) {
                result = Result { try Tool.json(Listing.self, ["list"], cwd: project) }
            } else {
                result = .failure(Missing(path: project))
            }
            await self.apply(result, to: project, generation: generation)
        }
    }

    private func apply(_ result: Result<Listing, Error>, to project: String, generation: Int?) {
        guard listGenerations[project] == generation, projects.contains(project) else { return }
        switch result {
        case .failure(let error): states[project] = .failed(error.localizedDescription)
        case .success(let listing):
            states[project] = .loaded(listing)
            baseline(project, listing)
        }
        settle(project)
    }

    /// После чтения проекта: перейти в него, если этого ждали, и освежить открытую страницу.
    private func settle(_ project: String) {
        if let target = wanted, target.project == project {
            wanted = nil
            choose(Selection(project: project, item: valid(target.item, in: project) ? target.item : defaultItem(project)))
            return
        }
        guard let current = selection, current.project == project else { return }
        if valid(current.item, in: project) {
            // Страница открыта, и новые записи появятся прямо на ней: они увидены.
            markSeen(current)
            loadDetail(keepingContent: true)
        } else {
            choose(Selection(project: project, item: defaultItem(project)))
        }
    }

    private func valid(_ item: String, in project: String) -> Bool {
        switch states[project] {
        case .loaded(let listing):
            guard listing.initialized else { return item == Self.installID }
            if item == Self.emptyID { return listing.tasks.isEmpty }
            return listing.tasks.contains { $0.id == item } || listing.items.contains { $0.id == item }
        case .failed:
            return item == Self.errorID
        default:
            return false
        }
    }

    private func defaultItem(_ project: String) -> String {
        switch states[project] {
        case .loaded(let listing):
            return listing.initialized ? (listing.tasks.first?.id ?? Self.emptyID) : Self.installID
        case .failed:
            return Self.errorID
        default:
            return ""
        }
    }

    // MARK: выбор и страница справа

    func select(_ target: Selection?) {
        guard let target, target != selection else { return }
        choose(target)
    }

    private func choose(_ target: Selection) {
        openError = nil
        selection = target
        // Выбранная строка должна быть видна, даже если она под «Показать ещё» или в свёрнутых ветках.
        if let listing = listing(target.project) {
            if listing.items.contains(where: { $0.id == target.item }) { branchesOpen.insert(target.project) }
            if let index = listing.tasks.firstIndex(where: { $0.id == target.item }), index >= Self.tasksPreview {
                fullList.insert(target.project)
            }
        }
        markSeen(target)
        Self.defaults.set(target.project, forKey: "lastProject")
        Self.defaults.set(target.item, forKey: "lastItem")
        loadDetail(keepingContent: false)
    }

    private func loadDetail(keepingContent: Bool) {
        detailGeneration += 1
        // У проекта без журнала или с ошибкой страницу определяет его состояние, строить нечего.
        guard let selection, let listing = listing(selection.project), listing.initialized else {
            detail = .empty
            takeSnapshotIfAsked()
            return
        }
        let generation = detailGeneration
        if case .empty = detail { detail = .loading } else if !keepingContent { detail = .loading }

        let command: [String]
        let folder: String
        if let task = listing.tasks.first(where: { $0.id == selection.item }) {
            command = ["task", task.file]
            folder = selection.project
        } else if let item = listing.items.first(where: { $0.id == selection.item }) {
            command = ["show", "--json"] + item.args
            folder = item.cwd
        } else {
            // Пустой журнал: страницу определяет состояние проекта.
            detail = .empty
            takeSnapshotIfAsked()
            return
        }
        Task.detached(priority: .userInitiated) {
            let state: DetailState
            do {
                state = .report(try Tool.json(Report.self, command, cwd: folder))
            } catch {
                state = .failed(error.localizedDescription)
            }
            await self.apply(state, generation: generation)
        }
    }

    private func apply(_ state: DetailState, generation: Int) {
        guard generation == detailGeneration else { return }
        detail = state
        takeSnapshotIfAsked()
    }

    // MARK: журнал и инструкции в проекте

    /// Проекты, где инструкции для агента старее тех, что принесло приложение.
    var outdatedProjects: [String] {
        projects.filter { listing($0)?.rulesOutdated == true }
    }

    /// Ставит журнал в проект. Записи будут на выбранном языке, по умолчанию на языке интерфейса.
    func installJournal(_ project: String, language: Lang = Lang.current) {
        runInit(project, ["--journal", language.rawValue])
    }

    /// Обновляет инструкции для агента и копию утилиты. Язык журнала остаётся прежним.
    func updateRules(_ project: String) {
        runInit(project, ["--force"])
    }

    func updateAllRules() {
        outdatedProjects.forEach(updateRules)
    }

    /// Меняет язык, на котором агенты пишут журнал. Старые записи остаются на прежнем языке.
    func setJournalLanguage(_ project: String, _ language: Lang) {
        guard listing(project)?.journalLanguage != language.rawValue else { return }
        runInit(project, ["--journal", language.rawValue])
    }

    /// Установка, обновление и смена языка сразу коммитятся: только правила журнала и блок в файлах агентов.
    private func runInit(_ project: String, _ options: [String]) {
        guard !installing.contains(project) else { return }
        installing.insert(project)
        let arguments = ["init", project, "--commit-rules", "--json"] + options
        Task.detached(priority: .userInitiated) {
            let result = Result { try Tool.json(InitResult.self, arguments, cwd: project) }
            await self.finishInit(project, result)
        }
    }

    private func finishInit(_ project: String, _ result: Result<InitResult, Error>) {
        installing.remove(project)
        guard projects.contains(project) else { return }
        switch result {
        case .failure(let error):
            notice = Notice(title: tr("Не получилось обновить журнал", "Couldn't update the log"), message: error.localizedDescription)
        case .success(let answer):
            if let note = answer.note { notice = Notice(title: displayName(project), message: note) }
        }
        load(project)
    }

    /// Открывает в окне настроек нужный проект.
    func showSettings(for project: String?) {
        if let project { settingsItem = project }
    }

    // MARK: отметки

    /// Ставит отметку под записью открытой задачи. Утилита сама коммитит её, если файл задачи чистый.
    func mark(_ record: Record, _ type: String, comment: String = "") {
        guard let project = selection?.project, !marking.contains(record.id) else { return }
        marking.insert(record.id)
        var arguments = ["mark", record.file, type, "--heading", record.heading, "--json"]
        if !comment.isEmpty { arguments += ["--comment", comment] }
        Task.detached(priority: .userInitiated) {
            let result = Result { try Tool.json(MarkResult.self, arguments, cwd: project) }
            await self.finishMark(record.id, project, result)
        }
    }

    private func finishMark(_ id: String, _ project: String, _ result: Result<MarkResult, Error>) {
        marking.remove(id)
        switch result {
        case .failure(let error):
            notice = Notice(title: tr("Отметка", "Mark"), message: error.localizedDescription)
        case .success(let answer):
            if answer.written, !answer.committed, let note = answer.note { notice = Notice(title: tr("Отметка", "Mark"), message: note) }
        }
        load(project)
    }

    // MARK: что уже прочитано

    /// Журнал проекта видим впервые: всё закоммиченное считаем прочитанным, иначе старый журнал
    /// загорится целиком. Новым остаётся только то, что ещё в работе.
    private func baseline(_ project: String, _ listing: Listing) {
        guard listing.initialized, seen[project] == nil else { return }
        let committed = listing.tasks.filter { !$0.uncommitted }
        seen[project] = Dictionary(committed.map { ($0.file, $0.signature) }, uniquingKeysWith: { first, _ in first })
        saveSeen()
    }

    private func markSeen(_ target: Selection) {
        guard let task = listing(target.project)?.tasks.first(where: { $0.id == target.item }),
              seen[target.project]?[task.file] != task.signature else { return }
        seen[target.project, default: [:]][task.file] = task.signature
        saveSeen()
    }

    private func saveSeen() {
        Self.defaults.set(seen, forKey: "seen")
    }

    private static func loadSeen() -> [String: [String: String]] {
        defaults.dictionary(forKey: "seen") as? [String: [String: String]] ?? [:]
    }

    // MARK: настройки

    private func saveExpanded() {
        Self.defaults.set(Array(expanded), forKey: "expanded")
    }

    private static func sorted(_ paths: [String]) -> [String] {
        paths.sorted {
            let a = URL(fileURLWithPath: $0).lastPathComponent
            let b = URL(fileURLWithPath: $1).lastPathComponent
            let order = a.localizedStandardCompare(b)
            return order == .orderedSame ? $0 < $1 : order == .orderedAscending
        }
    }

    private static func loadProjects() -> [String] {
        if let saved = defaults.stringArray(forKey: "projects") { return sorted(saved) }
        // Первая версия хранила только недавние папки. Берём из них те, где есть репозиторий.
        let recents = defaults.stringArray(forKey: "recents") ?? []
        let migrated = sorted(recents.filter(hasRepository))
        defaults.set(migrated, forKey: "projects")
        return migrated
    }

    private static func loadExpanded() -> Set<String> {
        if let saved = defaults.stringArray(forKey: "expanded") { return Set(saved) }
        // Первый запуск с боковым меню: раскрыт проект, который был открыт последним.
        let recent = (defaults.stringArray(forKey: "recents") ?? []).first(where: hasRepository)
        return Set([recent].compactMap { $0 })
    }

    private static func hasRepository(_ path: String) -> Bool {
        var url = URL(fileURLWithPath: path)
        while url.path != "/" {
            if FileManager.default.fileExists(atPath: url.appendingPathComponent(".git").path) { return true }
            url.deleteLastPathComponent()
        }
        return false
    }

    // MARK: снимок окна

    private func takeSnapshotIfAsked() {
        guard let path = snapshotPath else { return }
        snapshotPath = nil
        // Окно должно быть активным, иначе выделение в списке рисуется серым.
        NSApp.activate(ignoringOtherApps: true)
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 700_000_000)
            Snapshot.focusList()
            try? await Task.sleep(nanoseconds: 700_000_000)
            Snapshot.capture(to: path)
            NSApp.terminate(nil)
        }
    }
}

private struct Missing: LocalizedError {
    let path: String
    var errorDescription: String? {
        tr(
            "Папка \(path) не найдена. Возможно, её переместили или удалили. Убрать проект из списка можно правым щелчком по нему.",
            "Folder \(path) not found. It may have been moved or deleted. You can remove the project from the list with a right click."
        )
    }
}

@MainActor
enum Snapshot {
    /// Ставит фокус в список слева, чтобы выделение рисовалось цветом акцента, как после щелчка.
    static func focusList() {
        guard let window = NSApp.windows.first(where: { $0.isVisible && $0.contentView != nil }) else { return }
        func find(_ view: NSView) -> NSTableView? {
            if let table = view as? NSTableView { return table }
            for child in view.subviews {
                if let table = find(child) { return table }
            }
            return nil
        }
        window.makeKeyAndOrderFront(nil)
        if let root = window.contentView, let table = find(root) { window.makeFirstResponder(table) }
    }

    static func capture(to path: String) {
        // С --settings снимаем окно настроек, иначе главное.
        let wanted = CommandLine.arguments.contains("--settings") ? SettingsView.windowID : nil
        let visible = NSApp.windows.filter { $0.isVisible && $0.contentView != nil }
        guard let window = visible.first(where: { wanted != nil && $0.identifier?.rawValue.contains(wanted!) == true }) ?? visible.first,
              let content = window.contentView else { return }
        let view = content.superview ?? content
        let scale = window.backingScaleFactor
        let size = view.bounds.size
        guard let layer = view.layer,
              let bitmap = NSBitmapImageRep(
                  bitmapDataPlanes: nil, pixelsWide: Int(size.width * scale), pixelsHigh: Int(size.height * scale),
                  bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                  colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0),
              let context = NSGraphicsContext(bitmapImageRep: bitmap) else { return }
        context.cgContext.scaleBy(x: scale, y: scale)
        layer.render(in: context.cgContext)
        try? bitmap.representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: path))
    }
}
