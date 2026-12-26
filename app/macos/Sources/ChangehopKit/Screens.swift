import Foundation

/// The Add project sheet. Nothing is written before `done`.
public struct Adding: Sendable {
    public let folder: String
    public internal(set) var agents: Set<String>
    /// Agents the project has already.
    public internal(set) var there: Set<String> = []
    public internal(set) var plan: Wire.Plan?
    public internal(set) var done: Wire.Added?
    public internal(set) var trouble: Trouble?
    public internal(set) var isWorking = false
}

/// The Remove project sheet.
public struct Removing: Sendable {
    public let project: String
    public internal(set) var plan: Wire.Removal?
    /// Delete the runs' worktrees and unmerged branches too.
    public var runs = false
    /// Delete changehop's data too.
    public var data = false
}

private func clean(_ text: String) -> String { text.trimmingCharacters(in: .whitespacesAndNewlines) }

extension Store {
    /// A command for the person's terminal. With the app's own copy there is no `changehop` there, but npm is.
    public func command(_ words: String) -> String {
        "\(hello?.program.contains("/Library/Application Support/changehop/") == true ? "npx changehop" : "changehop") \(words)"
    }

    /// Ask the core, and say what went wrong if it did. Nil then.
    private func ask<T: Decodable & Sendable>(_ call: String, _ params: [String: any Sendable] = [:]) async -> T? {
        guard let core, let path = projectPath else { return nil }
        trouble = nil
        do {
            return try await core.call(call, project: path, params)
        } catch {
            note(error)
            return nil
        }
    }

    // MARK: Asked and done

    /// The request on screen: the one chosen, else the newest.
    public var request: Wire.Asked? { requests?.asked.first { $0.id == requestId } ?? requests?.asked.first }

    public func show(request id: String) { requestId = id }

    /// The newest receipt about the request on screen; without any request, the newest of all.
    public var receipt: Wire.Receipt? {
        guard let request else { return requests?.receipts?.first }
        return requests?.receipts?.first { $0.requests.contains(request.id) }
    }

    /// Where a click on its notification leads: the last request it is about.
    public func show(receipt seq: Int) {
        guard let id = requests?.receipts?.first(where: { $0.seq == seq })?.requests.last else { return }
        requestId = id
    }

    func loadRequests() async throws {
        guard let core, let path = projectPath else { return }
        let loaded: Wire.Requests = try await core.call("requests", project: path)
        if path == projectPath { requests = loaded }
    }

    /// Whether it was saved. If not, what the person typed must stay on screen.
    public func add(request text: String, agent: String) async -> Bool {
        guard let new: Wire.Id = await ask("request.add", ["text": clean(text), "agent": agent]) else { return false }
        requestId = new.id
        await refresh()
        return true
    }

    /// Whether the agents' hooks save what the person asks. On this Mac only.
    public func set(capture on: Bool) async {
        guard let _: Nothing = await ask("capture", ["on": on]) else { return }
        await refresh()
        said = on ? "changehop saves what you ask from now on. Restart your agents so they start doing it." : "changehop no longer saves what you ask. What it saved stays."
    }

    // MARK: Story

    /// Part by part. Notes that are done or answered come last: they are not in the story.
    public var memories: [MemoryItem] {
        guard let memory else { return [] }
        let notes = memory.notes.map { MemoryItem($0) }
        let story = memory.story?.map { MemoryItem($0) } ?? memory.decisions.map { MemoryItem($0) } + notes.filter { !$0.isClosed }
        let there = Set(story.map(\.id))
        return StoryPart.allCases.flatMap { part in story.filter { $0.part == part } } + notes.filter { $0.isClosed && !there.contains($0.id) }
    }
    /// Lines about the past that no agent gets before the person says so in the terminal.
    public var waitingLines: Int { memory?.waiting ?? 0 }
    public var memoryItem: MemoryItem? { memories.first { $0.id == memoryId } ?? memories.first }

    public func show(memory id: String) { memoryId = id }

    func loadMemory() async throws {
        guard let core, let path = projectPath else { return }
        let query = memoryQuery, all = showsClosed
        let loaded: Wire.Memory = try await core.call("memory", project: path, ["query": query, "all": all])
        // The person may have typed on meanwhile.
        if path == projectPath, query == memoryQuery, all == showsClosed { memory = loaded }
    }

    public func search(_ query: String) async {
        memoryQuery = clean(query)
        await readMemory()
    }

    public func searchMemory() async {
        wantsSearch = true
        await show(.memory)
    }

    public func show(closed: Bool) async {
        showsClosed = closed
        await readMemory()
    }

    private func readMemory() async {
        guard !isLocked else { return }
        do {
            try await loadMemory()
        } catch {
            note(error)
        }
    }

    public func add(decision text: String, why: String, files: [String]) async -> Bool {
        guard let new: Wire.Reference = await ask("decision.add", ["text": clean(text), "why": clean(why), "files": files.map(clean).filter { !$0.isEmpty }]) else { return false }
        memoryQuery = ""
        memoryId = new.ref
        await refresh()
        return true
    }

    /// The line still holds although its code changed.
    public func keep(_ item: MemoryItem) async {
        guard let _: Wire.Id = await ask(item.store == .memory ? "memory.keep" : "story.keep", ["id": item.id]) else { return }
        await refresh()
    }

    private func name(_ item: MemoryItem) -> String {
        switch item.store {
        case .decision: "decision"
        case .memory: "note"
        case .past, .change, .seen: "line"
        }
    }

    public func askCorrect(_ item: MemoryItem, text: String, why: String) async {
        guard item.canCorrect else { return }
        let text = clean(text), why = clean(why), key = item.store == .decision ? "ref" : "id"
        await prepare(.correct, "Save your correction?", "\(item.store.rawValue).edit", [key: item.id, "seen": item.seen, "text": text, "why": why], [key: .text(item.id), "text": .text(text), "why": .init(optional: why)], reason: "correct a \(name(item)) your agents are given")
    }

    public func askDelete(_ item: MemoryItem) async {
        guard item.canCorrect else { return }
        let key = item.store == .decision ? "ref" : "id"
        await prepare(.delete, "Delete this \(name(item))?", "\(item.store.rawValue).delete", [key: item.id, "seen": item.seen], [key: .text(item.id)], reason: "delete a \(name(item)) your agents are given")
    }

    // MARK: Projects

    public func startAdding(_ folder: String) async {
        let known = projects.first { $0.path == folder }
        adding = Adding(folder: folder, agents: known == nil ? Set((hello?.agents ?? []).filter(\.chosen).map(\.id)) : [], there: Set(known?.agents?.map(\.id) ?? []))
        await planAdding()
    }

    /// Tick or untick an agent on the sheet.
    public func toggle(adding id: String) async {
        guard adding?.done == nil, adding?.there.contains(id) == false else { return }
        if adding?.agents.remove(id) == nil { adding?.agents.insert(id) }
        await planAdding()
    }

    private func planAdding() async {
        guard let core, let now = adding else { return }
        adding?.trouble = nil
        // Nothing ticked: nothing to plan.
        guard !now.agents.isEmpty else {
            adding?.plan = nil
            return
        }
        do {
            let plan: Wire.Plan = try await core.call("project.plan", ["folder": now.folder, "agents": now.agents.sorted()])
            if adding?.folder == now.folder, adding?.agents == now.agents { adding?.plan = plan }
        } catch {
            guard adding?.folder == now.folder, adding?.agents == now.agents else { return }
            adding?.plan = nil
            adding?.trouble = error as? Trouble ?? Trouble(problem: error.localizedDescription, next: "Try again.")
        }
    }

    public func add() async {
        guard let core, let now = adding, now.plan != nil, !now.isWorking, now.done == nil else { return }
        adding?.isWorking = true
        adding?.trouble = nil
        do {
            let done: Wire.Added = try await core.call("project.add", ["folder": now.folder, "agents": now.agents.sorted()])
            await go(to: done.path)
            adding?.done = done
        } catch {
            adding?.trouble = error as? Trouble ?? Trouble(problem: error.localizedDescription, next: "Try again.")
        }
        adding?.isWorking = false
    }

    /// To a project the list may not have yet.
    private func go(to path: String) async {
        if path == projectPath {
            await refresh()
        } else {
            await choose(project: path)
        }
    }

    /// The person moved the folder.
    public func locate(_ old: String, at folder: String) async {
        guard let core else { return }
        trouble = nil
        do {
            let new: Wire.Path = try await core.call("project.locate", project: old, ["folder": folder])
            await go(to: new.path)
            said = "Found it. Restart your agents so they use the new place."
        } catch {
            note(error)
        }
    }

    /// Take a project off the list whose folder is gone. Deletes nothing.
    public func forget(project path: String) async {
        guard let core else { return }
        trouble = nil
        do {
            let _: Nothing = try await core.call("project.forget", project: path)
            await refresh()
            said = "It is off the list. Nothing was deleted."
        } catch {
            note(error)
        }
    }

    /// Shows what would go. The project becomes the one on screen: its own pairing and unlock count.
    public func startRemoving(_ path: String) async {
        await choose(project: path)
        guard path == projectPath else { return }
        removing = Removing(project: path)
        await planRemoving()
    }

    public func planRemoving() async {
        guard let now = removing, now.project == projectPath, !isLocked else { return }
        if let plan: Wire.Removal = await ask("project.removal"), removing?.project == now.project { removing?.plan = plan }
    }

    public func askRemove() async {
        guard let now = removing, let plan = now.plan else { return }
        // The data is needed to remove the runs' branches.
        let runs = !plan.runs.isEmpty && (now.runs || now.data)
        await prepare(.remove, "Remove \(project?.name ?? "this project")?", "project.remove", ["seen": plan.seen, "runs": runs, "data": now.data], ["runs": .yes(runs), "data": .yes(now.data)], reason: "take changehop out of \(project?.name ?? "this project")")
    }

    // MARK: Setup

    /// `changehop doctor`. It starts programs to ask them things, so only when the person looks.
    public func check() async {
        guard !isChecking else { return }
        isChecking = true
        defer { isChecking = false }
        setup = nil
        let path = projectPath
        let loaded: Wire.Setup? = await ask("doctor")
        if path == projectPath { setup = loaded }
    }

    public func `repair`() async {
        guard !isChecking else { return }
        struct Repaired: Decodable, Sendable { let files: [Wire.FileAction] }
        isChecking = true
        let done: Repaired? = await ask("repair")
        isChecking = false
        await check()
        if let done { said = done.files.isEmpty ? "Every file was as it should be already." : "Repaired \(done.files.count == 1 ? "1 file" : "\(done.files.count) files"). Restart your agents." }
    }

    /// The command changehop runs after an agent's work. It runs on this Mac, so it is signed.
    public func askUse(command: String, kind: String = "test", folder: String = "") async {
        let command = clean(command)
        guard !command.isEmpty else { return }
        await prepare(.command, "Let changehop run this?", "command.set", ["kind": kind, "folder": folder, "command": command], ["kind": .text(kind), "folder": .text(folder), "command": .text(command)], reason: "run a command of yours on this Mac")
    }

    public func runTests() async {
        guard !isTesting else { return }
        isTesting = true
        defer { isTesting = false }
        tested = nil
        let path = projectPath
        let done: Wire.Tested? = await ask("test")
        if path == projectPath { tested = done }
        await refresh()
    }

    // MARK: Settings

    /// Off: changehop compares and runs nothing after an agent.
    public func set(receipts on: Bool) async {
        guard let _: Nothing = await ask("receipts", ["on": on]) else { return }
        await refresh()
    }

    public func set(notify kind: String, on: Bool) async {
        guard let _: Nothing = await ask("notifications", ["kind": kind, "on": on]) else { return }
        await refresh()
    }

    public func askPassphrase() async {
        let there = settings?.passphrase == true
        await prepare(.passphrase, there ? "Change the passphrase" : "Set a passphrase", "passphrase.set", [:], ["change": .yes(there)], reason: there ? "change your approval passphrase" : "set an approval passphrase")
    }

    public func askPassphraseOff() async {
        await prepare(.passphraseOff, "Turn the passphrase off?", "passphrase.off", [:], [:], reason: "turn your approval passphrase off")
    }
}
