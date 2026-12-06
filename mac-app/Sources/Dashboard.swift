import AppKit
import ServiceManagement
import SwiftUI
import UniformTypeIdentifiers

private let workspaceBackground = Color(red: 0.045, green: 0.052, blue: 0.076)
private let sidebar = Color(red: 0.070, green: 0.079, blue: 0.113)
private let surface = Color(red: 0.087, green: 0.098, blue: 0.139)
private let panelBorder = Color.white.opacity(0.09)
private let accent = Color(red: 0.66, green: 0.70, blue: 1)
private let dim = Color(red: 0.62, green: 0.65, blue: 0.74)
private let mint = Color(red: 0.43, green: 0.86, blue: 0.71)

private enum Page: String, CaseIterable {
    case dashboard = "Dashboard"
    case runs = "Runs"
    case repository = "Repository"
    case settings = "Settings"

    var icon: String {
        switch self {
        case .dashboard: "rectangle.grid.2x2"
        case .runs: "clock.arrow.circlepath"
        case .repository: "tray.full"
        case .settings: "gearshape"
        }
    }
}

private enum DateMode: String, CaseIterable, Identifiable {
    case lookback = "Past days"
    case custom = "Date range"
    case all = "All dates"
    var id: Self { self }
}

struct Dashboard: View {
    @State private var page = Page.dashboard
    @State private var settings = Store.read(Settings.self, at: Store.config) ?? Settings()
    @State private var configured = Store.read(Settings.self, at: Store.config) != nil
    @State private var pendingRun: RunOptions?
    @State private var schedule = SchedulePolicy.load()
    @State private var runs: [Run] = []
    @State private var selected: UUID?
    @State private var archivedRuns: [Run] = []
    @State private var lastArchiveScan = Date.distantPast
    @State private var scannedJobLogs: Set<String> = []
    @State private var progress: ProgressUpdate?
    @State private var logContents = ""
    @State private var indexContents = ""
    @State private var dateMode = DateMode.lookback
    @State private var days = 14
    @State private var from = Calendar.current.date(byAdding: .day, value: -14, to: .now) ?? .now
    @State private var until = Date.now
    @State private var providerKey = ""
    @State private var githubToken = ""
    @State private var providerHasKey = false
    @State private var message = ""
    @State private var problem: String?
    @State private var testing = false
    @State private var cloning = false
    @State private var scheduleStatus = SMAppService.Status.notRegistered

    private var service: SMAppService { .agent(plistName: Worker.agentPlist) }
    private var active: Run? { runs.first { $0.effectiveStatus.active } }
    private var latest: Run? { runs.first }
    private var selectedRun: Run? { runs.first { $0.id == selected } ?? latest }
    private var agentReady: Bool { scheduleStatus == .enabled }

    var body: some View {
        HStack(spacing: 0) {
            navigation
            VStack(spacing: 0) {
                topBar
                Divider().overlay(panelBorder)
                switch page {
                case .dashboard: ScrollView { dashboardContent.padding(28) }
                case .runs: history
                case .repository: ScrollView { repository.padding(28) }
                case .settings: ScrollView { settingsContent.padding(28) }
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(workspaceBackground)
        }
        .foregroundStyle(.white)
        .preferredColorScheme(.dark)
        .tint(accent)
        .task {
            days = settings.lookbackDays
            checkKey()
            while !Task.isCancelled {
                refresh()
                try? await Task.sleep(for: .seconds(1))
            }
        }
        .alert("Gistify", isPresented: Binding(get: { problem != nil }, set: { if !$0 { problem = nil } })) {
            Button("OK", role: .cancel) { problem = nil }
        } message: {
            Text(problem ?? "")
        }
    }

    private var navigation: some View {
        VStack(alignment: .leading, spacing: 24) {
            HStack(spacing: 11) {
                Image(systemName: "bookmark.fill")
                    .font(.system(size: 17, weight: .semibold))
                    .foregroundStyle(workspaceBackground)
                    .frame(width: 35, height: 35)
                    .background(accent.gradient, in: RoundedRectangle(cornerRadius: 10))
                Text("Gistify").font(.system(size: 21, weight: .semibold, design: .rounded))
            }
            VStack(spacing: 5) {
                ForEach(Page.allCases, id: \.self) { item in
                    Button {
                        if item != .settings { pendingRun = nil }
                        page = item
                        message = ""
                        refresh()
                    } label: {
                        Label(item.rawValue, systemImage: item.icon)
                            .font(.system(size: 13, weight: page == item ? .semibold : .medium))
                            .foregroundStyle(page == item ? accent : dim)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 10)
                            .background(page == item ? accent.opacity(0.13) : .clear,
                                        in: RoundedRectangle(cornerRadius: 7))
                    }
                    .buttonStyle(.plain)
                }
            }
            Spacer()
            HStack(spacing: 7) {
                Circle().fill(active == nil ? dim : mint).frame(width: 6, height: 6)
                Text(active == nil ? "Local workspace" : "Worker active")
                    .font(.system(size: 11, weight: .medium)).foregroundStyle(dim)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 23)
        .frame(width: 169)
        .frame(maxHeight: .infinity, alignment: .topLeading)
        .background(sidebar)
        .overlay(alignment: .trailing) { Rectangle().fill(panelBorder).frame(width: 1) }
    }

    private var topBar: some View {
        HStack {
            Text(page.rawValue).font(.system(size: 14, weight: .semibold))
            Spacer()
            if let url = settings.repositoryURL {
                Link(destination: url) {
                    Label("Open on GitHub", systemImage: "arrow.up.right")
                }
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(accent)
            }
        }
        .padding(.horizontal, 28)
        .frame(height: 55)
    }

    private var dashboardContent: some View {
        VStack(alignment: .leading, spacing: 20) {
            VStack(alignment: .leading, spacing: 6) {
                Text("Bookmark runs").font(.system(size: 31, weight: .semibold))
                Text("Summarize Firefox bookmarks into your GitHub repository.")
                    .font(.system(size: 13)).foregroundStyle(dim)
            }
            if !configured {
                HStack {
                    VStack(alignment: .leading, spacing: 5) {
                        Text("Connect your workspace").font(.headline)
                        Text("Choose a Firefox profile, Git repository, and LLM provider.").foregroundStyle(dim)
                    }
                    Spacer()
                    Button("Open Settings") { page = .settings }.buttonStyle(.borderedProminent)
                }
                .panel()
            }
            HStack(alignment: .top, spacing: 14) {
                runControls
                scheduleControls
            }
            activity
        }
        .frame(maxWidth: 1100, alignment: .leading)
    }

    private var runControls: some View {
        VStack(alignment: .leading, spacing: 13) {
            sectionTitle("Run now", "play.circle")
            Picker("Date window", selection: $dateMode) {
                ForEach(DateMode.allCases) { Text($0.rawValue).tag($0) }
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            switch dateMode {
            case .lookback:
                Stepper("Past \(days) days", value: $days, in: 1...3650)
            case .custom:
                DatePicker("From", selection: $from, displayedComponents: .date)
                DatePicker("Through", selection: $until, displayedComponents: .date)
            case .all:
                Text("Scan the full bookmark history.").foregroundStyle(dim)
            }
            HStack(spacing: 8) {
                Button { start(options()) } label: { Label("Run now", systemImage: "play.fill") }
                    .buttonStyle(.borderedProminent)
                    .disabled(active != nil)
                if let active, active.canStop {
                    Button("Stop") { stop(active) }
                        .disabled(FileManager.default.fileExists(atPath: active.stop.path))
                } else if active == nil, let previous = runs.first(where: \.canRestart) {
                    Button("Restart") { start(previous.options) }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .panel()
    }

    private var scheduleControls: some View {
        VStack(alignment: .leading, spacing: 13) {
            HStack {
                sectionTitle("Schedule", "calendar")
                Spacer()
                Text(schedule.enabled ? (agentReady ? "Enabled" : "Pending approval") : "Paused")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(schedule.enabled && agentReady ? mint : dim)
            }
            Picker("Frequency", selection: $schedule.nightly) {
                Text("Every few hours").tag(false)
                Text("Nightly").tag(true)
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            if schedule.nightly {
                DatePicker("At", selection: nightlyTime, displayedComponents: .hourAndMinute)
            } else {
                Stepper("Every \(schedule.hours) hours", value: $schedule.hours, in: 1...168)
            }
            if schedule.enabled, let next = schedule.next {
                Text("Next run \(next.formatted(date: .abbreviated, time: .shortened))")
                    .font(.system(size: 11)).foregroundStyle(dim)
            }
            HStack {
                Button(schedule.enabled ? "Update schedule" : "Enable schedule") { updateSchedule(enabled: true) }
                    .buttonStyle(.bordered)
                    .disabled(!configured)
                if schedule.enabled {
                    Button("Pause") { updateSchedule(enabled: false) }
                }
            }
            if schedule.enabled && scheduleStatus == .requiresApproval {
                Button("Allow in System Settings") { SMAppService.openSystemSettingsLoginItems() }
                    .foregroundStyle(accent)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .panel()
    }

    private var activity: some View {
        VStack(alignment: .leading, spacing: 13) {
            HStack {
                sectionTitle(active == nil ? "Latest run" : "Live progress", "waveform.path")
                Spacer()
                if let run = active ?? latest { statusBadge(run.effectiveStatus) }
            }
            if let run = active ?? latest {
                if let active, active.id == run.id {
                    let stopping = FileManager.default.fileExists(atPath: run.stop.path)
                    Text(stopping ? "Stopping after the current bookmark" : progress?.phase ?? "Starting worker")
                        .font(.system(size: 14, weight: .semibold))
                    if let title = progress?.title { Text(title).lineLimit(1).foregroundStyle(dim) }
                    if let progress, progress.total > 0 {
                        ProgressView(value: Double(progress.processed), total: Double(progress.total))
                        Text("\(progress.processed) of \(progress.total) processed")
                            .font(.system(size: 11, design: .monospaced)).foregroundStyle(dim)
                    } else {
                        ProgressView().controlSize(.small)
                    }
                } else {
                    Text(run.dateWindowLabel).font(.system(size: 14, weight: .semibold))
                    Text(run.createdAt.formatted(date: .abbreviated, time: .shortened)).foregroundStyle(dim)
                    if let stats = run.stats { statsRow(stats) }
                    if let note = run.note, note != run.stats?.gitStatus {
                        Text(note).foregroundStyle(dim).textSelection(.enabled)
                    }
                }
                Button { inspect(run) } label: { Label("View run log", systemImage: "text.alignleft") }
                    .buttonStyle(.bordered)
            } else {
                Text("Your first run will appear here.").foregroundStyle(dim)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .panel()
    }

    private var history: some View {
        HSplitView {
            ScrollView {
                VStack(alignment: .leading, spacing: 7) {
                    if runs.isEmpty { Text("No dashboard runs yet.").foregroundStyle(dim).padding(9) }
                    ForEach(runs) { run in
                        Button { inspect(run) } label: {
                            VStack(alignment: .leading, spacing: 5) {
                                Text(run.createdAt.formatted(date: .abbreviated, time: .shortened))
                                    .font(.system(size: 12, weight: .semibold))
                                Text("\(run.sourceLabel) · \(run.dateWindowLabel)")
                                    .font(.system(size: 11)).foregroundStyle(dim).lineLimit(1)
                                HStack {
                                    statusBadge(run.effectiveStatus)
                                    if run.dryRun == true {
                                        Text("Dry run").font(.system(size: 10)).foregroundStyle(dim)
                                    }
                                }
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(10)
                            .background(selectedRun?.id == run.id ? accent.opacity(0.13) : surface,
                                        in: RoundedRectangle(cornerRadius: 8))
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(14)
            }
            .frame(minWidth: 205, idealWidth: 240, maxWidth: 276)
            VStack(alignment: .leading, spacing: 0) {
                if let run = selectedRun {
                    logHeading(run)
                    if let stats = run.stats { statsRow(stats).padding(.horizontal, 18).padding(.bottom, 11) }
                    if let note = run.note, note != run.stats?.gitStatus {
                        Text(note).font(.system(size: 12)).foregroundStyle(dim)
                            .textSelection(.enabled).padding([.horizontal, .bottom], 14)
                    }
                }
                Divider()
                ScrollView([.vertical, .horizontal]) {
                    Text(logContents.isEmpty ? "No log output yet." : logContents)
                        .font(.system(size: 11, design: .monospaced))
                        .foregroundStyle(dim)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .topLeading)
                        .padding(18)
                }
                .background(.black.opacity(0.18))
            }
            .frame(minWidth: 320, maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    private func logHeading(_ run: Run) -> some View {
        HStack {
            Text(run.effectiveStatus.active ? "Live log" : "Run log").font(.headline)
            Spacer()
            if run.canStop {
                Button("Stop") { stop(run) }
                    .disabled(FileManager.default.fileExists(atPath: run.stop.path))
            }
            Button("Reveal log") { NSWorkspace.shared.activateFileViewerSelecting([run.console]) }
                .disabled(!FileManager.default.fileExists(atPath: run.console.path))
        }
        .padding(16)
    }

    private var repository: some View {
        VStack(alignment: .leading, spacing: 18) {
            HStack {
                VStack(alignment: .leading, spacing: 6) {
                    Text("Summary index").font(.system(size: 29, weight: .semibold))
                    Text(settings.repositoryURL?.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
                         ?? (settings.repoPath.isEmpty ? "Choose a destination in Settings." : settings.repoPath))
                        .foregroundStyle(dim).textSelection(.enabled)
                }
                Spacer()
                Button("Refresh") { refresh() }
            }
            if indexContents.isEmpty {
                Text("The summary index will appear after your first successful save.")
                    .foregroundStyle(dim).frame(maxWidth: .infinity, alignment: .leading).panel()
            } else {
                let rows = indexContents.split(separator: "\n").filter { $0.hasPrefix("|") }
                if rows.count > 2 {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(Array(rows.dropFirst(2).reversed().enumerated()), id: \.offset) { _, row in
                            indexRow(String(row))
                            Divider().overlay(panelBorder)
                        }
                    }
                    .panel()
                } else {
                    Text(indexContents).font(.system(size: 12, design: .monospaced))
                        .textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading).panel()
                }
            }
        }
    }

    private func indexRow(_ row: String) -> some View {
        let cells = row.dropFirst().dropLast().replacingOccurrences(of: "\\|", with: "¦")
            .split(separator: "|", omittingEmptySubsequences: false)
            .map { $0.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: "¦", with: "|") }
        return VStack(alignment: .leading, spacing: 6) {
            if cells.count >= 5 {
                Text(cells[2]).font(.system(size: 14, weight: .semibold))
                Text(cells[4]).foregroundStyle(dim).lineLimit(3)
                Text("\(cells[0])   ·   \(cells[1])").font(.system(size: 11, design: .monospaced)).foregroundStyle(accent)
            } else {
                Text(row).foregroundStyle(dim)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, 10)
    }

    private var settingsContent: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack {
                Text("Workspace settings").font(.system(size: 29, weight: .semibold))
                Spacer()
                Button("Import CLI settings…") { importSettings() }
            }
            if let pendingRun {
                Label("Pending run · \(pendingRun.label)", systemImage: "play.circle")
                    .foregroundStyle(accent)
            }
            VStack(alignment: .leading, spacing: 12) {
                sectionTitle("Firefox", "globe")
                folderField("Profile folder", value: $settings.firefoxProfilePath) {
                    let profiles = Store.home.appendingPathComponent("Library/Application Support/Firefox/Profiles")
                    if let folder = pickFolder(start: profiles) { settings.firefoxProfilePath = folder.path }
                }
                labeledField("Bookmark folder", value: $settings.bookmarkFolder, prompt: "All bookmark folders")
                Stepper("Scheduled lookback: \(settings.lookbackDays) days", value: $settings.lookbackDays, in: 1...3650)
            }
            .panel()
            VStack(alignment: .leading, spacing: 12) {
                sectionTitle("GitHub destination", "tray.full")
                folderField("Local checkout", value: $settings.repoPath) {
                    if let folder = pickFolder() {
                        settings.repoPath = folder.path
                        if let url = Git.githubURL(in: folder.path) { settings.githubURL = url }
                    }
                }
                labeledField("Repository URL", value: $settings.githubURL, prompt: "https://github.com/owner/repo")
                HStack {
                    Text("GitHub token").frame(width: 115, alignment: .leading).foregroundStyle(dim)
                    SecureField("Optional · for private HTTPS repositories", text: $githubToken)
                    Link("Get a token", destination: URL(string: "https://github.com/settings/personal-access-tokens")!)
                    Button(cloning ? "Cloning…" : "Clone into folder…") { clone() }
                        .disabled(cloning || settings.repositoryURL == nil || active != nil)
                }
            }
            .panel()
            VStack(alignment: .leading, spacing: 12) {
                sectionTitle("Language model", "sparkles")
                Picker("Provider", selection: providerSelection) {
                    ForEach(Provider.all) { Text($0.id == "openai" ? "OpenAI" : $0.id.capitalized).tag($0.id) }
                }
                labeledField("Model override", value: $settings.model, prompt: Provider.find(settings.provider)?.model ?? "")
                HStack {
                    Text("API key").frame(width: 115, alignment: .leading).foregroundStyle(dim)
                    SecureField(providerHasKey ? "Saved in Keychain" : "Enter API key", text: $providerKey)
                    if let link = Provider.find(settings.provider)?.keyHelp.linkUrl {
                        Link("Get API key", destination: link)
                    }
                    Button(testing ? "Testing…" : "Test key") { testKey() }
                        .disabled(testing || (!providerHasKey && providerKey.isEmpty))
                }
                if providerHasKey {
                    Button("Remove saved API key", role: .destructive) {
                        perform {
                            try Secrets.remove(for: settings.provider)
                            checkKey()
                        }
                    }
                    .buttonStyle(.borderless)
                }
            }
            .panel()
            HStack {
                Button(pendingRun == nil ? "Save settings" : "Save settings and run") { saveSettings() }
                    .buttonStyle(.borderedProminent)
                    .disabled(active != nil || cloning)
                if !message.isEmpty { Text(message).font(.system(size: 12)).foregroundStyle(dim) }
            }
        }
        .frame(maxWidth: 930, alignment: .leading)
    }

    private func labeledField(_ label: String, value: Binding<String>, prompt: String = "") -> some View {
        HStack {
            Text(label).frame(width: 115, alignment: .leading).foregroundStyle(dim)
            TextField(prompt, text: value).accessibilityLabel(label)
        }
    }

    private func folderField(_ label: String, value: Binding<String>, choose: @escaping () -> Void) -> some View {
        HStack {
            labeledField(label, value: value)
            Button("Choose…", action: choose).accessibilityLabel("Choose \(label)")
        }
    }

    private func sectionTitle(_ title: String, _ icon: String) -> some View {
        Label(title, systemImage: icon).font(.system(size: 14, weight: .semibold)).foregroundStyle(.white)
    }

    private func statusBadge(_ status: RunStatus) -> some View {
        let color: Color = status == .completed || status == .running ? mint
            : status == .failed || status == .warning ? .orange : dim
        return Text(status.label)
            .font(.system(size: 10, weight: .semibold))
            .foregroundStyle(color)
            .padding(.horizontal, 7)
            .padding(.vertical, 4)
            .background(color.opacity(0.12), in: Capsule())
    }

    private func statsRow(_ stats: RunStats) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 16) {
                Text("\(stats.scanned) scanned")
                Text("\(stats.saved) saved").foregroundStyle(mint)
                Text("\(stats.skipped) skipped")
                Text("\(stats.retrying + stats.failed) missed")
            }
            Text("Git · \(stats.gitStatus)").textSelection(.enabled)
        }
        .font(.system(size: 11, weight: .medium, design: .monospaced))
        .foregroundStyle(dim)
        .accessibilityElement(children: .combine)
    }

    private var nightlyTime: Binding<Date> {
        Binding {
            Calendar.current.date(bySettingHour: schedule.hour, minute: schedule.minute, second: 0, of: .now) ?? .now
        } set: { time in
            schedule.hour = Calendar.current.component(.hour, from: time)
            schedule.minute = Calendar.current.component(.minute, from: time)
        }
    }

    private func dateArgument(_ date: Date) -> String {
        let format = DateFormatter()
        format.calendar = Calendar(identifier: .gregorian)
        format.locale = Locale(identifier: "en_US_POSIX")
        format.timeZone = .current
        format.dateFormat = "yyyy-MM-dd"
        return format.string(from: date)
    }

    private func options() -> RunOptions {
        switch dateMode {
        case .lookback: RunOptions(days: days)
        case .custom: RunOptions(since: dateArgument(from), until: dateArgument(until))
        case .all: RunOptions(all: true)
        }
    }

    private func start(_ options: RunOptions) {
        perform {
            if let since = options.since, let until = options.until, since > until {
                throw AppError("The start date must be on or before the end date.")
            }
            let saved = Store.read(Settings.self, at: Store.config)
            if let saved, let key = try Secrets.key(for: saved.provider), !key.isEmpty {
                try launch(options)
                return
            }

            pendingRun = options
            page = .settings
            if saved == nil, settings == Settings(), providerKey.isEmpty, githubToken.isEmpty,
               FileManager.default.isReadableFile(atPath: Store.defaultCLIConfig.path) {
                message = "Review your setup, then save to start the run."
                try loadCLISettings(Store.defaultCLIConfig)
                message = "Your CLI settings are ready to review. Save them to start the run."
            } else {
                message = saved == nil
                    ? "Connect your workspace and save to start the run."
                    : "Enter an API key and save to start the run."
            }
        }
    }

    private func launch(_ options: RunOptions) throws {
        let run = try Worker.start(options)
        pendingRun = nil
        selected = run.id
        page = .dashboard
        refresh()
    }

    private func stop(_ run: Run) {
        perform {
            try Data().write(to: run.stop, options: .atomic)
            refresh()
        }
    }

    private func inspect(_ run: Run) {
        selected = run.id
        page = .runs
        refresh()
    }

    private func refresh() {
        configured = Store.read(Settings.self, at: Store.config) != nil
        let recorded = Store.history()
        let jobLogs = Set(recorded.compactMap(\.jobLog))
        if Date().timeIntervalSince(lastArchiveScan) >= 5 || jobLogs != scannedJobLogs {
            archivedRuns = Store.legacyHistory(logDirectory: settings.logDir, excluding: recorded)
            scannedJobLogs = jobLogs
            lastArchiveScan = .now
        }
        runs = (recorded + archivedRuns).sorted { $0.createdAt > $1.createdAt }
        scheduleStatus = service.status
        let storedSchedule = SchedulePolicy.load()
        schedule.enabled = storedSchedule.enabled
        schedule.next = storedSchedule.next
        progress = active.flatMap { Store.read(ProgressUpdate.self, at: $0.progress) }
        if page == .runs {
            logContents = selectedRun.map { Store.tail($0.console) } ?? ""
        }
        if page == .repository, !settings.repoPath.isEmpty {
            let file = URL(fileURLWithPath: settings.repoPath).appendingPathComponent("INDEX.md")
            indexContents = (try? String(contentsOf: file, encoding: .utf8)) ?? ""
        }
    }

    private func updateSchedule(enabled: Bool) {
        perform {
            try Store.prepare()
            if enabled && service.status != .enabled && service.status != .requiresApproval {
                try service.register()
            }
            var policy = schedule
            policy.enabled = enabled
            policy.advance()
            try Store.write(policy, to: Store.schedule)
            schedule = policy
            refresh()
        }
    }

    private func pickFolder(start: URL? = nil) -> URL? {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.canCreateDirectories = true
        panel.directoryURL = start
        return panel.runModal() == .OK ? panel.url : nil
    }

    private func importSettings() {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.json]
        panel.directoryURL = Store.defaultCLIConfig.deletingLastPathComponent()
        guard panel.runModal() == .OK, let url = panel.url else { return }
        perform {
            try loadCLISettings(url)
            message = pendingRun == nil ? "Review the imported settings, then save." : "Review the imported settings, then save to start the run."
        }
    }

    private func loadCLISettings(_ url: URL) throws {
        let imported = try Settings.importCLI(url)
        settings = imported.0
        githubToken = ""
        checkKey()
        providerKey = imported.1
        lastArchiveScan = .distantPast
    }

    private var providerSelection: Binding<String> {
        Binding(get: { settings.provider }, set: { provider in
            settings.provider = provider
            settings.model = ""
            providerKey = ""
            message = ""
            checkKey()
        })
    }

    private func checkKey() {
        providerHasKey = (try? Secrets.key(for: settings.provider)) != nil
    }

    private func cleanSecret(_ value: String) throws -> String {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.rangeOfCharacter(from: .controlCharacters) == nil else {
            throw AppError("Credentials must be a single line.")
        }
        return trimmed
    }

    private func saveGitHubToken() throws {
        let token = try cleanSecret(githubToken)
        guard !token.isEmpty else { return }
        guard let url = settings.repositoryURL, let scope = Git.scope(url.path) else {
            throw AppError("Enter the GitHub repository URL before saving a token.")
        }
        try Secrets.save(token, for: "github:" + scope)
        githubToken = ""
    }

    private func saveSettings() {
        perform {
            settings.model = settings.model.trimmingCharacters(in: .whitespacesAndNewlines)
            settings.githubURL = settings.githubURL.trimmingCharacters(in: .whitespacesAndNewlines)
            try settings.validate()
            let key = try cleanSecret(providerKey)
            if !key.isEmpty { try Secrets.save(key, for: settings.provider) }
            if pendingRun != nil, try Secrets.key(for: settings.provider)?.isEmpty != false {
                throw AppError("Enter an API key for the selected provider before starting the run.")
            }
            try saveGitHubToken()
            try Store.prepare()
            try Store.write(settings, to: Store.config)
            configured = true
            providerKey = ""
            checkKey()
            message = "Settings saved"
            days = settings.lookbackDays
            if let pendingRun { try launch(pendingRun) }
        }
    }

    private func testKey() {
        perform {
            let entered = try cleanSecret(providerKey)
            guard let key = try (entered.isEmpty ? Secrets.key(for: settings.provider) : entered), !key.isEmpty else {
                throw AppError("Enter an API key first.")
            }
            let provider = settings.provider
            let model = settings.resolvedModel
            testing = true
            message = ""
            Task {
                defer { testing = false }
                do {
                    try await Task.detached { try Worker.testKey(key, provider: provider, model: model) }.value
                    message = "\(model) responded successfully."
                } catch {
                    problem = error.localizedDescription
                }
            }
        }
    }

    private func clone() {
        guard let url = settings.repositoryURL, let folder = pickFolder() else { return }
        perform {
            let contents = try FileManager.default.contentsOfDirectory(atPath: folder.path)
            guard contents.isEmpty else { throw AppError("Choose an empty folder for the checkout.") }
            try saveGitHubToken()
            cloning = true
            Task {
                defer { cloning = false }
                do {
                    try await Task.detached { try Git.clone(url, into: folder) }.value
                    settings.repoPath = folder.path
                    message = "Repository cloned. Save settings to use it."
                } catch {
                    problem = error.localizedDescription
                }
            }
        }
    }

    private func perform(_ action: () throws -> Void) {
        do { try action() } catch { problem = error.localizedDescription }
    }
}

private extension View {
    func panel() -> some View {
        padding(16)
            .background(surface, in: RoundedRectangle(cornerRadius: 11))
            .overlay { RoundedRectangle(cornerRadius: 11).strokeBorder(panelBorder) }
    }
}
