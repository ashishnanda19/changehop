import Foundation

/// The PATH of the person's terminal. An app opened from Finder gets a shorter
/// one, and changehop would then say that agents and test commands are missing.
public enum ShellPath {
    private static let mark = "changehop-path:"

    /// Ask the login shell once. Only the PATH is taken from its answer; none when it fails or takes too long.
    public static func ask(shell: String = ProcessInfo.processInfo.environment["SHELL"] ?? "/bin/zsh", limit: TimeInterval = 5) -> [String] {
        guard let r = Tool.run(shell, ["-lic", "printf '\\n\(mark)%s\\n' \"$PATH\""], limit: limit) else { return [] }
        let said = r.out
        guard let line = said.split(separator: "\n").last(where: { $0.hasPrefix(mark) }) else { return [] }
        return line.dropFirst(mark.count).split(separator: ":").map(String.init)
    }

    /// The terminal's order first, then what the app already had, then Node's own folder.
    static func merged(_ now: String?, with shell: [String], node: URL) -> String {
        var seen = Set<String>()
        return (shell + (now ?? "").split(separator: ":").map(String.init) + [node.deletingLastPathComponent().path])
            .filter { $0.hasPrefix("/") && seen.insert($0).inserted }
            .joined(separator: ":")
    }

    public static func environment(_ environment: [String: String], with shell: [String], node: URL) -> [String: String] {
        environment.merging(["PATH": merged(environment["PATH"], with: shell, node: node)]) { $1 }
    }
}
