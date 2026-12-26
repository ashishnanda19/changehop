import Foundation

/// The first statement of a long text, for a title. "…" says that there is more; the whole text is under Details.
public func brief(_ text: String, atMost limit: Int = 70) -> String {
    let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
    if text.count <= limit, !text.contains("\n") { return text }
    // A line of its own is a title, however short.
    let start = text.prefix { $0 != "\n" }.prefix(limit)
    if start.endIndex < text.endIndex, text[start.endIndex] == "\n" { return start.trimmingCharacters(in: CharacterSet(charactersIn: " .,;:")) + "\u{2026}" }
    // Fewer letters than this say too little.
    let least = text.index(text.startIndex, offsetBy: min(12, start.count))
    let cut = [". ", ": ", "; ", " ("].lazy.compactMap { start.range(of: $0, range: least..<start.endIndex)?.lowerBound }.first
        ?? start.lastIndex(of: " ") ?? start.endIndex
    return start[..<cut].trimmingCharacters(in: CharacterSet(charactersIn: " .,;:")) + "\u{2026}"
}

extension Wire.Change {
    /// What changehop checked about a change. What is wrong or was not checked never counts as fine.
    public struct Verdict: Sendable {
        public struct Line: Hashable, Sendable {
            /// false: it is wrong. nil: nobody knows.
            public let ok: Bool?
            public let text: String
            public let why: String?
            init(_ ok: Bool?, _ text: String, _ why: String?) { (self.ok, self.text, self.why) = (ok, text, why) }
        }
        public internal(set) var fine: [String] = []
        public internal(set) var open: [Line] = []
    }

    /// Without what breaks: that has a box of its own.
    public var verdict: Verdict {
        var v = Verdict()
        if waits {
            if let breaks {
                if let breaksNote { v.open.append(.init(nil, "Only partly checked for broken calls", breaksNote)) } else if breaks.isEmpty { v.fine.append("No broken calls found") }
            } else {
                v.open.append(.init(nil, "Not checked for broken calls", breaksNote))
            }
            if !unreadFolders.isEmpty { v.open.append(.init(nil, "Not checked: \(unreadFolders.joined(separator: ", "))", "changehop cannot read that code.")) }
        }
        if let none = gitNotes.first(where: { $0.kind == "not-checked" }) {
            v.open.append(.init(nil, "Files not compared with git", none.text))
        } else if gitNotes.isEmpty {
            v.fine.append("Files match git")
        } else {
            v.open += gitNotes.map { .init(false, $0.text, nil) }
        }
        if let tests {
            if tests.ok { v.fine.append("Tests passed") } else { v.open.append(.init(false, "Tests failed: \(tests.commands.filter { !$0.ok }.map { "`\($0.command)`" }.joined(separator: ", "))", nil)) }
        } else {
            v.open.append(.init(nil, "Tests not run", testsNote))
        }
        return v
    }
}

extension Wire.Endpoint {
    /// The fields that are different now. None without an earlier version: then every field would look new.
    public var changed: [Wire.Field] {
        comparedWith == nil ? [] : [request, response].flatMap { $0.fields ?? [] }.filter { $0.state != .same }
    }
}

extension Wire.Asked {
    /// What needs a look comes first.
    public var ordered: [Result] { results.filter(\.isOpen) + results.filter { !$0.isOpen } }
}

extension Wire.Asked.Result {
    /// Nobody asked for it, nobody explained it, or git does not show it.
    public var isOpen: Bool { kind != .said || files.contains { $0.confirmed == false } }
    /// true: git shows every file. false: it shows no change in one of them. nil: nobody knows.
    public var shown: Bool? {
        if files.contains(where: { $0.confirmed == false }) { return false }
        return !files.isEmpty && files.allSatisfy { $0.confirmed == true } ? true : nil
    }
}

/// A part of a brief: its first line, and the rest of it.
public struct BriefPart: Identifiable, Equatable, Sendable {
    public let id: Int
    public let title: String
    public let text: String

    /// Every line of the brief is in one of the parts.
    public static func all(_ brief: String) -> [BriefPart] {
        var parts: [(String, [Substring])] = []
        var fresh = true
        for line in brief.split(separator: "\n", omittingEmptySubsequences: false) {
            if line.isEmpty { fresh = true; if !parts.isEmpty { parts[parts.count - 1].1.append(line) }; continue }
            if fresh { parts.append((String(line), [])) } else { parts[parts.count - 1].1.append(line) }
            fresh = false
        }
        return parts.enumerated().map { i, p in BriefPart(id: i, title: p.0, text: p.1.joined(separator: "\n").trimmingCharacters(in: .newlines)) }
    }
}
