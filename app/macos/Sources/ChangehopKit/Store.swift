import Foundation
import Observation

/// What the windows show. One per app; everything in it came from the core.
@MainActor
@Observable
public final class Store {
    public enum Phase: Equatable {
        case starting
        /// Node, git or changehop is not there yet.
        case missing(Found)
        case stopped(Trouble)
        case ready
    }

    public enum Page: Hashable, CaseIterable { case home, changes, handoff, asked, memory, mode, projects, setup, settings }
    public enum List: Hashable { case waiting, history }

    public private(set) var phase = Phase.starting
    public private(set) var hello: Wire.Hello?
    public private(set) var projects: [Wire.Project] = []
    public private(set) var summary: Wire.Summary?
    public private(set) var changes: Wire.Changes?
    public private(set) var change: Wire.Change?
    public private(set) var code: Wire.Code?
    public private(set) var mode: Wire.ModeView?
    public private(set) var runs: [Wire.Run] = []
    /// The latest job; nil while locked too.
    public private(set) var job: Wire.Job?
    /// The person's own changehop is older than this app and has no answer about jobs.
    public private(set) var cannotShowJobs = false
    public private(set) var report: Wire.Report?
    public private(set) var brief: Wire.Brief?
    public internal(set) var requests: Wire.Requests?
    public internal(set) var requestId: String?
    public internal(set) var memory: Wire.Memory?
    /// A decision's `d3` or a note's `m4`.
    public internal(set) var memoryId: String?
    public internal(set) var memoryQuery = ""
    /// Notes that are done or answered too.
    public internal(set) var showsClosed = false
    public internal(set) var setup: Wire.Setup?
    public internal(set) var commands: Wire.Commands?
    /// What Run now did last.
    public internal(set) var tested: Wire.Tested?
    public internal(set) var settings: Wire.Settings?
    /// What is going on on the Setup screen.
    public internal(set) var isChecking = false
    public internal(set) var isTesting = false
    /// The Add project sheet.
    public var adding: Adding?
    /// The Remove project sheet.
    public var removing: Removing?
    /// The New job sheet.
    public var drafting: Drafting?
    var lastDraft: JobDraft?
    /// Where a clicked notification leads, until the window shows it. The app opens its window when this grows.
    public internal(set) var opened = 0
    /// ⌘F: the search field takes the keyboard, then this is over.
    public var wantsSearch = false
    var openLater: Notice.Place?
    /// The sheet on screen: what the person is about to confirm.
    public internal(set) var ask: Ask?
    /// What a confirmed action did, until the person goes on.
    public internal(set) var outcome: Outcome?
    /// One short sentence about something that needed no proof.
    public var said: String?
    /// The agents the person ticked for the change on screen; nil means the core's own choice.
    public private(set) var receivers: Set<String>?
    /// The changes the person chose the one on screen over.
    public private(set) var over: Set<String> = []
    public var handoff = Handoff()
    /// For the agent whose change is on screen, if it is rejected.
    public var rejectNote = ""
    /// The note is open: the next press asks for the proof.
    public var isRejecting = false
    /// What went wrong last, until it works or the person closes it.
    public var trouble: Trouble?
    public internal(set) var isProving = false
    public internal(set) var isAsking = false
    public internal(set) var isStopping = false
    /// changehop is being downloaded.
    public private(set) var isInstalling = false
    /// Nothing was set up when the app opened: the steps stay on screen until Touch ID is on.
    private var isNew = false
    /// What the Mac had when the app looked last.
    public private(set) var found: Found?

    public internal(set) var projectPath: String?
    public var page = Page.home
    public var list = List.waiting
    public private(set) var changeId: String?

    var core: (any Core)?
    let notices: (any Notices)?
    let machine: (any Machine)?
    let updates: (any Updates)?
    public internal(set) var update = Update.none
    public internal(set) var isLookingForUpdate = false
    var looksNow = true
    /// Shows a disk image in Finder.
    public var openImage: ((URL) -> Void)?
    private var isLooking = false
    private let start: @MainActor () async throws -> any Core
    let signer: any Signer
    let defaults: UserDefaults
    private var refreshing = false
    private var refreshAgain = false
    private var refreshed: [CheckedContinuation<Void, Never>] = []

    public init(signer: any Signer, defaults: UserDefaults = .standard, notices: (any Notices)? = nil, machine: (any Machine)? = nil, updates: (any Updates)? = nil, start: @escaping @MainActor () async throws -> any Core) {
        self.signer = signer
        self.defaults = defaults
        self.notices = notices
        self.machine = machine
        self.updates = updates
        self.start = start
        looksNow = defaults.object(forKey: Self.looksKey) as? Bool ?? true
    }

    public var project: Wire.Project? { projects.first { $0.path == projectPath } }
    public var waitingEverywhere: Int { projects.reduce(0) { $0 + ($1.waiting ?? 0) } }
    public var failedEverywhere: Int { projects.reduce(0) { $0 + ($1.failed ?? 0) } }
    public var isAutomatic: Bool { projects.contains { $0.mode == .automatic } }
    /// Whether Stop has something to end, in any project.
    public var canStop: Bool { isAutomatic || job?.isGoing == true || projects.contains { ($0.running ?? 0) > 0 } }
    public var isLocked: Bool { summary?.locked ?? true }
    public var needsPairing: Bool { project?.pairing != .here }

    /// The list the change on screen belongs to, for Previous and Next.
    public var cards: [Wire.Card] { list == .waiting ? changes?.waiting ?? [] : changes?.history.filter { $0.status != "pending" } ?? [] }

    // MARK: Starting

    public func open() async {
        phase = .starting
        core?.stop()
        core = nil
        if let machine {
            let found = await machine.look(fresh: true)
            self.found = found
            guard found.isReady else {
                isNew = true
                phase = .missing(found)
                return
            }
        }
        do {
            let core = try await start()
            core.onChanged = { [weak self] _ in Task { await self?.refresh() } }
            core.onEnded = { [weak self] trouble in self?.lost(trouble) }
            core.onNotice = { [weak self] notice in Task { await self?.received(notice) } }
            self.core = core
            hello = try await core.call("hello", ["protocol": Wire.version])
            try await load()
            phase = .ready
            sayUpdated()
            await checkNotices()
            if let place = openLater { await open(place) }
        } catch {
            core?.stop()
            core = nil
            lost(error as? Trouble ?? Trouble(problem: error.localizedDescription, next: "Press Try again."))
        }
    }

    /// The first steps are on screen: something is missing, there is no project, or the first one waits for Touch ID.
    public var isFirstRun: Bool {
        switch phase {
        case .missing: true
        case .ready: projects.isEmpty || (isNew && project?.pairing != .here && project?.pairing != .mismatch && project?.problem == nil)
        default: false
        }
    }

    /// While something is missing: the person may have installed it meanwhile.
    public func lookAgain() async {
        guard case .missing = phase, let machine, !isLooking, !isInstalling else { return }
        isLooking = true
        let found = await machine.look(fresh: false)
        self.found = found
        isLooking = false
        guard case .missing = phase, !isInstalling else { return }
        if found.isReady { await open() } else if phase != .missing(found) { phase = .missing(found) }
    }

    public func choose(node path: String) async {
        await getting { try await $0.choose(node: path) }
    }

    public func startGitInstaller() async {
        await getting { try $0.startGitInstaller() }
    }

    public func installCore() async {
        guard !isInstalling else { return }
        isInstalling = true
        await getting { try await $0.installCore() }
        // The app opens each project with the new version, and an old one can no longer read it then.
        if phase == .ready, let old = found?.replaces, !projects.isEmpty {
            trouble = Trouble(problem: "Your agents still start your own changehop \(old), which is now too old for your projects.", next: "In each project, open Setup, press Fix, and restart your agents. In a terminal, update your own with `npm install -g changehop@latest`.")
        }
    }

    private func getting(_ what: @MainActor (any Machine) async throws -> Void) async {
        guard let machine else { return }
        trouble = nil
        do {
            try await what(machine)
            isInstalling = false
            await lookAgain()
        } catch {
            isInstalling = false
            note(error)
        }
    }

    private func lost(_ trouble: Trouble) {
        // Nothing old may stay on screen as if it were still true.
        forget()
        projects = []
        phase = .stopped(trouble)
    }

    private func forget() {
        summary = nil
        changes = nil
        change = nil
        code = nil
        changeId = nil
        mode = nil
        runs = []
        job = nil
        report = nil
        brief = nil
        ask = nil
        outcome = nil
        receivers = nil
        over = []
        rejectNote = ""
        isRejecting = false
        handoff = Handoff()
        requests = nil
        requestId = nil
        memory = nil
        memoryId = nil
        memoryQuery = ""
        showsClosed = false
        setup = nil
        commands = nil
        tested = nil
        settings = nil
        removing = nil
        drafting = nil
        lastDraft = nil
    }

    public func close() {
        core?.stop()
        core = nil
    }

    // MARK: Reading

    /// Reload what is on screen. Calls that come meanwhile are answered by one more reload, and wait for it.
    public func refresh() async {
        if refreshing {
            refreshAgain = true
            return await withCheckedContinuation { refreshed.append($0) }
        }
        refreshing = true
        defer {
            refreshing = false
            let waiting = refreshed
            refreshed = []
            for w in waiting { w.resume() }
        }
        repeat {
            refreshAgain = false
            do {
                try await load()
            } catch {
                note(error)
            }
        } while refreshAgain
    }

    private func load() async throws {
        guard let core else { return }
        let all: Wire.Projects = try await core.call("projects")
        projects = all.projects
        if projects.isEmpty { isNew = true }
        if project == nil {
            forget()
            let last = defaults.string(forKey: "project")
            projectPath = (projects.first { $0.path == last } ?? projects.first { ($0.waiting ?? 0) > 0 } ?? projects.first)?.path
        }
        guard let project, project.problem == nil else {
            forget()
            return
        }
        let path = project.path
        let summary: Wire.Summary = try await core.call("summary", project: path)
        let changes: Wire.Changes? = summary.locked ? nil : try await core.call("changes", project: path)
        let runs: Wire.Runs = try await core.call("runs", project: path)
        var jobs: Wire.Jobs?
        var older = false
        if !summary.locked {
            do { jobs = try await core.call("job", project: path) } catch let trouble as Trouble where trouble.problem.hasPrefix("changehop does not know the call") { older = true }
        }
        let settings: Wire.Settings? = page == .settings ? try await core.call("settings", project: path) : settings
        let commands: Wire.Commands? = page == .setup ? try await core.call("commands", project: path) : commands
        let mode: Wire.ModeView? = page == .mode ? try await core.call("mode", project: path) : mode
        // The person may have chosen another project meanwhile.
        guard path == projectPath else { return }
        self.summary = summary
        self.changes = changes
        self.runs = runs.runs
        job = jobs?.job
        cannotShowJobs = older
        self.mode = mode
        self.settings = settings
        self.commands = commands
        if summary.locked {
            change = nil
            code = nil
            report = nil
            brief = nil
            ask = nil
            requests = nil
            memory = nil
        } else {
            if page == .asked { try await loadRequests() }
            if page == .memory { try await loadMemory() }
            if page == .changes { try await loadChange() }
            if page == .handoff { try await loadBrief() }
            if let report { try await loadReport(report.id) }
        }
    }

    private func loadChange() async throws {
        if changeId == nil { changeId = cards.first?.id }
        guard let core, let path = projectPath, let id = changeId else {
            change = nil
            return
        }
        let loaded: Wire.Change = try await core.call("change", project: path, ["id": id])
        guard path == projectPath, id == changeId else { return }
        if let shown = change, shown.id == id, shown.seen != loaded.seen {
            receivers = nil
            over = []
            code = nil
            if shown.waits, loaded.waits { trouble = Trouble(problem: "\(id) changed while you were looking at it.", next: "You see the new version now. Read it before you decide.") }
        }
        change = loaded
    }

    private func loadReport(_ id: String) async throws {
        guard let core, let path = projectPath else { return }
        let loaded: Wire.Report = try await core.call("run", project: path, ["id": id])
        if path == projectPath { report = loaded }
    }

    /// The brief for the choices on screen, exactly as it would be saved.
    private func loadBrief() async throws {
        let choice = handoff
        guard let core, let path = projectPath, let to = choice.to else {
            brief = nil
            return
        }
        var params: [String: any Sendable] = ["to": to]
        if let from = choice.from { params["from"] = from }
        if !choice.task.isEmpty { params["task"] = choice.task }
        let loaded: Wire.Brief = try await core.call("brief", project: path, params)
        if path == projectPath, choice == handoff { brief = loaded }
    }

    func note(_ error: any Error) {
        if error is Cancelled || error is CancellationError { return }
        if case .stopped = phase { return }
        trouble = error as? Trouble ?? Trouble(problem: error.localizedDescription, next: "Try again.")
    }

    // MARK: Moving around

    public func choose(project path: String) async {
        guard path != projectPath else { return }
        projectPath = path
        defaults.set(path, forKey: "project")
        forget()
        trouble = nil
        await refresh()
    }

    public func show(_ page: Page) async {
        self.page = page
        outcome = nil
        report = nil
        switch page {
        case .home: break
        case .changes:
            // Come back to what waits, not to something long decided.
            if !isLocked, change == nil || change?.waits != true { await show(list: .waiting) }
        case .handoff:
            if handoff.to == nil { handoff.to = agentsToHandTo.first?.id }
            await refresh()
        case .setup:
            await refresh()
            if setup == nil { await check() }
        case .asked, .memory, .mode, .projects, .settings:
            await refresh()
        }
    }

    public var agentsToHandTo: [Wire.Agent] {
        let all = project?.agents ?? []
        return all.count > 1 ? all : []
    }

    /// After the person changed a choice on Handoff.
    public func readBrief() async {
        guard !isLocked else { return }
        do {
            try await loadBrief()
        } catch {
            brief = nil
            note(error)
        }
    }

    public func show(run id: String?) async {
        guard let id else {
            report = nil
            return
        }
        do {
            try await loadReport(id)
        } catch {
            note(error)
        }
    }

    /// Tick or untick an agent for the change on screen.
    public func toggle(receiver id: String) {
        guard let change, change.waits else { return }
        var now = receivers ?? Set(change.targets.filter(\.sent).map(\.id))
        if now.remove(id) == nil { now.insert(id) }
        receivers = now
    }

    public func toggle(over id: String) {
        if over.remove(id) == nil { over.insert(id) }
    }

    public func show(list: List) async {
        self.list = list
        await show(change: cards.first?.id)
    }

    public func show(change id: String?) async {
        page = .changes
        outcome = nil
        report = nil
        if id != changeId {
            change = nil
            code = nil
            receivers = nil
            over = []
            rejectNote = ""
            isRejecting = false
        }
        changeId = id
        // Locked: it opens once the person has unlocked.
        if isLocked { return }
        if let id, let card = changes?.history.first(where: { $0.id == id }) { list = card.status == "pending" ? .waiting : .history }
        do {
            try await loadChange()
        } catch {
            note(error)
        }
    }

    /// The change on screen is decided: come back to the next one that waits.
    func decided() {
        change = nil
        changeId = nil
        code = nil
        receivers = nil
        over = []
        rejectNote = ""
        isRejecting = false
        list = .waiting
    }

    public func step(_ by: Int) async {
        guard canStep(by), let at = place else { return }
        let id = ids[at + by]
        switch page {
        case .asked: requestId = id
        case .memory: memoryId = id
        default: await show(change: id)
        }
    }

    /// What Previous and Next go through on this page.
    private var ids: [String] {
        switch page {
        case .asked: requests?.asked.map(\.id) ?? []
        case .memory: memories.map(\.id)
        case .changes: cards.map(\.id)
        default: []
        }
    }

    private var place: Int? { ids.firstIndex(of: (page == .asked ? request?.id : page == .memory ? memoryItem?.id : changeId) ?? "") }

    public func canStep(_ by: Int) -> Bool {
        place.map { ids.indices.contains($0 + by) } ?? false
    }

    public func toggleCode() async {
        if code != nil {
            code = nil
            return
        }
        guard let core, let path = projectPath, let id = changeId else { return }
        do {
            let loaded: Wire.Code = try await core.call("code", project: path, ["id": id])
            if id == changeId { code = loaded }
        } catch {
            note(error)
        }
    }
}
