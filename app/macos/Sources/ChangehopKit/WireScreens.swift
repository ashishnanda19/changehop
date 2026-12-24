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
        public let source: String
        public let redacted: Bool
        public let createdAt: String
        public let state: State
        public let tag: String
        public let results: [Result]
    }

    public struct Requests: Decodable, Sendable {
        public struct Unattributed: Decodable, Hashable, Sendable {
            public let worktree: String
            public let files: [String]
        }
        public let capture: Bool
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
        }
        public struct Last: Decodable, Sendable {
            public let at: String
            public let ok: Bool
            public let error: String?
            public let handed: Bool?
        }
        public let passphrase: Bool
        public let capture: Bool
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

    struct Path: Decodable, Sendable { let path: String }
    struct Reference: Decodable, Sendable { let ref: String }
    struct Id: Decodable, Sendable { let id: String }
}

/// A decision or an agent's note, in one list.
public struct MemoryItem: Identifiable, Sendable {
    public let id: String
    public let isDecision: Bool
    /// "Decision", "Goal", "Next step" and so on.
    public let kind: String
    public let text: String
    public let why: String?
    public let files: [String]
    public let createdAt: String
    public let byYou: Bool
    /// Who wrote it: nil for the person and for a change's decision.
    public let agent: Wire.Agent?
    /// The change a decision came with.
    public let change: String?
    public let isClosed: Bool
    /// Files that changed since the note was saved.
    public let outdated: [String]
    let seen: String

    init(_ d: Wire.Memory.Decision) {
        (id, isDecision, kind, text, why, files, createdAt, byYou, agent, change, isClosed, outdated, seen) = (d.ref, true, "Decision", d.text, d.why, d.files, d.createdAt, d.byYou, nil, d.change, false, [], d.seen)
    }

    init(_ n: Wire.Memory.Note) {
        let names = ["goal": "Goal", "done": "Done", "next": "Next step", "decision": "Agent's decision", "failed": "Did not work", "question": "Question"]
        (id, isDecision, kind, text, why, files, createdAt, byYou, agent, change, isClosed, outdated, seen) = (n.id, false, names[n.kind] ?? n.kind, n.text, n.why, n.files, n.createdAt, false, n.agent, nil, n.closed, n.outdated ?? [], n.seen)
    }
}
