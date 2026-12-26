import Foundation

/// What the person writes on the New job sheet.
public struct JobDraft: Equatable, Sendable {
    public struct Step: Identifiable, Equatable, Sendable {
        public let id = UUID()
        public var agent: String
        public var task = ""
        /// The steps it waits for, by number.
        public var after: Set<Int> = []
        /// The only folders it may change; empty is anywhere.
        public var folders: Set<String> = []
    }

    public var task = ""
    public var steps: [Step] = []
    public var minutes: Int
    public var tries: Int
    /// What the job may do besides ordinary code.
    public var allow: Set<String> = []

    public init(minutes: Int = 0, tries: Int = 0) { (self.minutes, self.tries) = (minutes, tries) }

    /// Another step after the last one, by another agent when there is one.
    public mutating func add(_ agents: [String]) {
        let last = steps.last?.agent
        guard let next = agents.first(where: { a in !steps.contains { $0.agent == a } }) ?? agents.first(where: { $0 != last }) ?? agents.first else { return }
        steps.append(Step(agent: next, after: steps.isEmpty ? [] : [steps.count]))
    }

    /// The steps after it keep waiting for what it waited for.
    public mutating func remove(_ id: UUID) {
        guard steps.count > 1, let at = steps.firstIndex(where: { $0.id == id }) else { return }
        let gone = steps.remove(at: at), n = at + 1
        for i in steps.indices {
            var after = steps[i].after
            if after.remove(n) != nil { after.formUnion(gone.after) }
            steps[i].after = Set(after.map { $0 > n ? $0 - 1 : $0 })
        }
    }

    /// With one step, the task says it already.
    func text(of step: Step) -> String { step.task.isEmpty && steps.count == 1 ? task : step.task }

    public var isReady: Bool { !task.isBlank && !steps.isEmpty && steps.allSatisfy { !text(of: $0).isBlank } }

    var params: [String: any Sendable] {
        let steps: [[String: any Sendable]] = steps.map { ["agent": $0.agent, "task": text(of: $0), "after": $0.after.sorted(), "folders": $0.folders.sorted()] }
        return ["task": task, "steps": steps, "minutes": minutes, "tries": tries, "allow": allow.sorted()]
    }
}

/// The New job sheet.
public struct Drafting: Sendable {
    public internal(set) var form: Wire.JobForm?
    public var draft: JobDraft
    public internal(set) var trouble: Trouble?
    public internal(set) var isWorking = false

    public var able: [Wire.JobForm.Agent] { form?.agents.filter { $0.why == nil } ?? [] }
}

private extension String {
    var isBlank: Bool { allSatisfy(\.isWhitespace) }
}

extension Store {
    /// One job at a time.
    public var canStartJob: Bool { phase == .ready && !isLocked && !cannotShowJobs && job?.isGoing != true && projectPath != nil }

    public func startDrafting() async {
        guard canStartJob, let core, let path = projectPath, drafting == nil else { return }
        // What the person wrote before they closed the sheet is still there.
        drafting = Drafting(draft: lastDraft ?? JobDraft())
        do {
            let form: Wire.JobForm = try await core.call("job.form", project: path)
            guard path == projectPath, drafting != nil else { return }
            drafting?.form = form
            let able = Set(drafting?.able.map(\.id) ?? [])
            guard var draft = drafting?.draft else { return }
            if draft.minutes == 0 { (draft.minutes, draft.tries) = (form.minutes, form.tries) }
            // An agent may be gone since.
            if let first = form.agents.first(where: { able.contains($0.id) })?.id {
                for i in draft.steps.indices where !able.contains(draft.steps[i].agent) { draft.steps[i].agent = first }
            }
            if draft.steps.isEmpty { draft.add(form.agents.map(\.id).filter(able.contains)) }
            drafting?.draft = draft
        } catch {
            drafting?.trouble = error as? Trouble ?? Trouble(problem: error.localizedDescription, next: "Try again.")
        }
    }

    public func stopDrafting() {
        guard drafting?.isWorking != true else { return }
        lastDraft = drafting?.draft
        drafting = nil
    }

    /// The plan, in the core's words, and then the one yes for the whole job.
    public func reviewDraft() async {
        guard let core, let path = projectPath, let draft = drafting?.draft, draft.isReady, drafting?.isWorking == false, ask == nil else { return }
        drafting?.isWorking = true
        drafting?.trouble = nil
        defer { drafting?.isWorking = false }
        do {
            var params = draft.params
            let plan: Wire.JobPlan = try await core.call("job.plan", project: path, params)
            params["seen"] = plan.seen
            await prepare(.job, "Start this job?", "job.start", params, [
                "task": .text(draft.task.trimmingCharacters(in: .whitespacesAndNewlines)), "minutes": .number(Double(draft.minutes)), "tries": .number(Double(draft.tries)),
                "allow": .list(draft.allow), "agents": .list(Set(draft.steps.map(\.agent))),
            ], reason: "start a job with \(ListFormatter.localizedString(byJoining: plan.uses.map(\.name)))", job: plan)
            // It would be said behind the sheet.
            if ask == nil, let why = trouble {
                drafting?.trouble = why
                trouble = nil
            }
        } catch {
            drafting?.trouble = error as? Trouble ?? Trouble(problem: error.localizedDescription, next: "Try again.")
        }
    }
}
