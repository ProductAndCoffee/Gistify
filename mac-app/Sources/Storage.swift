import AppKit
import Darwin
import Foundation
import Security

enum Store {
    static let home = FileManager.default.homeDirectoryForCurrentUser
    static let root = ProcessInfo.processInfo.environment["GISTIFY_APP_DATA_DIR"].map {
        URL(fileURLWithPath: $0, isDirectory: true)
    } ?? home.appendingPathComponent("Library/Application Support/Gistify", isDirectory: true)
    static let config = root.appendingPathComponent("settings.json")
    static let defaultCLIConfig = home.appendingPathComponent(".config/gistify-job/config.json")
    static let runs = root.appendingPathComponent("Runs", isDirectory: true)
    static let schedule = root.appendingPathComponent("schedule.json")
    static let workerLock = root.appendingPathComponent("worker.lock")

    static func prepare() throws {
        try FileManager.default.createDirectory(at: runs, withIntermediateDirectories: true,
                                                attributes: [.posixPermissions: 0o700])
    }

    static func read<T: Decodable>(_ type: T.Type, at url: URL) -> T? {
        guard let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode(type, from: data)
    }

    static func write<T: Encodable>(_ value: T, to url: URL) throws {
        try JSONEncoder().encode(value).write(to: url, options: .atomic)
    }

    static func runDirectory(_ id: UUID) -> URL {
        runs.appendingPathComponent(id.uuidString, isDirectory: true)
    }

    static func history() -> [Run] {
        let entries = (try? FileManager.default.contentsOfDirectory(at: runs, includingPropertiesForKeys: nil)) ?? []
        return entries.compactMap { read(Run.self, at: $0.appendingPathComponent("run.json")) }
            .sorted { $0.createdAt > $1.createdAt }
    }

    static func tail(_ url: URL, maximumBytes: UInt64 = 128_000) -> String {
        guard let file = try? FileHandle(forReadingFrom: url) else { return "" }
        defer { try? file.close() }
        guard let length = try? file.seekToEnd(), length > 0 else { return "" }
        try? file.seek(toOffset: length > maximumBytes ? length - maximumBytes : 0)
        guard let bytes = try? file.readToEnd() else { return "" }
        let contents = String(decoding: bytes, as: UTF8.self)
        return length > maximumBytes ? "Showing the end of the log.\n\n" + contents : contents
    }
}

struct AppError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
    init(_ message: String) { self.message = message }
}

struct Provider: Decodable, Identifiable {
    struct KeyHelp: Decodable { let linkUrl: URL }
    let id: String
    let name: String
    let model: String
    let keyHelp: KeyHelp

    static let all: [Provider] = Bundle.main.url(forResource: "providers", withExtension: "json")
        .flatMap { Store.read([Provider].self, at: $0) } ?? []

    static func find(_ id: String) -> Provider? { all.first { $0.id == id } }
}

struct Settings: Codable, Equatable {
    var firefoxProfilePath = ""
    var bookmarkFolder = "Digest"
    var repoPath = ""
    var githubURL = ""
    var provider = "gemini"
    var model = ""
    var lookbackDays = 14
    var basePath = "summaries"
    var topics: [String]?
    var ignoreDomains: [String]?
    var fallbackReader = "none"
    var logRetentionDays = 30
    var notifyOnActivity = false
    var statePath = Store.home.appendingPathComponent(".config/gistify-job/state.json").path
    var logDir = Store.root.appendingPathComponent("Job Logs").path

    var resolvedModel: String {
        model.isEmpty ? Provider.find(provider)?.model ?? "" : model
    }

    var repositoryURL: URL? {
        guard let url = URL(string: githubURL), url.scheme == "https", url.host() == "github.com",
              url.user == nil, url.password == nil, url.port == nil,
              url.query == nil, url.fragment == nil,
              Git.scope(url.path) != nil else { return nil }
        return url
    }

    func validate() throws {
        let profile = URL(fileURLWithPath: firefoxProfilePath)
        let places = profile.lastPathComponent == "places.sqlite" ? profile : profile.appendingPathComponent("places.sqlite")
        guard !firefoxProfilePath.isEmpty, FileManager.default.isReadableFile(atPath: places.path) else {
            throw AppError("Choose a Firefox profile containing places.sqlite.")
        }
        guard !repoPath.isEmpty, try Git.command(["rev-parse", "--show-prefix"], in: repoPath).isEmpty else {
            throw AppError("Choose the root folder of a local Git repository.")
        }
        guard Provider.find(provider) != nil else { throw AppError("Choose an LLM provider.") }
        guard githubURL.isEmpty || repositoryURL != nil else {
            throw AppError("Use a GitHub repository URL such as https://github.com/owner/repo.")
        }
    }

    static func importCLI(_ url: URL) throws -> (Settings, String) {
        let data = try Data(contentsOf: url)
        guard let raw = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw AppError("Select a bookmark job JSON configuration.")
        }
        var settings = Settings()
        for key in ["firefoxProfilePath", "repoPath"] where !(raw[key] is String) {
            throw AppError("The configuration is missing \(key).")
        }
        func filePath(_ key: String) -> String? {
            (raw[key] as? String).map { NSString(string: $0).expandingTildeInPath }
        }
        settings.firefoxProfilePath = filePath("firefoxProfilePath") ?? settings.firefoxProfilePath
        settings.repoPath = filePath("repoPath") ?? settings.repoPath
        settings.statePath = filePath("statePath").flatMap { $0.isEmpty ? nil : $0 } ?? settings.statePath
        settings.logDir = filePath("logDir").flatMap { $0.isEmpty ? nil : $0 }
            ?? Store.home.appendingPathComponent(".local/state/gistify-job/runs").path
        settings.bookmarkFolder = raw["bookmarkFolder"] as? String ?? settings.bookmarkFolder
        settings.provider = raw["provider"] as? String ?? settings.provider
        settings.model = raw["model"] as? String ?? settings.model
        settings.lookbackDays = raw["lookbackDays"] as? Int ?? settings.lookbackDays
        settings.basePath = raw["basePath"] as? String ?? settings.basePath
        settings.topics = raw["topics"] as? [String]
        settings.ignoreDomains = raw["ignoreDomains"] as? [String]
        settings.fallbackReader = raw["fallbackReader"] as? String ?? "none"
        settings.logRetentionDays = raw["logRetentionDays"] as? Int ?? settings.logRetentionDays
        settings.notifyOnActivity = raw["notifyOnActivity"] as? Bool ?? settings.notifyOnActivity
        settings.githubURL = Git.githubURL(in: settings.repoPath) ?? ""
        return (settings, raw["apiKey"] as? String ?? "")
    }
}

enum Secrets {
    private static func query(_ provider: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: "com.gistify.desktop.provider",
         kSecAttrAccount as String: provider]
    }

    static func key(for provider: String) throws -> String? {
        var params = query(provider)
        params[kSecReturnData as String] = true
        params[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(params as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        try check(status)
        return (item as? Data).flatMap { String(data: $0, encoding: .utf8) }
    }

    static func save(_ key: String, for provider: String) throws {
        let params = query(provider)
        let data = Data(key.utf8)
        let status = SecItemUpdate(params as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        if status == errSecItemNotFound {
            var entry = params
            entry[kSecValueData as String] = data
            try check(SecItemAdd(entry as CFDictionary, nil))
        } else {
            try check(status)
        }
    }

    static func remove(for provider: String) throws {
        let status = SecItemDelete(query(provider) as CFDictionary)
        if status != errSecItemNotFound { try check(status) }
    }

    private static func check(_ status: OSStatus) throws {
        if status != errSecSuccess {
            let detail = SecCopyErrorMessageString(status, nil) as String? ?? "code \(status)"
            throw AppError("Keychain: \(detail)")
        }
    }
}

enum Git {
    static var prefix: URL? {
        guard let directory = Bundle.main.resourceURL?.appendingPathComponent("git"),
              FileManager.default.isExecutableFile(atPath: directory.appendingPathComponent("bin/git").path)
        else { return nil }
        return directory
    }

    static func configure(_ process: Process, githubURL: URL? = nil) {
        var environment = ProcessInfo.processInfo.environment
        environment["GIT_TERMINAL_PROMPT"] = "0"
        if let prefix {
            environment["PATH"] = prefix.appendingPathComponent("bin").path + ":/usr/bin:/bin:/usr/sbin:/sbin"
            environment["GIT_EXEC_PATH"] = prefix.appendingPathComponent("libexec/git-core").path
        } else {
            environment["PATH"] = "/usr/bin:/bin:/usr/sbin:/sbin"
        }
        if let githubURL, let scope = scope(githubURL.path), let executable = Bundle.main.executableURL {
            environment["GISTIFY_GITHUB_SCOPE"] = scope
            environment["GISTIFY_EXECUTABLE"] = executable.path
            let count = Int(environment["GIT_CONFIG_COUNT"] ?? "") ?? 0
            environment["GIT_CONFIG_COUNT"] = String(count + 2)
            environment["GIT_CONFIG_KEY_\(count)"] = "credential.https://github.com.useHttpPath"
            environment["GIT_CONFIG_VALUE_\(count)"] = "true"
            environment["GIT_CONFIG_KEY_\(count + 1)"] = "credential.https://github.com.helper"
            environment["GIT_CONFIG_VALUE_\(count + 1)"] = "!\"$GISTIFY_EXECUTABLE\" --git-credential"
        }
        process.environment = environment
    }

    static func scope(_ path: String) -> String? {
        var name = path.trimmingCharacters(in: CharacterSet(charactersIn: "/")).lowercased()
        if name.hasSuffix(".git") { name.removeLast(4) }
        let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyz0123456789-_.")
        let parts = name.split(separator: "/", omittingEmptySubsequences: false)
        guard parts.count == 2, parts.allSatisfy({ !$0.isEmpty && $0 != "." && $0 != ".." &&
            $0.unicodeScalars.allSatisfy { allowed.contains($0) } }) else { return nil }
        return name
    }

    static func provideCredential(action: String) throws {
        guard action == "get", let target = ProcessInfo.processInfo.environment["GISTIFY_GITHUB_SCOPE"] else { return }
        var values: [String: String] = [:]
        while let line = readLine(), !line.isEmpty {
            let pair = line.split(separator: "=", maxSplits: 1).map(String.init)
            if pair.count == 2 { values[pair[0]] = pair[1] }
        }
        guard values["protocol"] == "https", values["host"] == "github.com",
              let path = values["path"], scope(path) == target,
              let token = try Secrets.key(for: "github:" + target),
              !token.isEmpty else { return }
        print("username=x-access-token\npassword=\(token)")
    }

    static func command(_ arguments: [String], in folder: String) throws -> String {
        let process = Process()
        process.executableURL = prefix?.appendingPathComponent("bin/git") ?? URL(fileURLWithPath: "/usr/bin/git")
        process.currentDirectoryURL = URL(fileURLWithPath: folder)
        process.arguments = arguments
        configure(process)
        let output = Pipe()
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        try process.run()
        let data = output.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        guard process.terminationStatus == 0 else { throw AppError("The selected folder is not a Git checkout.") }
        return String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    static func githubURL(in folder: String) -> String? {
        guard !folder.isEmpty, let origin = try? command(["remote", "get-url", "origin"], in: folder) else { return nil }
        let path: String
        if origin.hasPrefix("git@github.com:") {
            path = String(origin.dropFirst("git@github.com:".count))
        } else if let url = URL(string: origin), url.host() == "github.com" {
            path = url.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        } else { return nil }
        let name = path.hasSuffix(".git") ? String(path.dropLast(4)) : path
        return scope(name) != nil ? "https://github.com/" + name : nil
    }

    static func clone(_ url: URL, into folder: URL) throws {
        let process = Process()
        process.executableURL = prefix?.appendingPathComponent("bin/git") ?? URL(fileURLWithPath: "/usr/bin/git")
        process.arguments = ["clone", "--", url.absoluteString, folder.path]
        configure(process, githubURL: url)
        let output = Pipe()
        process.standardOutput = output
        process.standardError = output
        try process.run()
        let data = output.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        guard process.terminationStatus == 0 else {
            let detail = String(decoding: data, as: UTF8.self)
            throw AppError("Git could not clone the repository.\n" + detail)
        }
        if (try? command(["var", "GIT_AUTHOR_IDENT"], in: folder.path)) == nil {
            _ = try command(["config", "--local", "user.name", "Gistify"], in: folder.path)
            _ = try command(["config", "--local", "user.email", "gistify@users.noreply.github.com"], in: folder.path)
        }
    }
}
