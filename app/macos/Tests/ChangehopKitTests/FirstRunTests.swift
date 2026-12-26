import Foundation
import Testing
@testable import ChangehopKit

/// A Mac that gets its missing parts while the app watches.
@MainActor private final class PretendMac: Machine {
    var found: Found
    var looks = 0
    var gitAsked = 0
    var install: () throws -> Void = {}
    init(_ found: Found) { self.found = found }
    func look(fresh: Bool) async -> Found { looks += 1; return found }
    func choose(node: String) async throws { throw Trouble(problem: "That is not Node.", next: "Choose another file.") }
    func startGitInstaller() throws { gitAsked += 1 }
    func installCore() async throws { try install() }
    func updateCore(to version: String) async throws {}
}

/// The first run (step 13e): what is missing, and a real download by a stand-in for npm.
@MainActor
@Suite struct FirstRunTests {
    private let place = CorePlace(node: Desk.node, program: Desk.program)

    private func store(_ desk: Desk, _ mac: PretendMac, started: @escaping () -> Void = {}) -> Store {
        Store(signer: MemorySigner(), defaults: desk.defaults, machine: mac) {
            started()
            return try CoreProcess(CorePlace(node: Desk.node, program: Desk.program), environment: desk.environment)
        }
    }

    @Test func nothingIsStartedUntilEverythingIsThere() async throws {
        let desk = try Desk()
        let mac = PretendMac(Found(node: .missing, git: .missing, changehop: .missing, place: nil))
        var starts = 0
        let store = store(desk, mac) { starts += 1 }
        await store.open()
        #expect(store.phase == .missing(mac.found) && starts == 0 && store.isFirstRun)
        await store.startGitInstaller()
        #expect(mac.gitAsked == 1)

        mac.found.node = .ok("24.1.0")
        await store.lookAgain()
        #expect(store.phase == .missing(mac.found) && starts == 0)

        mac.found = Found(node: .ok("24.1.0"), git: .ok("2.50.1"), changehop: .ok("0.3.0"), place: place)
        await store.lookAgain()
        #expect(store.phase == .ready && starts == 1 && store.projects.isEmpty)
        // Once it runs there is nothing to look for.
        let looks = mac.looks
        await store.lookAgain()
        #expect(mac.looks == looks)
        store.close()
    }

    @Test func theStepsStayUntilTouchIdIsOn() async throws {
        let desk = try Desk()
        let mac = PretendMac(Found(node: .ok("24.1.0"), git: .ok("2.50.1"), changehop: .ok("0.3.0"), place: place))
        let store = store(desk, mac)
        await store.open()
        #expect(store.phase == .ready && store.isFirstRun)

        let folder = desk.root.appending(path: "mine").path
        try FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true)
        try desk.git(["init", "-q", "-b", "main", folder])
        await store.startAdding(folder)
        await store.add()
        #expect(store.adding?.done != nil, "\(String(describing: store.adding?.trouble))")
        #expect(store.isFirstRun && store.needsPairing)
        await store.unlock()
        #expect(!store.isFirstRun && !store.isLocked)
        store.close()

        // Only the first time: later the app opens as usual.
        let next = self.store(desk, mac)
        await next.open()
        #expect(!next.isFirstRun && next.isLocked)
        next.close()
    }

    @Test func aFailedDownloadIsSaidAndCanBeTriedAgain() async throws {
        let desk = try Desk()
        let mac = PretendMac(Found(node: .ok("24.1.0"), git: .ok("2.50.1"), changehop: .missing, place: nil))
        let store = store(desk, mac)
        await store.open()
        mac.install = { throw Trouble(problem: "npm could not be reached.", next: "Check the internet connection.") }
        await store.installCore()
        #expect(store.trouble?.problem == "npm could not be reached." && !store.isInstalling)
        #expect(store.phase == .missing(mac.found))
        let ready = Found(node: .ok("24.1.0"), git: .ok("2.50.1"), changehop: .ok("0.3.0"), place: place)
        mac.install = { mac.found = ready }
        await store.installCore()
        #expect(store.phase == .ready && store.trouble == nil && !store.isInstalling)
        store.close()
    }

    @Test func aWrongFileIsNotTakenForNode() async throws {
        let desk = try Desk()
        let mac = PretendMac(Found(node: .missing, git: .ok("2.50.1"), changehop: .missing, place: nil))
        let store = store(desk, mac)
        await store.open()
        await store.choose(node: "/bin/ls")
        #expect(store.trouble?.problem == "That is not Node.")
        #expect(await !(Locator.nodeVersion("/bin/ls").map(Locator.supported) ?? false))
    }

    // MARK: The download

    /// A folder with a `node` and an `npm` that does what `script` says; `$to` is the folder it installs into.
    private func tools(_ desk: Desk, _ script: String) throws -> URL {
        let bin = desk.root.appending(path: "bin")
        try FileManager.default.createDirectory(at: bin, withIntermediateDirectories: true)
        let node = bin.appending(path: "node")
        if !FileManager.default.fileExists(atPath: node.path) { try FileManager.default.createSymbolicLink(at: node, withDestinationURL: Desk.node) }
        let npm = bin.appending(path: "npm")
        try """
        #!/bin/sh
        echo "$@" > "\(desk.root.path)/said"
        while [ $# -gt 0 ]; do [ "$1" = --prefix ] && to=$2; shift; done
        make() { mkdir -p "$to/node_modules/changehop/bin" && echo '{"type":"module"}' > "$to/node_modules/changehop/package.json" && echo "console.log('$1')" > "$to/node_modules/changehop/bin/changehop.js"; }
        \(script)
        """.write(to: npm, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: npm.path)
        return node
    }

    private func install(_ desk: Desk, _ script: String) async throws {
        try await CoreInstaller(folder: desk.root.appending(path: "Application Support/changehop"), version: "0.3.0").run(node: tools(desk, script), environment: desk.environment)
    }

    private func copy(_ desk: Desk) -> String? { try? String(contentsOf: desk.root.appending(path: "Application Support/changehop/core/node_modules/changehop/bin/changehop.js"), encoding: .utf8) }
    private func inside(_ desk: Desk) throws -> [String] { try FileManager.default.contentsOfDirectory(atPath: desk.root.appending(path: "Application Support/changehop").path).sorted() }

    @Test func npmInstallsExactlyOneVersionWithoutScripts() async throws {
        let desk = try Desk()
        try await install(desk, "make 0.3.0")
        #expect(copy(desk)?.contains("0.3.0") == true)
        #expect(try inside(desk) == ["core"])
        let said = try String(contentsOf: desk.root.appending(path: "said"), encoding: .utf8)
        #expect(said.contains("changehop@0.3.0") && said.contains("--ignore-scripts") && said.contains("--no-audit") && said.contains("--global=false"))
    }

    @Test func aDownloadThatIsNotWhatWasAskedForChangesNothing() async throws {
        let desk = try Desk()
        try await install(desk, "make 0.3.0")
        await #expect { try await install(desk, "make 0.2.3") } throws: { ($0 as? Trouble)?.problem.contains("0.2.3") == true }
        await #expect { try await install(desk, "exit 0") } throws: { $0 is Trouble }
        #expect(copy(desk)?.contains("0.3.0") == true)
        #expect(try inside(desk) == ["core"])
    }

    @Test(arguments: [
        ("npm error code ENOTFOUND\nnpm error network request failed", "npm could not be reached."),
        ("npm error code ETARGET\nnpm error notarget No matching version found for changehop@0.3.0.", "npm does not have changehop 0.3.0."),
        ("npm error code EACCES\nnpm error Your cache folder contains root-owned files", "npm could not install changehop: Your cache folder contains root-owned files"),
    ])
    func saysWhyNpmFailed(_ text: String, _ problem: String) async throws {
        let desk = try Desk()
        await #expect { try await install(desk, "make 0.3.0; printf '%s' \"\(text)\" >&2; exit 1") } throws: { ($0 as? Trouble)?.problem == problem }
        #expect(copy(desk) == nil)
        #expect(try inside(desk).isEmpty)
    }

    @Test func aNodeWithoutNpmIsSaid() async throws {
        let desk = try Desk()
        let node = try tools(desk, "exit 0")
        try FileManager.default.removeItem(at: node.deletingLastPathComponent().appending(path: "npm"))
        await #expect { try await CoreInstaller(folder: desk.root, version: "0.3.0").run(node: node, environment: ["PATH": "/usr/bin:/bin"]) } throws: { ($0 as? Trouble)?.problem.contains("without npm") == true }
    }
}
