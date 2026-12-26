import Foundation

/// The Mac the app runs on: what it has, and getting what it lacks. A stand-in in tests.
@MainActor
public protocol Machine: AnyObject {
    /// `fresh` asks the login shell for its PATH again, which takes a moment.
    func look(fresh: Bool) async -> Found
    /// Use this Node from now on. Throws when it is not one that works.
    func choose(node: String) async throws
    /// Apple's own window for the command line tools.
    func startGitInstaller() throws
    /// Download changehop for this app only.
    func installCore() async throws
    /// The app's own copy of changehop, for a new version of the app. The person's own is left alone.
    func updateCore(to version: String) async throws
}

@MainActor
public final class ThisMac: Machine {
    private let home: URL
    private let development: String?
    private let wanted: String
    private let defaults: UserDefaults
    private let environment: [String: String]
    /// What npm installs instead; a packed file in tests.
    var package: String?
    private var shell: [String]?
    public private(set) var found: Found?

    public init(home: URL = FileManager.default.homeDirectoryForCurrentUser, development: String?, wanted: String?, defaults: UserDefaults = .standard, environment: [String: String] = ProcessInfo.processInfo.environment) {
        self.home = home
        self.development = development
        self.wanted = wanted ?? Locator.oldestCore
        self.defaults = defaults
        self.environment = environment
    }

    public func look(fresh: Bool) async -> Found {
        // Asking programs for their version takes a moment: not on the main thread.
        if fresh || shell == nil { shell = await Task.detached { ShellPath.ask() }.value }
        let locator = Locator(home: home, development: development, wanted: wanted, chosen: defaults.string(forKey: "node"), path: shell ?? [])
        let now = await Task.detached { locator.look() }.value
        found = now
        return now
    }

    /// The core as a child process, with the PATH of the person's terminal.
    public func start() throws -> CoreProcess {
        guard let place = found?.place else { throw Trouble(problem: "changehop is not on this Mac.", next: "Press Try again.") }
        return try CoreProcess(place, environment: ShellPath.environment(environment, with: shell ?? [], node: place.node))
    }

    public func choose(node: String) async throws {
        guard let version = await Task.detached(operation: { Locator.nodeVersion(node) }).value else {
            throw Trouble(problem: "\(URL(fileURLWithPath: node).lastPathComponent) is not Node.", next: "Choose the file named node. It is usually in a folder named bin.")
        }
        guard Locator.supported(version) else {
            throw Trouble(problem: "That is Node \(version.trimmingCharacters(in: .whitespacesAndNewlines)), and changehop needs 22.13 or later.", next: "Choose a newer one, or download it.")
        }
        defaults.set(node, forKey: "node")
    }

    public func startGitInstaller() throws {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/xcode-select")
        p.arguments = ["--install"]
        p.standardError = FileHandle.nullDevice
        do {
            try p.run()
        } catch {
            throw Trouble(problem: "Apple’s installer could not be opened: \(error.localizedDescription)", next: "Install Xcode from the App Store, or git from git-scm.com.")
        }
    }

    public func installCore() async throws {
        try await install(wanted, for: look(fresh: false))
    }

    public func updateCore(to version: String) async throws {
        let now = await look(fresh: false)
        // Without any copy, the new app asks for it, as on the first day.
        guard let program = now.place?.program.path, program.hasPrefix(Locator.ownFolder(home).path + "/") else { return }
        try await install(version, for: now)
    }

    private func install(_ version: String, for now: Found) async throws {
        guard now.node.isOk, let node = node else { throw Trouble(problem: "Node has to be there first.", next: "Install Node, then try again.") }
        let environment = ShellPath.environment(environment, with: shell ?? [], node: node)
        try await CoreInstaller(folder: Locator.ownFolder(home), version: version, package: package).run(node: node, environment: environment)
    }

    private var node: URL? {
        let locator = Locator(home: home, development: development, wanted: wanted, chosen: defaults.string(forKey: "node"), path: shell ?? [])
        return locator.node
    }
}

/// `npm install changehop` into a folder of the app. Only a copy that starts takes the place of the old one.
struct CoreInstaller: Sendable {
    /// ~/Library/Application Support/changehop, where the app's key is too.
    let folder: URL
    let version: String
    /// What npm installs; a packed file in tests.
    var package: String?

    @concurrent
    func run(node: URL, environment: [String: String]) async throws {
        let files = FileManager.default
        let bin = node.deletingLastPathComponent().path
        let path = (environment["PATH"] ?? "").split(separator: ":").map(String.init)
        guard let npm = ([bin] + path).map({ "\($0)/npm" }).first(where: files.isExecutableFile) else {
            throw Trouble(problem: "This Node came without npm, which downloads changehop.", next: "Install Node from nodejs.org, which brings npm.")
        }
        try files.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        // What an earlier try left behind when the app was closed in the middle.
        for name in (try? files.contentsOfDirectory(atPath: folder.path)) ?? [] where name.hasPrefix("core-new-") || name == "core-old" { try? files.removeItem(at: folder.appending(path: name)) }
        let new = folder.appending(path: "core-new-\(UUID().uuidString)")
        try files.createDirectory(at: new, withIntermediateDirectories: false)
        defer { try? files.removeItem(at: new) }

        // npm is a script that starts `node`: it must be this one.
        var environment = environment
        environment["PATH"] = ([bin] + path).joined(separator: ":")
        let arguments = ["install", package ?? "changehop@\(version)", "--prefix", new.path, "--global=false", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund", "--no-update-notifier", "--fetch-timeout=60000", "--loglevel=error"]
        guard let r = Tool.run(npm, arguments, environment: environment, in: new, limit: 600) else {
            throw Trouble(problem: "npm did not finish in ten minutes.", next: "Check the internet connection, then try again. Nothing was changed.")
        }
        guard r.status == 0 else { throw Self.trouble(r.errors, version: version) }

        // Never say that it is there before it has started once.
        let program = new.appending(path: "node_modules/changehop/bin/changehop.js").path
        let said = Tool.run(node.path, ["--no-warnings", program, "--version"], environment: environment, in: new, limit: 30)
        let answer = said?.out.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard said?.status == 0, answer == version else {
            throw Trouble(problem: said?.status == 0 ? "npm delivered changehop \(answer), not \(version)." : "The changehop that npm delivered does not start.", next: "Try again later. Nothing was changed.")
        }
        let core = folder.appending(path: "core"), old = folder.appending(path: "core-old")
        let had = files.fileExists(atPath: core.path)
        if had { try files.moveItem(at: core, to: old) }
        do {
            try files.moveItem(at: new, to: core)
        } catch {
            if had { try? files.moveItem(at: old, to: core) }
            throw error
        }
        try? files.removeItem(at: old)
    }

    static func trouble(_ errors: String, version: String) -> Trouble {
        let lines = errors.split(separator: "\n").map { $0.replacing(/^npm (error|ERR!) ?/, with: "") }
        let code = lines.first { $0.hasPrefix("code ") }.map { String($0.dropFirst(5)) } ?? ""
        switch code {
        case "ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ENETUNREACH", "ERR_SOCKET_TIMEOUT":
            return Trouble(problem: "npm could not be reached.", next: "Check the internet connection, then try again. Nothing was changed.")
        case "ETARGET", "E404":
            return Trouble(problem: "npm does not have changehop \(version).", next: "It may not be published yet. Try again later. Nothing was changed.")
        default:
            let why = lines.first { !$0.isEmpty && !$0.hasPrefix("code ") }.map { ": \($0.prefix(300))" } ?? "."
            return Trouble(problem: "npm could not install changehop\(why)", next: "Nothing was changed. Try again, or run `npm install -g changehop` in a terminal to see more.")
        }
    }
}
