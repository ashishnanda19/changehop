import Foundation

/// The choices on the Handoff screen.
public struct Handoff: Equatable, Sendable {
    public var to: String?
    public var from: String?
    public var task = ""
    public init() {}
}

/// Something the core has prepared and the person has not confirmed yet.
public struct Ask: Identifiable, Sendable {
    public enum Kind: Sendable { case approve, reject, undo, send, automatic, handoff, correct, delete, command, passphrase, passphraseOff, remove, allow, job }

    /// Red on the sheet: it takes something away.
    public var isHard: Bool { [.reject, .undo, .delete, .remove, .passphraseOff].contains(kind) }
    /// The person types a new passphrase on the sheet.
    public var wantsNew: Bool { kind == .passphrase }

    public let id = UUID()
    public let kind: Kind
    public let title: String
    /// What it does, in the core's words.
    public internal(set) var say: String
    public internal(set) var needsPassphrase: Bool
    /// For turning automatic mode on.
    public let plan: Wire.ModePlan?
    /// For starting a job.
    public let job: Wire.JobPlan?
    /// Waiting changes a brief would give away.
    public let reveals: [Wire.Change.Reference]
    public internal(set) var trouble: Trouble?

    let action: String
    let project: String
    let params: [String: any Sendable]
    /// What the challenge must name, besides the action and the project.
    let about: [String: Wire.Value]
    /// Completes "changehop is trying to …" in macOS's own prompt.
    let reason: String
}

/// What the core says a confirmed action did.
public struct Outcome: Identifiable, Sendable {
    public struct Landing: Identifiable, Sendable {
        public let id: String
        public let name: String
        public let line: String
    }

    public let id = UUID()
    public let kind: Ask.Kind
    public let title: String
    public let text: String
    /// The agents it is on its way to.
    public let landings: [Landing]
    /// What to say to the agent, to copy.
    public let copy: String?
}

extension Store {
    // MARK: Asking

    public var canDecide: Bool { page == .changes && change?.waits == true && ask == nil && outcome == nil && !isAsking }

    public func askApprove() async {
        guard let change, change.waits || change.approvalProblem != nil else { return }
        var params: [String: any Sendable] = ["id": change.id, "seen": change.seen, "over": over.sorted()]
        var about: [String: Wire.Value] = ["id": .text(change.id)]
        if let receivers {
            // In the order they are shown.
            let to = change.targets.map(\.id).filter(receivers.contains)
            params["to"] = to
            about["to"] = .list(Set(to))
        }
        await prepare(.approve, "Approve \(change.id)", "approve", params, about, reason: "approve \(change.id)")
    }

    /// The first press opens the note, the second one goes on.
    public func reject() async {
        guard change?.waits == true else { return }
        if isRejecting { await askReject(note: rejectNote) } else { isRejecting = true }
    }

    public func askReject(note: String) async {
        guard let change, change.waits else { return }
        let note = note.trimmingCharacters(in: .whitespacesAndNewlines)
        await prepare(.reject, "Reject \(change.id)", "reject", ["id": change.id, "seen": change.seen, "note": note], ["id": .text(change.id), "note": .init(optional: note)], reason: "reject \(change.id)")
    }

    public func askSend(to agent: Wire.Change.Target) async {
        guard let change else { return }
        await prepare(.send, "Send \(change.id) to \(agent.name)", "send", ["id": change.id, "seen": change.seen, "to": agent.id], ["id": .text(change.id), "to": .text(agent.id)], reason: "send \(change.id) to \(agent.name)")
    }

    public func askUndo(_ id: String) async {
        guard let core, let path = projectPath, !isAsking else { return }
        do {
            let now: Wire.Change = try await core.call("change", project: path, ["id": id])
            await prepare(.undo, "Undo \(id)", "undo", ["id": id, "seen": now.seen], ["id": .text(id)], reason: "undo \(id)")
        } catch {
            note(error)
        }
    }

    public func askAutomatic() async {
        guard let core, let path = projectPath, !isAsking else { return }
        trouble = nil
        do {
            isAsking = true
            defer { isAsking = false }
            // Asks each agent's own program how it is signed in, so it can take a few seconds.
            let plan: Wire.ModePlan = try await core.call("mode.plan", project: path)
            await prepare(.automatic, "Turn on automatic mode?", "mode.automatic", ["seen": plan.seen], ["agents": .list(Set(plan.agents.filter(\.canStart).map(\.id))), "tests": .list(Set(plan.tests.map(\.command)))], reason: "turn on automatic mode in \(project?.name ?? "this project")", plan: plan, again: true)
        } catch {
            note(error)
        }
    }

    public func askHandoff() async {
        guard let brief else { return }
        await prepare(.handoff, "Hand off to \(brief.to.name)", "handoff", ["seen": brief.seen], ["to": .text(brief.to.id)], reason: "give a brief to \(brief.to.name)", reveals: brief.reveals)
    }

    /// The work of a step that waits for permission: exactly what is on screen.
    public func askAllow(_ step: Wire.Job.Step) async {
        guard let job, let seen = step.allow else { return }
        await prepare(.allow, "Allow step \(step.n)?", "job.allow", ["job": job.seq, "step": step.n, "seen": seen], ["job": .number(Double(job.seq)), "step": .number(Double(step.n))], reason: "allow the work of step \(step.n)")
    }

    /// Let a paused job go on where it was. As on the command line, that needs no new yes.
    public func continueJob() async {
        guard let core, let path = projectPath else { return }
        do {
            let done: Wire.Done = try await core.call("job.continue", project: path)
            await refresh()
            said = done.text
        } catch {
            note(error)
        }
    }

    func prepare(_ kind: Ask.Kind, _ title: String, _ action: String, _ params: [String: any Sendable], _ about: [String: Wire.Value], reason: String, plan: Wire.ModePlan? = nil, reveals: [Wire.Change.Reference] = [], again: Bool = false, job: Wire.JobPlan? = nil) async {
        guard let core, let path = projectPath, ask == nil, again || !isAsking else { return }
        isAsking = true
        defer { if !again { isAsking = false } }
        trouble = nil
        do {
            let c: Wire.Challenge = try await core.call("begin", project: path, ["action": action, "params": params])
            guard path == projectPath else { return }
            ask = Ask(kind: kind, title: title, say: c.say, needsPassphrase: c.passphrase, plan: plan, job: job, reveals: reveals, action: action, project: path, params: params, about: about, reason: reason)
        } catch {
            note(error)
        }
    }

    public func cancelAsk() {
        if !isProving { ask = nil }
    }

    // MARK: Confirming

    /// The person pressed Confirm on the sheet. macOS asks for the fingerprint or password now.
    public func confirm(passphrase: String = "", new: String = "") async {
        guard let core, let asked = ask, !isProving else { return }
        isProving = true
        defer { isProving = false }
        ask?.trouble = nil
        do {
            // Asked again, so the time limit starts now and not when the sheet opened.
            let c: Wire.Challenge = try await core.call("begin", project: asked.project, ["action": asked.action, "params": asked.params])
            guard ask?.id == asked.id else { return }
            guard c.say == asked.say, c.passphrase == asked.needsPassphrase else {
                ask?.say = c.say
                ask?.needsPassphrase = c.passphrase
                ask?.trouble = Trouble(problem: "This would do something else now than a moment ago.", next: "Read it again, then confirm. Nothing was done.")
                return
            }
            let done: Wire.Done = try await sign(c, action: asked.action, project: asked.project, about: asked.about, seen: asked.params["seen"] as? String, reason: asked.reason, passphrase: passphrase, new: new)
            finish(asked, done)
        } catch is Cancelled {
            // Nothing went wrong: the sheet stays, so the person can try again or cancel.
        } catch {
            ask?.trouble = error as? Trouble ?? Trouble(problem: error.localizedDescription, next: "Try again.")
        }
        await refresh()
    }

    private func finish(_ asked: Ask, _ done: Wire.Done) {
        // The person may have gone to another project while macOS asked.
        guard asked.project == projectPath else { return }
        ask = nil
        var id = ""
        if case .text(let known)? = asked.about["id"] { id = known }
        switch asked.kind {
        case .automatic, .command, .passphrase, .passphraseOff, .allow:
            said = done.text
        case .job:
            drafting = nil
            lastDraft = nil
            page = .home
            said = done.text
        case .correct:
            // A decision that came with a change is replaced by a new one.
            if let ref = done.ref { memoryId = ref }
            said = done.text
        case .delete:
            memoryId = nil
            said = done.text
        case .remove:
            removing = nil
            said = done.text
        case .approve:
            let notSent = (done.notSent ?? []).map { "\($0.name) does not get it: \($0.why)." }
            let landings = (done.sent ?? []).map { Outcome.Landing(id: $0.id, name: $0.name, line: $0.how) }
            let text = [landings.isEmpty ? done.text : nil, done.refused.flatMap { $0.isEmpty ? nil : "\($0.joined(separator: ", ")) \($0.count == 1 ? "is" : "are") refused." }].compactMap { $0 } + notSent
            outcome = Outcome(kind: .approve, title: "\(id) is approved", text: text.joined(separator: " "), landings: landings, copy: nil)
            decided()
        case .reject:
            outcome = Outcome(kind: .reject, title: "\(id) goes back", text: done.backTo == nil ? done.text ?? "" : "", landings: done.backTo.map { [.init(id: $0.id, name: $0.name, line: (asked.params["note"] as? String)?.isEmpty == false ? "Sees it next time, with your note" : "Sees it next time")] } ?? [], copy: nil)
            decided()
        case .send:
            outcome = Outcome(kind: .send, title: "\(id) is on its way", text: "", landings: done.to.map { [.init(id: $0.id, name: $0.name, line: done.how ?? "")] } ?? [], copy: nil)
        case .undo:
            outcome = Outcome(kind: .undo, title: "\(id) is undone", text: done.text ?? "", landings: [], copy: nil)
        case .handoff:
            outcome = Outcome(kind: .handoff, title: "The brief is ready for \(done.to?.name ?? "it")", text: done.text ?? "", landings: done.to.map { [.init(id: $0.id, name: $0.name, line: "Brief waiting")] } ?? [], copy: done.say)
            handoff.task = ""
        }
    }

    // MARK: No proof needed

    /// Stop what runs, in every project, and go back to manual. Works while locked, like `changehop stop`.
    public func stopAll() async {
        guard let core, !isStopping else { return }
        isStopping = true
        defer { isStopping = false }
        var stopped = 0, failed: [(String, Trouble)] = []
        // Those whose folder is gone cannot be asked, and nothing starts there.
        for p in projects where p.found {
            do {
                let r: Wire.Stopped = try await core.call("stop", project: p.path)
                stopped += r.runs.count
            } catch {
                failed.append((p.name, error as? Trouble ?? Trouble(problem: error.localizedDescription, next: "Try again.")))
            }
        }
        await refresh()
        if let (name, why) = failed.first {
            trouble = Trouble(problem: "changehop could not stop \(failed.map(\.0).joined(separator: ", ")). \(name): \(why.problem)", next: why.next)
        }
        guard failed.isEmpty || stopped > 0 else { return }
        // Stop ends what changehop started. A run the person started in a terminal is theirs.
        let left = projects.reduce(0) { $0 + ($1.running ?? 0) }
        said = [
            stopped == 0 ? (left == 0 ? "Nothing was running." : "No automatic run was going on.") : stopped == 1 ? "Stopped 1 run. Its branch is kept." : "Stopped \(stopped) runs. Their branches are kept.",
            left == 0 ? "" : "\(left == 1 ? "1 run" : "\(left) runs") started in a terminal \(left == 1 ? "goes" : "go") on: stop \(left == 1 ? "it" : "them") there.",
            failed.isEmpty ? "Every project is in manual mode." : "The other projects are in manual mode.",
        ].filter { !$0.isEmpty }.joined(separator: " ")
    }

    struct Nothing: Decodable, Sendable {}

    public func turnManual() async {
        guard let core, let path = projectPath else { return }
        do {
            let _: Nothing = try await core.call("mode.manual", project: path)
            await refresh()
            let running = runs.filter { $0.isRunning && $0.mode == .automatic }.count
            said = "Manual mode is on. Every change waits for you.\(running > 0 ? " \(running == 1 ? "A run that already started goes" : "Runs that already started go") on: Stop all ends \(running == 1 ? "it" : "them")." : "")"
        } catch {
            note(error)
        }
    }

    // MARK: Proving that a person is there

    /// Pair the app with this project if it is not yet, else unlock. One signature either way.
    public func unlock(passphrase: String? = nil) async {
        guard !isProving, let core, let project else { return }
        isProving = true
        defer { isProving = false }
        trouble = nil
        do {
            let pairing = needsPairing
            let action = pairing ? "pair" : "unlock", path = pairing ? project.path : nil
            let params: [String: any Sendable] = pairing ? ["publicKey": try signer.publicKey()] : [:]
            let c: Wire.Challenge = try await core.call("begin", project: path, ["action": action, "params": params])
            let reason = pairing ? "approve changes in \(project.name) from now on, when you confirm each one" : "show the changes that wait for you"
            let _: Nothing = try await sign(c, action: action, project: path, about: params.compactMapValues { ($0 as? String).map { .text($0) } }, seen: nil, reason: reason, passphrase: passphrase ?? "")
            // The person is here now, so macOS may ask whether changehop can show notifications.
            Task { await askForNotices() }
        } catch {
            note(error)
        }
        await refresh()
    }

    /// Sign only what was asked for.
    private func sign<T: Decodable & Sendable>(_ c: Wire.Challenge, action: String, project: String?, about: [String: Wire.Value], seen: String?, reason: String, passphrase: String, new: String = "") async throws -> T {
        guard let core else { throw Cancelled() }
        let text = try? JSONDecoder().decode(Wire.ChallengeText.self, from: Data(c.challenge.utf8))
        guard let text, text.action == action, text.project == project, text.seen == seen, about.allSatisfy({ text.params[$0.key] == $0.value }) else {
            throw Trouble(problem: "changehop asked the app to confirm something else than you chose, so the app did not sign it.", next: "Close the app and look at changehop doctor in a terminal.")
        }
        var answer: [String: any Sendable] = ["nonce": c.nonce, "signature": try await signer.sign(c.challenge, reason: reason)]
        if !passphrase.isEmpty { answer["passphrase"] = passphrase }
        if !new.isEmpty { answer["newPassphrase"] = new }
        return try await core.call("confirm", answer)
    }
}
