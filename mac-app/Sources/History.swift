import CryptoKit
import Foundation

extension Store {
    private static let cliLogDirectories: [URL] = {
        var directories = [home.appendingPathComponent(".local/state/gistify-job/runs")]
        if let data = try? Data(contentsOf: defaultCLIConfig),
           let config = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
           let name = config["logDir"] as? String, !name.isEmpty {
            directories.append(URL(fileURLWithPath: NSString(string: name).expandingTildeInPath))
        }
        return directories
    }()

    static func legacyHistory(logDirectory: String, excluding recorded: [Run]) -> [Run] {
        let directories = Set((cliLogDirectories + [URL(fileURLWithPath: logDirectory)]).map {
            $0.resolvingSymlinksInPath().standardizedFileURL.path
        })
        let known = Set(recorded.compactMap(\.jobLog).map {
            URL(fileURLWithPath: $0).resolvingSymlinksInPath().standardizedFileURL.path
        })
        let ids = Set(recorded.map { $0.id.uuidString })

        return directories.flatMap { directoryPath in
            let directory = URL(fileURLWithPath: directoryPath, isDirectory: true)
            return (try? FileManager.default.contentsOfDirectory(
                at: directory, includingPropertiesForKeys: [.isRegularFileKey], options: [.skipsHiddenFiles]
            )) ?? []
        }.compactMap { log in
            let canonical = log.resolvingSymlinksInPath().standardizedFileURL
            // Per-run logs start with a date. Generic launchd output and latest.log aren't runs.
            guard log.pathExtension == "log", log.lastPathComponent.first?.isNumber == true,
                  (try? log.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true,
                  !known.contains(canonical.path),
                  !ids.contains(String(log.deletingPathExtension().lastPathComponent.suffix(36)).uppercased())
            else { return nil }
            return Run.fromLegacyLog(canonical)
        }
    }
}

private extension Run {
    static func fromLegacyLog(_ url: URL) -> Run? {
        guard let file = try? FileHandle(forReadingFrom: url) else { return nil }
        defer { try? file.close() }
        guard let bytes = try? file.read(upToCount: 2048) else { return nil }
        let head = String(decoding: bytes, as: UTF8.self).components(separatedBy: "\n")
        guard head.first == "=== Gistify Bookmark Job ===",
              let header = head.first(where: { $0.hasPrefix("Started: ") }) else { return nil }

        let parts = header.dropFirst("Started: ".count).components(separatedBy: " | Trigger: ")
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        guard let timestamp = parts.first, let date = formatter.date(from: timestamp) else { return nil }

        let bytesID = Array(SHA256.hash(data: Data(url.path.utf8)).prefix(16))
        let uuid = UUID(uuid: (bytesID[0], bytesID[1], bytesID[2], bytesID[3],
                               bytesID[4], bytesID[5], bytesID[6], bytesID[7],
                               bytesID[8], bytesID[9], bytesID[10], bytesID[11],
                               bytesID[12], bytesID[13], bytesID[14], bytesID[15]))
        let trigger = parts.last?.hasPrefix("scheduled") == true ? "scheduled" : "manual"
        var run = Run(id: uuid, createdAt: date, trigger: trigger, options: RunOptions())
        run.source = "cli"
        run.legacyPath = url.path
        run.dryRun = header.hasSuffix("(DRY RUN)")
        run.windowLabel = head.first { $0.hasPrefix("Window: ") }.map {
            $0.dropFirst("Window: ".count).components(separatedBy: " | Scope: ")[0]
        } ?? "Date range unavailable"

        let tail = Store.tail(url, maximumBytes: 8192).components(separatedBy: "\n")
        let lines = head + tail
        let summary = lines.last { $0.hasPrefix("Summary: ") }
        if let summary { run.stats = statsFromSummary(summary) }
        if let error = lines.last(where: { $0.hasPrefix("[ERROR] ") }) {
            run.status = .failed
            run.note = String(error.dropFirst("[ERROR] ".count))
        } else if lines.contains(where: { $0.hasPrefix("[OFFLINE]") }) {
            run.status = .offline
        } else if lines.contains(where: { $0.hasPrefix("[LOCKED]") }) {
            run.status = .busy
        } else if lines.contains(where: { $0.hasPrefix("[STOPPED]") }) {
            run.status = .stopped
        } else if run.stats?.gitStatus.contains("failed") == true {
            run.status = .warning
        } else {
            run.status = summary == nil ? .historical : .completed
        }
        return run
    }

    static func statsFromSummary(_ summary: String) -> RunStats? {
        let sections = summary.components(separatedBy: " git=\"")
        guard sections.count == 2, let end = sections[1].firstIndex(of: "\"") else { return nil }
        var counts: [String: Int] = [:]
        for field in sections[0].split(separator: " ") {
            let parts = field.split(separator: "=", maxSplits: 1)
            if parts.count == 2 { counts[String(parts[0])] = Int(parts[1]) }
        }
        guard let scanned = counts["scanned"], let saved = counts["saved"],
              let skipped = counts["skipped"], let retrying = counts["retrying"], let failed = counts["failed"]
        else { return nil }
        return RunStats(scanned: scanned, saved: saved, skipped: skipped, retrying: retrying, failed: failed,
                        gitStatus: String(sections[1][..<end]))
    }
}
