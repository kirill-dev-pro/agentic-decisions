import Foundation

struct ToolFailure: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

struct ProcessResult {
    let status: Int32
    let output: Data
    let errors: String
}

private final class DataBox: @unchecked Sendable {
    var data = Data()
}

/// Запускает decisions.mjs, который лежит внутри приложения, и разбирает его JSON.
enum Tool {
    static let script: String = {
        if let override = ProcessInfo.processInfo.environment["DECISIONS_KIT"] { return override }
        return Bundle.main.resourceURL?.appendingPathComponent("kit/decisions.mjs").path ?? "decisions.mjs"
    }()

    /// Приложение, открытое из Finder, не видит PATH из профиля оболочки, поэтому Node ищем сами.
    static let node: String? = {
        let home = NSHomeDirectory()
        let known = [
            "/opt/homebrew/bin/node",
            "/usr/local/bin/node",
            "\(home)/.volta/bin/node",
            "\(home)/.local/share/mise/shims/node",
            "\(home)/.asdf/shims/node",
            "/usr/bin/node",
        ]
        if let found = known.first(where: { FileManager.default.isExecutableFile(atPath: $0) }) { return found }

        guard let result = try? run("/bin/zsh", ["-lic", "command -v node"], cwd: home), result.status == 0 else { return nil }
        let lines = String(decoding: result.output, as: UTF8.self).split(separator: "\n")
        guard let path = lines.last.map(String.init), FileManager.default.isExecutableFile(atPath: path) else { return nil }
        return path
    }()

    static func run(_ executable: String, _ arguments: [String], cwd: String) throws -> ProcessResult {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: executable)
        process.arguments = arguments
        process.currentDirectoryURL = URL(fileURLWithPath: cwd)

        var environment = ProcessInfo.processInfo.environment
        let inherited = environment["PATH"] ?? "/usr/bin:/bin:/usr/sbin:/sbin"
        environment["PATH"] = "/opt/homebrew/bin:/usr/local/bin:\(inherited)"
        process.environment = environment

        let output = Pipe()
        let errors = Pipe()
        process.standardOutput = output
        process.standardError = errors
        process.standardInput = FileHandle.nullDevice
        try process.run()

        // Оба потока читаем одновременно, иначе полный буфер одного остановит процесс.
        let errorBox = DataBox()
        let group = DispatchGroup()
        group.enter()
        DispatchQueue.global().async {
            errorBox.data = errors.fileHandleForReading.readDataToEndOfFile()
            group.leave()
        }
        let data = output.fileHandleForReading.readDataToEndOfFile()
        group.wait()
        process.waitUntilExit()

        return ProcessResult(status: process.terminationStatus, output: data, errors: String(decoding: errorBox.data, as: UTF8.self))
    }

    @discardableResult
    static func kit(_ arguments: [String], cwd: String) throws -> Data {
        guard let node else {
            throw ToolFailure(message: tr(
                "Не нашёл Node.js. Приложению он нужен, чтобы читать журнал решений. Установи Node 18 или новее и открой проект заново.",
                "Node.js was not found. The app needs it to read the decision log. Install Node 18 or later and open the project again."
            ))
        }
        // Сообщения утилиты приходят на языке интерфейса. Язык правил в проекте от этого не меняется.
        let result = try run(node, [script] + arguments + ["--lang", Lang.current.rawValue], cwd: cwd)
        guard result.status == 0 else {
            let text = result.errors.trimmingCharacters(in: .whitespacesAndNewlines)
            let command = arguments.first ?? ""
            throw ToolFailure(message: text.isEmpty
                ? tr("Команда \(command) завершилась с кодом \(result.status)", "Command \(command) exited with code \(result.status)")
                : text)
        }
        return result.output
    }

    static func json<T: Decodable>(_ type: T.Type, _ arguments: [String], cwd: String) throws -> T {
        let data = try kit(arguments, cwd: cwd)
        do {
            return try JSONDecoder().decode(T.self, from: data)
        } catch {
            let command = arguments.first ?? ""
            throw ToolFailure(message: tr("Не смог разобрать ответ команды \(command): \(error)", "Could not read the output of \(command): \(error)"))
        }
    }
}
