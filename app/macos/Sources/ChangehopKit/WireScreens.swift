import Foundation

/// The answers behind Asked and done, Memory, Projects, Setup and Settings.
extension Wire {
    /// One request, with what came of it, as the core puts it together.
    public struct Asked: Decodable, Identifiable, Sendable {
        /// Never "done": changehop sees files, not what a change means.
        public enum State: String, Decodable, Sendable { case reported, extra, unsaid, open, nothing }

        public struct Result: Decodable, Hashable, Sendable {
            /// extra: work nobody asked for. unsaid: files that changed without a word about why.
            public enum Kind: String, Decodable, Sendable { case said, extra, unsaid }
            public struct File: Decodable, Hashable, Sendable {
                public let path: String
                /// nil when git cannot tell.
                public let confirmed: Bool?
            }
            public let kind: Kind
            public let text: String
            public let tag: String
            public let files: [File]
            public let change: String?
            /// A message for the agent, to copy.
            public let undo: String?
        }

        public let id: String
        public let agent: Agent
        public let text: String
        /// "changehop" when it started this agent itself. nil: an older core.
        public let by: String?
        public let source: String
        public let redacted: Bool
        public let createdAt: String
        public let state: State
        public let tag: String
        public let results: [Result]
    }

    /// What changehop found when an agent said it was done. Never "done" itself.
    public struct Receipt: Decodable, Identifiable, Sendable {
        public struct Look: Decodable, Hashable, Sendable {
            public let text: String
            /// For a failed command: the lines that say why.
            public let lines: [String]
        }
        public var id: Int { seq }
        public let seq: Int
        public let agent: Agent
        public let createdAt: String
        /// The commands still run.
        public let running: Bool
        /// Ids of the requests it is about.
        public let requests: [String]
        /// The agent's last message, when it reported nothing.
        public let message: String?
        public let short: String
        public let look: [Look]
        public let proven: [String]
        public let notProven: [String]
    }

    public struct Requests: Decodable, Sendable {
        public struct Unattributed: Decodable, Hashable, Sendable {
            public let worktree: String
            public let files: [String]
        }
        public let capture: Bool
        /// Newest first. nil from a changehop before 0.5.
        public let receipts: [Receipt]?
        public let asked: [Asked]
        public let older: Int
        /// Changed in a folder two agents share, and changehop cannot tell by whom.
        public let unattributed: [Unattributed]
    }

    public struct Memory: Decodable, Sendable {
        struct Decision: Decodable, Sendable {
            let ref: String
            let byYou: Bool
            let change: String?
            let text: String
            let why: String?
            let files: [String]
            let createdAt: String
            let seen: String
        }
        struct Note: Decodable, Sendable {
            let id: String
            let kind: String
            let agent: Agent
            let text: String
            let why: String?
            let files: [String]
            let createdAt: String
            let closed: Bool
            let corrected: Bool
            let outdated: [String]?
            let seen: String
        }
        /// A line of the project's story, whatever it is kept as.
        struct Line: Decodable, Sendable {
            let id: String
            let part: StoryPart
            let kind: String
            let text: String
            let why: String?
            let source: String
            let unsure: String?
            let mark: String?
            let files: [String]
            let pinned: Bool
            let byYou: Bool
            let agent: Agent?
            let change: String?
            /// nil for an approved change: it stays as it was approved.
            let seen: String?
        }
        /// nil from a changehop that has no story yet (0.3.1 and older).
        let story: [Line]?
        /// Lines about the past that wait for the person, in the terminal.
        let waiting: Int?
        let decisions: [Decision]
        let notes: [Note]
        public let more: Int
    }

    public struct Setup: Decodable, Sendable {
        public enum Mark: String, Decodable, Sendable { case ok, problem, unknown, info }
        public struct Line: Decodable, Hashable, Sendable {
            public let mark: Mark
            public let text: String
            public let fix: String?
            /// Repair setup fixes it.
            public let `repair`: Bool?
        }
        public struct Section: Decodable, Hashable, Identifiable, Sendable {
            public let title: String
            public let lines: [Line]
            public var id: String { title }
            /// The worst of its lines.
            public var mark: Mark { [.problem, .unknown, .ok].first { m in lines.contains { $0.mark == m } } ?? .info }
            /// The line that says so.
            public var headline: Line? { lines.first { $0.mark == mark } }
            public var canRepair: Bool { lines.contains { $0.mark == .problem && $0.repair == true } }
        }
        public let folder: String
        public let sections: [Section]
    }

    public struct Commands: Decodable, Sendable {
        public struct Set: Decodable, Hashable, Sendable {
            public let label: String
            public let kind: String
            public let folder: String
            public let command: String
            /// It runs by itself after an agent says it is done, not only when the person asks.
            public let afterAgent: Bool?
        }
        public struct Suggestion: Decodable, Hashable, Sendable {
            public let kind: String
            public let folder: String
            public let command: String
            /// Where changehop found it.
            public let from: String
        }
        public struct Last: Decodable, Sendable {
            public let ok: Bool
            public let finishedAt: String
        }
        public let commands: [Set]
        public let suggestions: [Suggestion]
        /// Their last run on exactly this code.
        public let lastRun: Last?
    }

    public struct Tested: Decodable, Sendable {
        public let exitCode: Int
        public let text: String
    }

    public struct Settings: Decodable, Sendable {
        public struct Kinds: Decodable, Equatable, Sendable {
            public let waiting: Bool
            public let runs: Bool
            public let late: Bool
            public let receipts: Bool?
        }
        public struct Last: Decodable, Sendable {
            public let at: String
            public let ok: Bool
            public let error: String?
            public let handed: Bool?
        }
        public let passphrase: Bool
        public let capture: Bool
        /// nil from a changehop before 0.5.
        public let receipts: Bool?
        public let notifications: Kinds
        public let lastNotification: Last?
    }

    public struct FileAction: Decodable, Hashable, Sendable {
        public let path: String
        /// created, updated or removed.
        public let action: String
    }

    /// What adding a project would write.
    public struct Plan: Decodable, Sendable {
        public let folder: String
        public let name: String
        public let already: Bool
        public let files: [FileAction]
        public let tests: [Commands.Suggestion]
    }

    public struct Added: Decodable, Sendable {
        public struct Next: Decodable, Hashable, Identifiable, Sendable {
            public let id: String
            public let name: String
            public let steps: [String]
        }
        public let path: String
        public let next: [Next]
    }

    /// What removing a project would take away.
    public struct Removal: Decodable, Sendable {
        public struct Run: Decodable, Hashable, Sendable {
            public let id: String
            public let branch: String
        }
        public let files: [FileAction]
        public let runs: [Run]
        public let data: [String]
        public let seen: String
    }

    /// The latest job of a project: one task that agents do in turns, after one yes.
    public struct Job: Decodable, Identifiable, Sendable {
        public enum Status: String, Decodable, Sendable { case running, paused, done, incomplete, stopped }
        public struct Step: Decodable, Identifiable, Sendable {
            public enum Status: String, Decodable, Sendable { case waiting, running, done, question, failed, skipped, stopped }
            public var id: Int { n }
            public let n: Int
            public let agent: Agent
            public let task: String
            public let status: Status
            public let says: String?
            public let files: [String]
            public let questions: [String]
            /// Why it waits or failed, and what to look at.
            public let notes: [String]
            /// The command that shows its work, when it waits for a yes.
            public let see: String?
            /// What a yes to its work is about; nil when it does not wait for one.
            public let allow: String?
        }
        /// An agent whose own session the job needs and does not have.
        public struct Window: Decodable, Identifiable, Sendable {
            public var id: String { agent.id }
            public let agent: Agent
            /// The line that opens it.
            public let command: String
        }
        /// What was checked when it ended.
        public struct Checked: Decodable, Sendable {
            public struct Command: Decodable, Hashable, Sendable {
                public let text: String
                /// nil when it could not run.
                public let ok: Bool?
            }
            public let commands: [Command]
            public let contract: [String]
            public let notAll: Bool
        }
        public var id: Int { seq }
        public let seq: Int
        public let status: Status
        public let task: String
        public let why: String?
        public let branch: String
        public let startedAt: String
        public let finishedAt: String?
        public let done: Int
        public let steps: Int
        public let asks: Int
        public let list: [Step]
        public let windows: [Window]
        public let checked: Checked?
        /// It can still be stopped.
        public var isGoing: Bool { status == .running || status == .paused }
    }

    struct Jobs: Decodable, Sendable { let job: Job? }

    /// What the New job sheet offers.
    public struct JobForm: Decodable, Sendable {
        public struct Agent: Decodable, Identifiable, Sendable {
            public let id: String
            public let name: String
            /// Why it cannot do a step now.
            public let why: String?
        }
        public struct Allowable: Decodable, Identifiable, Sendable {
            public let id: String
            public let text: String
        }
        public let agents: [Agent]
        public let folders: [String]
        public let minutes: Int
        public let tries: Int
        public let maxSteps: Int
        public let allowable: [Allowable]
    }

    /// Everything one yes to a job covers.
    public struct JobPlan: Decodable, Sendable {
        public struct Step: Decodable, Identifiable, Sendable {
            public var id: Int { n }
            public let n: Int
            public let agent: Agent
            public let when: String
            public let `where`: String?
            public let task: String
        }
        public struct Use: Decodable, Identifiable, Sendable {
            public let id: String
            public let name: String
            public let text: String
            public let more: [String]
        }
        public let task: String
        public let steps: [Step]
        public let how: [String]
        /// What checks the work; nil when nothing does.
        public let checks: String?
        public let limits: [String]
        public let uses: [Use]
        public let seen: String
    }

    struct Path: Decodable, Sendable { let path: String }
    struct Reference: Decodable, Sendable { let ref: String }
    struct Id: Decodable, Sendable { let id: String }
}

/// The parts of a project's story, in their order.
public enum StoryPart: String, Decodable, CaseIterable, Sendable {
    case about, built, decision, failed, left, rule

    public var title: String {
        switch self {
        case .about: "What it is"
        case .built: "What is built"
        case .decision: "Decisions"
        case .failed: "What did not work"
        case .left: "What is left"
        case .rule: "Rules"
        }
    }
}

/// One line of the story: a decision, an agent's note, an approved change or something from before changehop came.
public struct MemoryItem: Identifiable, Sendable {
    /// Where it is kept, which says how it is corrected.
    enum Store: String, Sendable { case decision, memory, past, change, seen }

    public let id: String
    let store: Store
    public let part: StoryPart
    /// "Decision", "Goal", "Next step" and so on.
    public let kind: String
    public let text: String
    public let why: String?
    /// Where it comes from, in words.
    public let source: String
    /// Why changehop cannot stand behind it.
    public let unsure: String?
    /// What is different in the code since it was written down.
    public let mark: String?
    public let files: [String]
    public let isPinned: Bool
    public let byYou: Bool
    /// The agent it is from: nil for the person, a change and the past.
    public let agent: Wire.Agent?
    /// The change it came with, or is.
    public let change: String?
    public let isClosed: Bool
    let seen: String

    /// An approved change stays as it was approved, and what changehop saw of a session has no words to correct.
    public var canCorrect: Bool { store != .change && store != .seen }

    /// A doubt as a sentence. A file name at its start keeps its own letters.
    public func sentence(_ doubt: String) -> String {
        let isFile = files.contains { doubt.hasPrefix($0) }
        return "\(isFile ? String(doubt) : doubt.prefix(1).uppercased() + doubt.dropFirst())."
    }

    private static let kinds = ["goal": "Goal", "done": "Done", "next": "Next step", "decision": "Agent's decision", "failed": "Did not work", "question": "Question", "finished": "Finished"]
    private static let parts: [String: StoryPart] = ["done": .built, "decision": .decision, "failed": .failed]

    init(_ l: Wire.Memory.Line) {
        store = switch l.id.first { case "d": .decision; case "m": .memory; case "c": .change; case "s", "q": .seen; default: .past }
        kind = switch store {
        case .memory: Self.kinds[l.kind] ?? l.kind
        case .decision: "Decision"
        case .change: "Change"
        case .seen: l.part == .decision ? "You asked" : "Seen, not noted"
        case .past: [.about: "About", .built: "Built", .decision: "Decision", .rule: "Rule"][l.part] ?? l.part.title
        }
        (id, part, text, why, source, unsure, mark, files, isPinned, byYou, agent, change, isClosed, seen) = (l.id, l.part, l.text, l.why, l.source, l.unsure, l.mark, l.files, l.pinned, l.byYou, l.agent, l.change, false, l.seen ?? "")
    }

    init(_ d: Wire.Memory.Decision) {
        (id, store, part, kind, text, why, unsure, mark, files, isPinned, byYou, agent, change, isClosed, seen) = (d.ref, .decision, .decision, "Decision", d.text, d.why, nil, nil, d.files, false, d.byYou, nil, d.change, false, d.seen)
        source = d.byYou ? "you" : d.change.map { "change \($0)" } ?? "a change"
    }

    init(_ n: Wire.Memory.Note) {
        (id, store, part, kind, text, why, unsure, files, isPinned, byYou, agent, change, isClosed, seen) = (n.id, .memory, Self.parts[n.kind] ?? .left, Self.kinds[n.kind] ?? n.kind, n.text, n.why, nil, n.files, false, false, n.agent, nil, n.closed, n.seen)
        source = "\(n.agent.name)'s note"
        mark = (n.outdated ?? []).isEmpty ? nil : "may be outdated: \((n.outdated ?? []).joined(separator: ", ")) changed since"
    }
}
