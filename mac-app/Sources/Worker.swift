import Darwin
import Foundation

struct RunOptions: Codable {
    var since: String?
    var until: String?
    var days: Int?
    var all: Bool = false
    var referenceTime: Date?

    var label: String {
        if all { return "All dates" }
        if let since, let until { return "\(since) to \(until)" }
        if let days { return "Past \(days) days" }
        return "Scheduled date range"
    }

    var arguments: [String] {
        if all { return ["--all"] }
        if let since, let until { return ["--since", since, "--until", until] }
        if let days { return ["--days", String(days)] }
        return []
    }
}

enum RunStatus: String, Codable {
    case queued, running, completed, stopped, failed, offline, busy, warning, historical

    var label: String {
        switch self {
        case .warning: "Needs attention"
        case .busy: "Skipped · already running"
        case .historical: "Status unavailable"
        default: rawValue.capitalized
        }
    }

    var active: Bool { self == .queued || self == .running }
}

struct RunStats: Codable {
    let scanned: Int
    let saved: Int
    let skipped: Int
    let retrying: Int
    let failed: Int
    let gitStatus: String
}

struct Run: Codable, Identifiable {
    var id = UUID()
    var createdAt = Date()
    let trigger: String
    let options: RunOptions
    var status = RunStatus.queued
    var workerPID: Int32?
    var endedAt: Date?
    var stats: RunStats?
    var note: String?
    var jobLog: String?
    var source: String?
    var kind: String?
    var windowLabel: String?
    var dryRun: Bool?
    var legacyPath: String?

    var sourceLabel: String {
        if source == "cli" {
            return trigger == "scheduled" ? "CLI schedule" : "Terminal"
        }
        return trigger == "scheduled" ? "App schedule" : "App"
    }

    var dateWindowLabel: String {
        windowLabel ?? (source == "cli" && !options.all ? "Date range unavailable" : options.label)
    }
    var canRestart: Bool { source != "cli" && legacyPath == nil }
    var canStop: Bool { effectiveStatus.active && kind != "retry" }

    var directory: URL { Store.runDirectory(id) }
    var metadata: URL { directory.appendingPathComponent("run.json") }
    var console: URL {
        if let legacyPath { return URL(fileURLWithPath: legacyPath) }
        return directory.appendingPathComponent("console.log")
    }
    var stop: URL { directory.appendingPathComponent("stop") }
    var progress: URL { directory.appendingPathComponent("progress.json") }

    var effectiveStatus: RunStatus {
        guard status.active else { return status }
        if let workerPID {
            return kill(workerPID, 0) == 0 || errno == EPERM ? status : .failed
        }
        return Date().timeIntervalSince(createdAt) < 15 ? status : .failed
    }

    func save() throws { try Store.write(self, to: metadata) }
}

struct ProgressUpdate: Codable, Equatable {
    let phase: String
    let title: String?
    let processed: Int
    let total: Int
}

struct WorkerResult: Decodable {
    let stats: RunStats?
    let stopped: Bool?
    let offline: Bool?
    let skippedLocked: Bool?
    let logPath: String?
    let error: String?
}

struct SchedulePolicy: Codable {
    var enabled = false
    var nightly = false
    var hours = 4
    var hour = 22
    var minute = 0
    var next: Date?

    static func load() -> Self { Store.read(Self.self, at: Store.schedule) ?? Self() }

    mutating func advance(from now: Date = .now) {
        next = !enabled ? nil : nightly
            ? Calendar.current.nextDate(after: now, matching: DateComponents(hour: hour, minute: minute),
                                        matchingPolicy: .nextTime, repeatedTimePolicy: .first, direction: .forward)
            : now.addingTimeInterval(Double(hours) * 3600)
    }
}

enum Worker {
    static let agentPlist = "com.gistify.desktop.scheduler.plist"

    private struct JobInput: Encodable {
        let apiKey: String
        var configPath: String?
        var runDir: String?
        var args: [String]?
        var testProvider: String?
        var testModel: String?
        var referenceTimeMs: Double?
    }

    private static func node(input: JobInput, output: FileHandle, githubURL: URL? = nil) throws -> Process {
        guard let resources = Bundle.main.resourceURL else { throw AppError("The app bundle is incomplete.") }
        let process = Process()
        process.executableURL = resources.appendingPathComponent("node/bin/node")
        process.arguments = ["--disable-warning=ExperimentalWarning",
                             resources.appendingPathComponent("engine/bookmark-job/bin/gistify-desktop.js").path]
        process.standardOutput = output
        process.standardError = output
        Git.configure(process, githubURL: githubURL)
        let bytes = try JSONEncoder().encode(input)
        let pipe = Pipe()
        process.standardInput = pipe
        try process.run()
        do {
            try pipe.fileHandleForWriting.write(contentsOf: bytes)
            try pipe.fileHandleForWriting.close()
        } catch {
            process.terminate()
            throw error
        }
        return process
    }

    static func testKey(_ key: String, provider: String, model: String) throws {
        try Store.prepare()
        let temp = Store.root.appendingPathComponent("key-test-\(UUID().uuidString).log")
        defer { try? FileManager.default.removeItem(at: temp) }
        try Data().write(to: temp, options: .withoutOverwriting)
        let output = try FileHandle(forWritingTo: temp)
        defer { try? output.close() }
        let process = try node(input: JobInput(apiKey: key, testProvider: provider, testModel: model), output: output)
        process.waitUntilExit()
        if process.terminationStatus != 0 {
            let detail = Store.tail(temp).trimmingCharacters(in: .whitespacesAndNewlines)
            throw AppError(detail.isEmpty ? "The provider key test failed." : detail)
        }
    }

    static func createRun(_ options: RunOptions, trigger: String) throws -> Run {
        try Store.prepare()
        var anchored = options
        if anchored.referenceTime == nil { anchored.referenceTime = .now }
        let run = Run(trigger: trigger, options: anchored)
        try FileManager.default.createDirectory(at: run.directory, withIntermediateDirectories: false,
                                                attributes: [.posixPermissions: 0o700])
        try run.save()
        return run
    }

    static func start(_ options: RunOptions) throws -> Run {
        var run = try createRun(options, trigger: "manual")
        let process = Process()
        process.executableURL = Bundle.main.executableURL
        process.arguments = ["--run", run.id.uuidString]
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        do {
            try process.run()
        } catch {
            run.status = .failed
            run.note = error.localizedDescription
            run.endedAt = .now
            try run.save()
            throw error
        }
        return run
    }

    private static func withLock(_ work: () throws -> Void) throws -> Bool {
        try Store.prepare()
        let descriptor = open(Store.workerLock.path, O_CREAT | O_RDWR | O_CLOEXEC, 0o600)
        guard descriptor >= 0 else { throw AppError("Could not open the worker lock.") }
        defer { close(descriptor) }
        if flock(descriptor, LOCK_EX | LOCK_NB) != 0 {
            if errno == EWOULDBLOCK { return false }
            throw AppError("Could not acquire the worker lock.")
        }
        try work()
        return true
    }

    static func manual(_ id: UUID) throws {
        let path = Store.runDirectory(id).appendingPathComponent("run.json")
        guard var run = Store.read(Run.self, at: path), run.id == id, run.status == .queued else { return }
        if try !withLock({ try execute(run) }) {
            run.status = .busy
            run.endedAt = .now
            try run.save()
        }
    }

    static func scheduled() throws {
        let policy = SchedulePolicy.load()
        guard policy.enabled, let next = policy.next, next <= Date() else { return }
        _ = try withLock {
            var fresh = SchedulePolicy.load()
            guard fresh.enabled, let next = fresh.next, next <= Date() else { return }
            guard let settings = Store.read(Settings.self, at: Store.config) else { return }
            fresh.advance()
            try Store.write(fresh, to: Store.schedule)
            let run = try createRun(RunOptions(days: settings.lookbackDays), trigger: "scheduled")
            try execute(run)
        }
    }

    private static func execute(_ request: Run) throws {
        var run = request
        run.status = .running
        run.workerPID = getpid()
        try run.save()

        do {
            guard let settings = Store.read(Settings.self, at: Store.config) else {
                throw AppError("Save your configuration in Settings before running.")
            }
            try settings.validate()
            guard let key = try Secrets.key(for: settings.provider), !key.isEmpty else {
                throw AppError("Save an API key for the selected provider in Settings.")
            }
            let configSnapshot = run.directory.appendingPathComponent("config.json")
            try Store.write(settings, to: configSnapshot)
            defer { try? FileManager.default.removeItem(at: configSnapshot) }
            try Data().write(to: run.console, options: .withoutOverwriting)
            let output = try FileHandle(forWritingTo: run.console)
            defer { try? output.close() }
            let process = try node(input: JobInput(apiKey: key, configPath: configSnapshot.path,
                                                   runDir: run.directory.path,
                                                   args: run.options.arguments + ["--trigger", run.trigger],
                                                   referenceTimeMs: run.options.referenceTime.map { $0.timeIntervalSince1970 * 1000 }),
                                   output: output, githubURL: settings.repositoryURL)
            process.waitUntilExit()

            let result = Store.read(WorkerResult.self, at: run.directory.appendingPathComponent("result.json"))
            run.stats = result?.stats
            run.jobLog = result?.logPath
            if process.terminationStatus != 0 || result == nil {
                run.status = .failed
                run.note = result?.error ?? "The bookmark worker exited with code \(process.terminationStatus). See the run log."
            } else if result?.stopped == true {
                run.status = .stopped
            } else if result?.offline == true {
                run.status = .offline
                run.note = "The provider could not be reached."
            } else if result?.skippedLocked == true {
                run.status = .busy
                run.note = "Another run already holds the bookmark job lock."
            } else if let status = run.stats?.gitStatus, status.contains("failed") {
                run.status = .warning
                run.note = status
            } else {
                run.status = .completed
            }
        } catch {
            run.status = .failed
            run.note = error.localizedDescription
        }
        run.endedAt = .now
        try run.save()
    }
}
