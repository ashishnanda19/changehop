import Foundation

public struct CorePlace: Equatable, Sendable {
    public let node: URL
    public let program: URL

    public init(node: URL, program: URL) {
        self.node = node
        self.program = program
    }
}

/// Finds Node and changehop. An app does not get the shell's PATH, so it looks in the usual places.
public struct Locator: Sendable {
    public static let oldestNode = (22, 13)

    let home: URL
    /// The repository's copy, in a build made there.
    let development: String?
    let exists: @Sendable (String) -> Bool
    let folders: @Sendable (String) -> [String]
    let versionOf: @Sendable (String) -> String?

    public init(home: URL = FileManager.default.homeDirectoryForCurrentUser, development: String? = nil) {
        self.init(
            home: home,
            development: development,
            exists: { FileManager.default.fileExists(atPath: $0) },
            folders: { ((try? FileManager.default.contentsOfDirectory(atPath: $0)) ?? []).map { name in name } },
            versionOf: Locator.askVersion
        )
    }

    init(home: URL, development: String?, exists: @escaping @Sendable (String) -> Bool, folders: @escaping @Sendable (String) -> [String], versionOf: @escaping @Sendable (String) -> String?) {
        self.home = home
        self.development = development
        self.exists = exists
        self.folders = folders
        self.versionOf = versionOf
    }

    var nodes: [String] {
        let h = home.path
        // Version managers keep several: the newest first.
        let managed = ["\(h)/.nvm/versions/node": "bin/node", "\(h)/.local/share/fnm/node-versions": "installation/bin/node", "\(h)/.local/share/mise/installs/node": "bin/node", "\(h)/.asdf/installs/nodejs": "bin/node"]
            .sorted { $0.key < $1.key }
            .flatMap { root, inside in
                folders(root).sorted { $0.compare($1, options: .numeric) == .orderedDescending }.map { "\(root)/\($0)/\(inside)" }
            }
        return ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/opt/homebrew/opt/node@24/bin/node", "/opt/homebrew/opt/node@22/bin/node", "\(h)/.volta/bin/node", "\(h)/.local/bin/node", "/opt/local/bin/node"] + managed
    }

    static func supported(_ version: String) -> Bool {
        let parts = version.trimmingCharacters(in: .whitespacesAndNewlines).drop { $0 == "v" }.split(separator: ".").compactMap { Int($0) }
        guard parts.count >= 2 else { return false }
        return (parts[0], parts[1]) >= oldestNode
    }

    public func find() throws -> CorePlace {
        var old: String?
        var node: String?
        for path in nodes where exists(path) {
            guard let version = versionOf(path) else { continue }
            if Locator.supported(version) {
                node = path
                break
            }
            old = old ?? version.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        guard let node else {
            if let old { throw Trouble(problem: "This Mac has Node \(old), and changehop needs 22.13 or later.", next: "Install the newest Node from nodejs.org, then press Try again.") }
            throw Trouble(problem: "Node is not on this Mac. changehop runs on it.", next: "Install it from nodejs.org, then press Try again.")
        }
        let beside = URL(fileURLWithPath: node).deletingLastPathComponent().deletingLastPathComponent().path
        let installs = ["\(home.path)/Library/Application Support/changehop", ""].map { $0.isEmpty ? "\(beside)/lib" : $0 } + ["/opt/homebrew/lib", "/usr/local/lib", "\(home.path)/.npm-global/lib"]
        let programs = [development].compactMap { $0 } + installs.map { "\($0)/node_modules/changehop/bin/changehop.js" }
        guard let program = programs.first(where: exists) else {
            throw Trouble(problem: "changehop is not installed on this Mac.", next: "Run npm install -g changehop in a terminal, then press Try again.")
        }
        return CorePlace(node: URL(fileURLWithPath: node), program: URL(fileURLWithPath: program))
    }

    private static func askVersion(_ path: String) -> String? {
        let p = Process(), out = Pipe()
        p.executableURL = URL(fileURLWithPath: path)
        p.arguments = ["--version"]
        p.standardOutput = out
        p.standardError = FileHandle.nullDevice
        guard (try? p.run()) != nil else { return nil }
        // A broken one must not hold up the app.
        DispatchQueue.global().asyncAfter(deadline: .now() + 5) { [pid = p.processIdentifier] in if p.isRunning { kill(pid, SIGKILL) } }
        let data = (try? out.fileHandleForReading.readToEnd()) ?? Data()
        p.waitUntilExit()
        return p.terminationStatus == 0 ? String(data: data, encoding: .utf8) : nil
    }
}
