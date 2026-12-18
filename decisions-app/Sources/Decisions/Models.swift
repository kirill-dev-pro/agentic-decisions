import Foundation

// Модели повторяют JSON, который печатает decisions.mjs (команды list, task, show --json).

struct Listing: Decodable, Sendable {
    let project: String
    let root: String
    let initialized: Bool
    let branch: String?
    let defaultBranch: String?
    let journalTotal: Int
    /// Задачи журнала в открытой папке: по одной на файл с записями, сверху то, что менялось последним.
    let tasks: [TaskItem]
    /// Работа, которой ещё нет в основной ветке: другие ветки и папки с ними.
    let items: [ReviewItem]
    /// Копия утилиты в проекте старее той, что в приложении: агенты там не знают об отметках.
    let rulesOutdated: Bool?
    /// На каком языке в проекте пишутся записи: "en" или "ru". У проекта без журнала nil.
    let journalLanguage: String?
    /// Версия инструкций для агента в проекте и в приложении.
    let rulesVersion: Int?
    let kitVersion: Int?
    /// Что изменится в инструкциях, если их обновить.
    let rulesChanges: [String]?
    /// Файлы агентов, в которые вписан блок правил.
    let agentFiles: [String]?
}

/// Ответ init --json: закоммитилось ли обновление правил.
struct InitResult: Decodable, Sendable {
    let committed: Bool
    let commit: String?
    let note: String?
}

/// Сообщение после действия, которое прошло не совсем так, как ждали.
struct Notice: Identifiable, Sendable {
    let id = UUID()
    let title: String
    let message: String
}

struct TaskItem: Decodable, Identifiable, Hashable, Sendable {
    let id: String
    let file: String
    let title: String
    let date: String?
    let records: Int
    /// Заголовки записей через точку.
    let preview: String
    /// Меняется вместе с записями: по ней видно, что в задаче появилось новое.
    let signature: String
    let uncommitted: Bool
    /// Сколько решений человек просил переделать, а агент ещё не заменил.
    let redo: Int?
}

struct ReviewItem: Decodable, Identifiable, Hashable, Sendable {
    let id: String
    let kind: String
    let title: String
    /// Контекст для строки списка: ветка, число коммитов.
    let meta: String
    /// Что с чем сравнивается: «main → HEAD» или короткий хеш коммита.
    let range: String
    /// Заголовки новых записей через точку.
    let preview: String
    let date: String?
    let records: Int?
    let args: [String]
    let cwd: String
}

struct Report: Decodable, Sendable {
    let project: String
    let base: String
    let target: String
    let stats: Stats
    let tasks: [TaskGroup]
    let triggers: [Trigger]
    let issues: [Issue]
    let notes: [String]
}

struct Stats: Decodable, Sendable {
    let line: String
    let files: [ChangedFile]
    /// Как назвать список файлов. У страницы задачи он говорит, откуда эти файлы взялись.
    let filesLabel: String?
}

struct ChangedFile: Decodable, Identifiable, Sendable {
    let status: String
    let path: String
    var id: String { path }
}

struct TaskGroup: Decodable, Identifiable, Sendable {
    let file: String
    let title: String
    let statement: String
    let records: [Record]
    var id: String { file }
}

struct Record: Decodable, Identifiable, Sendable {
    let file: String
    let line: Int
    let heading: String
    let instead: String
    let basisType: String
    let basisLabel: String
    let basisText: String
    let supersedes: String
    let supersededBy: String?
    let extra: String
    let changed: Bool
    /// Отметки человека под записью, по порядку. Действует последняя.
    let marks: [Mark]?
    /// Последняя отметка: "agree", "redo" или nil.
    let review: String?
    /// Просьба переделать ещё не выполнена: у записи нет замены.
    let redoOpen: Bool?
    var id: String { "\(file)\n\(heading)" }
}

struct Mark: Decodable, Sendable {
    /// "agree", "redo" или "unknown", если строку не удалось разобрать.
    let type: String
    let who: String
    let date: String?
    let comment: String
    let raw: String
}

/// Ответ команды mark.
struct MarkResult: Decodable, Sendable {
    let written: Bool
    let committed: Bool
    let commit: String?
    let note: String?
}

struct Trigger: Decodable, Identifiable, Sendable {
    let text: String
    let location: String
    let mentionedIn: String?
    var id: String { "\(text)\n\(location)" }
}

struct Issue: Decodable, Sendable {
    let level: String
    let file: String
    let heading: String?
    let msg: String
}
