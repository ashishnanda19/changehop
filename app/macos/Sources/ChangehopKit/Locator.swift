import Foundation

public struct CorePlace: Equatable, Sendable {
    public let node: URL
    public let program: URL

    public init(node: URL, program: URL) {
        self.node = node
        self.program = program
    }
}

/// What this Mac has of the three things changehop needs.
public struct Found: Equatable, Sendable {
    public enum Part: Equatable, Sendable {
        /// Its version.
        case ok(String)
        /// Too old; its version.
        case old(String)
        case missing
        /// It is there and does not work.
        case broken(Trouble)

        public var isOk: Bool { if case .ok = self { true } else { false } }
    }

    public var node: Part
    public var git: Part
    public var changehop: Part
    public var place: CorePlace?
    /// The person's own changehop, when it is too old and the app uses its own copy.
    public var replaces: String?

    public init(node: Part, git: Part, changehop: Part, place: CorePlace?, replaces: String? = nil) {
        self.node = node
        self.git = git
        self.changehop = changehop
        self.place = place
        self.replaces = replaces
    }

    /// Without git the core must not start: `git` would open Apple's installer unasked.
    public var isReady: Bool { place != nil && git.isOk }
}

/// Finds Node, git and changehop. An app does not get the shell's PATH, so it looks in the usual places too.
public struct Locator: Sendable {
    public static let oldestNode = [22, 13]
    /// The first changehop with `app serve`.
    public static let oldestCore = "0.3.0"

    let home: URL
    /// The repository's copy, in a build made there.
    let development: String?
    /// The changehop this app was built with; the app's own copy must not be older.
    let wanted: String
    /// The Node the person pointed at.
    let chosen: String?
    /// The PATH of the person's terminal.
    let path: [String]
    let exists: @Sendable (String) -> Bool
    let folders: @Sendable (String) -> [String]
    let versionOf: @Sendable (String) -> String?
    /// The version of the changehop package in a folder.
    let coreOf: @Sendable (String) -> String?
    let git: @Sendable ([String]) -> Found.Part

    public init(home: URL = FileManager.default.homeDirectoryForCurrentUser, development: String? = nil, wanted: String = Locator.oldestCore, chosen: String? = nil, path: [String] = []) {
        self.init(
            home: home, development: development, wanted: wanted, chosen: chosen, path: path,
            exists: { FileManager.default.isExecutableFile(atPath: $0) || FileManager.default.fileExists(atPath: $0) },
            folders: { (try? FileManager.default.contentsOfDirectory(atPath: $0)) ?? [] },
            versionOf: Locator.nodeVersion,
            coreOf: Locator.coreVersion,
            git: { Locator.git(path: $0) }
        )
    }

    init(home: URL, development: String?, wanted: String, chosen: String?, path: [String], exists: @escaping @Sendable (String) -> Bool, folders: @escaping @Sendable (String) -> [String], versionOf: @escaping @Sendable (String) -> String?, coreOf: @escaping @Sendable (String) -> String?, git: @escaping @Sendable ([String]) -> Found.Part) {
        self.home = home
        self.development = development
        self.wanted = wanted
        self.chosen = chosen
        self.path = path
        self.exists = exists
        self.folders = folders
        self.versionOf = versionOf
        self.coreOf = coreOf
        self.git = git
    }

    /// The folder of the app's own copy.
    static func ownFolder(_ home: URL) -> URL { home.appending(path: "Library/Application Support/changehop") }

    var nodes: [String] {
        let h = home.path
        // Version managers keep several: the newest first.
        let managed = ["\(h)/.nvm/versions/node": "bin/node", "\(h)/.local/share/fnm/node-versions": "installation/bin/node", "\(h)/.local/share/mise/installs/node": "bin/node", "\(h)/.asdf/installs/nodejs": "bin/node"]
            .sorted { $0.key < $1.key }
            .flatMap { root, inside in
                folders(root).sorted { $0.compare($1, options: .numeric) == .orderedDescending }.map { "\(root)/\($0)/\(inside)" }
            }
        let usual = ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/opt/homebrew/opt/node@24/bin/node", "/opt/homebrew/opt/node@22/bin/node", "\(h)/.volta/bin/node", "\(h)/.local/bin/node", "/opt/local/bin/node"]
        var seen = Set<String>()
        return ([chosen].compactMap { $0 } + usual + managed + path.map { "\($0)/node" }).filter { seen.insert($0).inserted }
    }

    static func numbers(_ version: String) -> [Int] {
        version.trimmingCharacters(in: .whitespacesAndNewlines).drop { $0 == "v" }.prefix { $0 != "-" && $0 != "+" }.split(separator: ".").compactMap { Int($0) }
    }

    static func version(_ version: String, atLeast other: String) -> Bool { !numbers(version).lexicographicallyPrecedes(numbers(other)) }

    /// Whether a changehop of this version has the app interface.
    public static func isUsable(_ core: String) -> Bool { version(core, atLeast: oldestCore) }

    static func supported(_ version: String) -> Bool {
        let n = numbers(version)
        return n.count >= 2 && !n.lexicographicallyPrecedes(oldestNode)
    }

    /// The Node that would be used, without asking for anything else.
    var node: URL? { findNode().0.map { URL(fileURLWithPath: $0) } }

    public func look() -> Found {
        let (node, part) = findNode()
        // In the order in which the core will look for git.
        let dirs = ShellPath.merged("/usr/bin:/bin", with: path, node: URL(fileURLWithPath: node ?? "/usr/local/bin/node")).split(separator: ":").map(String.init)
        var found = Found(node: part, git: git(dirs), changehop: .missing, place: nil)
        guard let node else { return found }

        let beside = URL(fileURLWithPath: node).deletingLastPathComponent().deletingLastPathComponent().path
        var old: String?
        func use(_ folder: String, _ version: String) -> Found {
            found.changehop = .ok(version)
            found.place = CorePlace(node: URL(fileURLWithPath: node), program: URL(fileURLWithPath: "\(folder)/bin/changehop.js"))
            return found
        }
        if let development, exists(development) {
            let folder = URL(fileURLWithPath: development).deletingLastPathComponent().deletingLastPathComponent().path
            return use(folder, coreOf(folder) ?? "")
        }
        // The person's own comes first: then their terminal and the app use the same one.
        for lib in ["\(beside)/lib", "/opt/homebrew/lib", "/usr/local/lib", "\(home.path)/.npm-global/lib"] {
            let folder = "\(lib)/node_modules/changehop"
            guard let version = coreOf(folder) else { continue }
            if Locator.isUsable(version) { return use(folder, version) }
            old = old ?? version
        }
        let own = Locator.ownFolder(home).appending(path: "core/node_modules/changehop").path
        if let version = coreOf(own) {
            if Locator.version(version, atLeast: wanted) {
                found.replaces = old
                return use(own, version)
            }
            old = old ?? version
        }
        if let old { found.changehop = .old(old) }
        return found
    }

    private func findNode() -> (String?, Found.Part) {
        var old: String?
        for path in nodes where exists(path) {
            guard let version = versionOf(path)?.trimmingCharacters(in: .whitespacesAndNewlines) else { continue }
            let plain = version.hasPrefix("v") ? String(version.dropFirst()) : version
            if Locator.supported(version) { return (path, .ok(plain)) }
            old = old ?? plain
        }
        return (nil, old.map { .old($0) } ?? .missing)
    }

    // MARK: Asking the real Mac

    /// Nil when it is not Node: another program's answer does not look like `v24.1.0`.
    static func nodeVersion(_ path: String) -> String? {
        // A broken one must not hold up the app.
        guard let r = Tool.run(path, ["--version"], limit: 5), r.status == 0, r.out.wholeMatch(of: /v\d+\.\d+\.\d+\S*\s*/) != nil else { return nil }
        return r.out
    }

    static func coreVersion(_ folder: String) -> String? {
        struct Package: Decodable { let name: String, version: String }
        guard FileManager.default.fileExists(atPath: "\(folder)/bin/changehop.js"), let data = FileManager.default.contents(atPath: "\(folder)/package.json"), let p = try? JSONDecoder().decode(Package.self, from: data), p.name == "changehop" else { return nil }
        return p.version
    }

    /// Every Mac has /usr/bin/git. Without Apple's tools, starting it opens their installer, so ask for the tools first.
    static func git(
        path: [String],
        exists: (String) -> Bool = { FileManager.default.isExecutableFile(atPath: $0) },
        tools: () -> String? = {
            guard let r = Tool.run("/usr/bin/xcode-select", ["-p"], limit: 5), r.status == 0 else { return nil }
            return r.out.trimmingCharacters(in: .whitespacesAndNewlines)
        },
        ask: (String) -> Found.Part = askGit
    ) -> Found.Part {
        guard let git = path.map({ "\($0)/git" }).first(where: exists) else { return .missing }
        if git == "/usr/bin/git" {
            guard let folder = tools(), exists("\(folder)/usr/bin/git") else { return .missing }
        }
        return ask(git)
    }

    private static func askGit(_ git: String) -> Found.Part {
        guard let r = Tool.run(git, ["--version"], limit: 10) else { return .broken(Trouble(problem: "git does not answer.", next: "Restart your Mac, then open changehop again.")) }
        if r.status == 0 { return .ok(r.out.firstMatch(of: /\d+\.\d+(\.\d+)?/).map { String($0.0) } ?? "") }
        if r.errors.contains("license") { return .broken(Trouble(problem: "git waits until you accept Xcode’s licence.", next: "Open Xcode once and accept it.")) }
        return .broken(Trouble(problem: "git does not work: \(r.errors.split(separator: "\n").first.map(String.init) ?? "it gave no reason")", next: "Install Apple’s command line tools again."))
    }
}
