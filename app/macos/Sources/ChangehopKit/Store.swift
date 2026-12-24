import Foundation
import Observation

/// What the windows show. One per app; everything in it came from the core.
@MainActor
@Observable
public final class Store {
    public enum Phase: Equatable {
        case starting
        case stopped(Trouble)
        case ready
    }

    public enum Page: Hashable { case home, changes }
    public enum List: Hashable { case waiting, history }

    public private(set) var phase = Phase.starting
    public private(set) var hello: Wire.Hello?
    public private(set) var projects: [Wire.Project] = []
    public private(set) var summary: Wire.Summary?
    public private(set) var changes: Wire.Changes?
    public private(set) var change: Wire.Change?
    public private(set) var code: Wire.Code?
    /// What went wrong last, until it works or the person closes it.
    public var trouble: Trouble?
    public private(set) var isProving = false

    public private(set) var projectPath: String?
    public var page = Page.home
    public var list = List.waiting
    public private(set) var changeId: String?

    private var core: (any Core)?
    private let start: @MainActor () async throws -> any Core
    private let signer: any Signer
    private let defaults: UserDefaults
    private var refreshing = false
    private var refreshAgain = false

    public init(signer: any Signer, defaults: UserDefaults = .standard, start: @escaping @MainActor () async throws -> any Core) {
        self.signer = signer
        self.defaults = defaults
        self.start = start
    }

    public var project: Wire.Project? { projects.first { $0.path == projectPath } }
    public var waitingEverywhere: Int { projects.reduce(0) { $0 + ($1.waiting ?? 0) } }
    public var failedEverywhere: Int { projects.reduce(0) { $0 + ($1.failed ?? 0) } }
    public var isAutomatic: Bool { projects.contains { $0.mode == .automatic } }
    public var isLocked: Bool { summary?.locked ?? true }
    public var needsPairing: Bool { project?.pairing != .here }

    /// The list the change on screen belongs to, for Previous and Next.
    public var cards: [Wire.Card] { list == .waiting ? changes?.waiting ?? [] : changes?.history.filter { $0.status != "pending" } ?? [] }

    // MARK: Starting

    public func open() async {
        phase = .starting
        core?.stop()
        core = nil
        do {
            let core = try await start()
            core.onChanged = { [weak self] _ in Task { await self?.refresh() } }
            core.onEnded = { [weak self] trouble in self?.lost(trouble) }
            self.core = core
            hello = try await core.call("hello", ["protocol": Wire.version])
            try await load()
            phase = .ready
        } catch {
            core?.stop()
            core = nil
            lost(error as? Trouble ?? Trouble(problem: error.localizedDescription, next: "Press Try again."))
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
    }

    public func close() {
        core?.stop()
        core = nil
    }

    // MARK: Reading

    /// Reload what is on screen. Calls that come meanwhile are answered by one more reload.
    public func refresh() async {
        if refreshing {
            refreshAgain = true
            return
        }
        refreshing = true
        defer { refreshing = false }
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
        // The person may have chosen another project meanwhile.
        guard path == projectPath else { return }
        self.summary = summary
        self.changes = changes
        if summary.locked {
            change = nil
            code = nil
        } else if page == .changes {
            try await loadChange()
        }
    }

    private func loadChange() async throws {
        // History opens as a list.
        if changeId == nil, list == .waiting { changeId = cards.first?.id }
        guard let core, let path = projectPath, let id = changeId else {
            change = nil
            return
        }
        let loaded: Wire.Change = try await core.call("change", project: path, ["id": id])
        guard path == projectPath, id == changeId else { return }
        change = loaded
    }

    private func note(_ error: any Error) {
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
        guard page == .changes, !isLocked else { return }
        // Come back to what waits, not to something long decided.
        if change == nil || change?.waits != true { await show(list: .waiting) }
    }

    public func show(list: List) async {
        self.list = list
        await show(change: list == .waiting ? cards.first?.id : nil)
    }

    public func show(change id: String?) async {
        page = .changes
        if id != changeId {
            change = nil
            code = nil
        }
        changeId = id
        if let id, let card = changes?.history.first(where: { $0.id == id }) { list = card.status == "pending" ? .waiting : .history }
        do {
            try await loadChange()
        } catch {
            note(error)
        }
    }

    public func step(_ by: Int) async {
        guard let at = cards.firstIndex(where: { $0.id == changeId }), cards.indices.contains(at + by) else { return }
        await show(change: cards[at + by].id)
    }

    public func canStep(_ by: Int) -> Bool {
        cards.firstIndex { $0.id == changeId }.map { cards.indices.contains($0 + by) } ?? false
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

    // MARK: Proving that a person is there

    /// Pair the app with this project if it is not yet, else unlock. One signature either way.
    public func unlock(passphrase: String? = nil) async {
        guard !isProving, let project else { return }
        isProving = true
        defer { isProving = false }
        trouble = nil
        do {
            if needsPairing {
                try await prove("pair", project: project.path, ["publicKey": signer.publicKey()], reason: "approve changes in \(project.name) from now on, when you confirm each one", passphrase: passphrase)
            } else {
                try await prove("unlock", project: nil, [:], reason: "show the changes that wait for you", passphrase: nil)
            }
            try await load()
        } catch {
            note(error)
        }
    }

    private func prove(_ action: String, project: String?, _ params: [String: any Sendable], reason: String, passphrase: String?) async throws {
        guard let core else { return }
        let c: Wire.Challenge = try await core.call("begin", project: project, ["action": action, "params": params])
        // Sign only what was asked for.
        let text = try? JSONDecoder().decode(Wire.ChallengeText.self, from: Data(c.challenge.utf8))
        guard let text, text.action == action, text.project == project else {
            throw Trouble(problem: "changehop asked the app to confirm something else than you chose, so the app did not sign it.", next: "Close the app and look at changehop doctor in a terminal.")
        }
        var answer: [String: any Sendable] = ["nonce": c.nonce, "signature": try await signer.sign(c.challenge, reason: reason)]
        if let passphrase, !passphrase.isEmpty { answer["passphrase"] = passphrase }
        let _: Wire.Unlocked = try await core.call("confirm", answer)
    }
}
