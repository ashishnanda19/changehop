import Foundation

/// What `changehop app serve` answers (SPEC.md, Phase 13, "13a as designed").
/// The app shows these as they are: it has no rules of its own.
public enum Wire {
    public static let version = 1

    public struct Agent: Decodable, Hashable, Identifiable, Sendable {
        public let id: String
        public let name: String
    }

    public struct Hello: Decodable, Sendable {
        public struct Paired: Decodable, Sendable {
            public let key: String
            public let fingerprint: String
            public let since: String
        }
        public let core: String
        public let program: String
        public let node: String
        public let unlocked: Bool
        public let paired: Paired?
        /// The agents a project can be set up with.
        public let agents: [AgentChoice]?
    }

    public struct AgentChoice: Decodable, Hashable, Identifiable, Sendable {
        public let id: String
        public let name: String
        public let untested: Bool
        /// Ticked for a new project.
        public let chosen: Bool
    }

    public enum Mode: String, Decodable, Sendable { case manual, automatic }

    public enum Pairing: String, Decodable, Sendable { case none, here, elsewhere, mismatch }

    public struct Project: Decodable, Identifiable, Sendable {
        public let path: String
        public let name: String
        public let found: Bool
        public let problem: Trouble?
        // Missing when the project could not be opened.
        public let mode: Mode?
        public let waiting: Int?
        public let running: Int?
        public let failed: Int?
        public let branch: String?
        public let agents: [Agent]?
        public let pairing: Pairing?
        public let passphrase: Bool?
        public var id: String { path }
    }

    public struct Projects: Decodable, Sendable { public let projects: [Project] }

    /// One line of a list of changes.
    public struct Card: Decodable, Identifiable, Sendable {
        public let id: String
        public let from: Agent
        public let summary: String
        public let breaking: Bool
        public let status: String
        public let statusText: String
        public let createdAt: String
        public let decidedAt: String?
        public let about: String?
        public let contradicts: [String]?
        public let goesTo: [Agent]?
    }

    public struct Need: Decodable, Hashable, Sendable {
        public let kind: String
        public let text: String
        public let more: String?
        public let ids: [String]
    }

    public struct AgentStatus: Decodable, Identifiable, Sendable {
        public let agentId: String
        public let name: String
        public let now: String
        /// In a few words. An older core does not say it.
        public let short: String?
        public let unfinished: [String]
        public let blocked: [String]
        public var id: String { agentId }
    }

    public struct Run: Decodable, Identifiable, Sendable {
        public let id: String
        public let change: String
        public let agent: Agent
        public let mode: Mode
        public let status: String
        /// What went wrong, or nil. Also nil while it runs.
        public let problem: String?
        public let branch: String
        public let startedAt: String
        public let finishedAt: String?
        public var isRunning: Bool { status == "running" }
    }

    struct Runs: Decodable, Sendable { let runs: [Run] }

    /// One run in full.
    public struct Report: Decodable, Identifiable, Sendable {
        public struct Check: Decodable, Hashable, Sendable {
            public let label: String
            public let command: String
            public let ok: Bool
        }
        public let id: String
        public let change: String
        public let agent: Agent
        /// automatic: changehop started it, and Stop ends it. manual: the person did, in a terminal.
        public let mode: Mode
        public let status: String
        public let problem: String?
        public let branch: String
        public let startedAt: String
        public let finishedAt: String?
        public let cleaned: Bool
        /// What the agent said it did.
        public let says: String?
        public let costUsd: Double?
        public let commitNote: String?
        /// nil when git cannot show them; `filesNote` says why.
        public let files: [String]?
        public let filesNote: String?
        public let checks: [Check]?
        public let checksNote: String
        /// nil when git cannot tell.
        public let merged: Bool?
        public let mergedNote: String?
        public var isRunning: Bool { status == "running" }
    }

    public struct Command: Decodable, Hashable, Sendable {
        public let label: String
        public let command: String
    }

    public struct ModeView: Decodable, Sendable {
        public struct Decision: Decodable, Hashable, Sendable {
            public let at: String
            public let action: String
            public let change: String?
            public let run: String?
            /// nil while changehop is locked.
            public let reason: String?
            public let canUndo: Bool
        }
        public let mode: Mode
        /// What still waits for the person in automatic mode. Each follows "it".
        public let rules: [String]
        public let limits: [String]
        public let decisions: [Decision]
        public let commands: [Command]
        public let passphrase: Bool
    }

    /// What turning automatic mode on would do.
    public struct ModePlan: Decodable, Sendable {
        public struct Agent: Decodable, Hashable, Identifiable, Sendable {
            public let id: String
            public let name: String
            public let canStart: Bool
            /// What a run costs and whose terms allow it.
            public let note: String?
            public let why: String?
        }
        public let agents: [Agent]
        public let tests: [Command]
        public let limits: [String]
        public let seen: String
    }

    public struct Brief: Decodable, Sendable {
        public let to: Agent
        public let from: Agent?
        public let task: String?
        public let text: String
        public let size: String
        /// Waiting changes it names: the other agent would learn of them.
        public let reveals: [Change.Reference]
        public let seen: String
    }

    struct Stopped: Decodable, Sendable {
        struct Run: Decodable, Sendable { let id: String }
        let wasAutomatic: Bool
        let runs: [Run]
    }

    /// What a signed action did. Which fields are there depends on the action.
    struct Done: Decodable, Sendable {
        struct Sent: Decodable, Sendable {
            let id: String
            let name: String
            let how: String
        }
        struct NotSent: Decodable, Sendable {
            let name: String
            let why: String
        }
        let text: String?
        let say: String?
        let how: String?
        let sent: [Sent]?
        let notSent: [NotSent]?
        let refused: [String]?
        let backTo: Agent?
        let to: Agent?
        /// The decision that is there now, after a correction.
        let ref: String?
    }

    public struct Event: Decodable, Hashable, Sendable {
        public let at: String
        public let text: String
        public let changes: [String]
    }

    /// Only the first five are there while changehop is locked.
    public struct Summary: Decodable, Sendable {
        public let mode: Mode
        public let waiting: Int
        public let running: Int
        public let failed: Int
        public let locked: Bool
        public let needs: [Need]?
        public let changes: [Card]?
        public let agents: [AgentStatus]?
        public let runs: [Run]?
        public let latest: [Event]?
    }

    public struct NotApplied: Decodable, Identifiable, Sendable {
        public struct Item: Decodable, Sendable {
            public let id: String
            public let breaking: Bool
        }
        public let id: String
        public let name: String
        public let changes: [Item]
    }

    public struct Changes: Decodable, Sendable {
        public let waiting: [Card]
        public let history: [Card]
        public let notApplied: [NotApplied]
    }

    public struct Field: Decodable, Hashable, Sendable {
        public enum State: String, Decodable, Sendable { case same, added, removed, changed }
        public let name: String
        public let type: String
        public let state: State
        public let was: String?
    }

    public struct Shape: Decodable, Hashable, Sendable {
        public let text: String
        /// nil when changehop cannot read it field by field.
        public let fields: [Field]?
    }

    public struct Endpoint: Decodable, Hashable, Sendable {
        public let method: String
        public let path: String
        public let breaking: Bool
        public let request: Shape
        public let response: Shape
        public let note: String?
        public let comparedWith: String?

        /// What it is set against, in words.
        public func standing(waits: Bool) -> String? {
            comparedWith.map { "Compared with \($0)" } ?? (waits ? "New to the other agents" : nil)
        }
    }

    public struct Change: Decodable, Identifiable, Sendable {
        public struct Item: Decodable, Hashable, Sendable {
            public let text: String
            public let breaking: Bool
        }
        public struct Decision: Decodable, Hashable, Sendable {
            public let decision: String
            public let why: String?
        }
        public struct Reference: Decodable, Hashable, Sendable {
            public let id: String
            public let summary: String
        }
        public struct Contradiction: Decodable, Hashable, Sendable {
            public let id: String
            public let from: Agent
            public let status: String
            public let what: String
            public let plain: String
        }
        public struct Target: Decodable, Hashable, Sendable {
            public let id: String
            public let name: String
            public let sent: Bool
            public let why: String
            public let how: String?
        }
        public struct Applied: Decodable, Hashable, Sendable {
            public let id: String
            public let name: String
            public let at: String
        }
        public struct Break: Decodable, Hashable, Sendable {
            public let file: String
            public let line: Int
            public let message: String
        }
        public struct GitNote: Decodable, Hashable, Sendable {
            public let change: String
            public let kind: String
            public let text: String
        }
        public struct Tests: Decodable, Sendable {
            public struct Command: Decodable, Hashable, Sendable {
                public let label: String
                public let command: String
                public let ok: Bool
            }
            public let ok: Bool
            public let at: String
            public let commands: [Command]
        }

        public let id: String
        /// The hash of what is shown: a decision is about exactly this.
        public let seen: String
        public let from: Agent
        public let summary: String
        public let breaking: Bool
        public let status: String
        public let statusText: String
        public let createdAt: String
        public let reason: String?
        public let branch: String?
        public let commit: String?
        public let uncommitted: Bool?
        public let endpoints: [Endpoint]
        public let items: [Item]
        public let decisions: [Decision]
        public let files: [String]
        public let drafts: [Reference]
        public let replaces: [Reference]
        public let contradictions: [Contradiction]
        public let targets: [Target]
        public let applied: [Applied]
        /// nil when changehop did not check; `breaksNote` says why.
        public let breaks: [Break]?
        public let breaksNote: String?
        public let gitNotes: [GitNote]
        public let tests: Tests?
        public let testsNote: String?
        public let unreadFolders: [String]
        public let rejectReason: String?
        public let approvalProblem: String?
        public let canUndo: Bool
        public var waits: Bool { status == "pending" }
    }

    public struct Code: Decodable, Sendable {
        public struct File: Decodable, Hashable, Sendable {
            public let path: String
            public let diff: String?
            public let note: String?
        }
        public let from: String?
        public let files: [File]
        public let note: String?
    }

    public struct Challenge: Decodable, Sendable {
        public let nonce: String
        public let challenge: String
        public let say: String
        public let passphrase: Bool
    }

    /// The part of a challenge the app checks before it signs.
    struct ChallengeText: Decodable {
        let action: String
        let project: String?
        let params: [String: Value]
        let seen: String?
    }

    /// One value in a challenge. The order of a list does not count.
    enum Value: Decodable, Equatable, Sendable, ExpressibleByStringLiteral, ExpressibleByBooleanLiteral {
        case text(String), yes(Bool), number(Double), list(Set<String>), nothing, other

        init(from decoder: any Decoder) throws {
            let v = try decoder.singleValueContainer()
            if v.decodeNil() { self = .nothing } else if let x = try? v.decode(Bool.self) { self = .yes(x) } else if let x = try? v.decode(Double.self) { self = .number(x) } else if let x = try? v.decode(String.self) { self = .text(x) } else if let x = try? v.decode(Set<String>.self) { self = .list(x) } else { self = .other }
        }
        init(stringLiteral value: String) { self = .text(value) }
        init(booleanLiteral value: Bool) { self = .yes(value) }
        /// As the core reads an optional text: empty is none.
        init(optional text: String) { self = text.isEmpty ? .nothing : .text(text) }
    }

    public struct Unlocked: Decodable, Sendable {}
}

/// A problem and what to do about it, in the core's words.
public struct Trouble: Error, Decodable, Equatable, Sendable {
    public let problem: String
    public let next: String

    public init(problem: String, next: String) {
        self.problem = problem
        self.next = next
    }
}

public enum Moment {
    static func date(_ iso: String) -> Date? { try? Date(iso, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)) }

    /// "4 min 12 s"; until now when it has not ended.
    public static func length(from start: String, to end: String?, now: Date = .now) -> String {
        guard let a = date(start), let b = end.map(date) ?? now else { return "Unknown" }
        let s = max(0, Int(b.timeIntervalSince(a)))
        return s < 60 ? "\(s) s" : s < 3600 ? "\(s / 60) min \(s % 60) s" : "\(s / 3600) h \(s % 3600 / 60) min"
    }

    /// "6 min ago", or "" when the time cannot be read.
    public static func ago(_ iso: String, now: Date = .now) -> String {
        guard let date = date(iso) else { return "" }
        let s = max(0, now.timeIntervalSince(date))
        switch s {
        case ..<60: return "just now"
        case ..<3600: return "\(Int(s / 60)) min ago"
        case ..<86400: return "\(Int(s / 3600)) h ago"
        case ..<172_800: return "yesterday"
        default: return date.formatted(.dateTime.day().month(.abbreviated))
        }
    }
}
