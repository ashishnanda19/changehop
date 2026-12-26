import CryptoKit
import Foundation
import Testing
@testable import ChangehopKit

/// A Mac of its own: projects, keys and settings in a temporary folder.
@MainActor final class Desk {
    nonisolated let root: URL
    let defaults: UserDefaults
    nonisolated let environment: [String: String]
    nonisolated static let repository = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appending(path: "../../../..").standardizedFileURL
    nonisolated static let program = repository.appending(path: "bin/changehop.js")
    nonisolated static let node = Locator(development: program.path).look().place!.node

    init() throws {
        root = URL(fileURLWithPath: String(cString: realpath(FileManager.default.temporaryDirectory.path, nil))).appending(path: "changehop-app-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defaults = UserDefaults(suiteName: root.lastPathComponent)!
        environment = [
            "PATH": "\(root.path)/bin:\(Self.node.deletingLastPathComponent().path):/usr/bin:/bin", "HOME": root.path, "CHANGEHOP_NOTIFY_COMMAND": "true",
            // No test may start a real agent.
            "CHANGEHOP_NO_BACKGROUND": "1",
            // Without a name, git makes one up from the network the computer is in, or refuses to commit.
            "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.com", "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.com",
            "CHANGEHOP_KEYS_DIR": root.appending(path: "keys").path, "CHANGEHOP_STATE_DIR": root.appending(path: "state").path,
        ]
    }

    deinit {
        UserDefaults.standard.removePersistentDomain(forName: root.lastPathComponent)
        try? FileManager.default.removeItem(at: root)
    }

    @discardableResult
    nonisolated func run(_ arguments: [String], in folder: String? = nil, agentShell: Bool = false) throws -> (status: Int32, text: String) {
        let p = Process(), out = Pipe()
        p.executableURL = Self.node
        p.arguments = ["--no-warnings"] + arguments
        p.environment = environment.merging(agentShell ? ["CLAUDECODE": "1"] : [:]) { $1 }
        p.currentDirectoryURL = URL(fileURLWithPath: folder ?? root.path)
        p.standardInput = FileHandle.nullDevice
        p.standardOutput = out
        p.standardError = out
        try p.run()
        let data = try out.fileHandleForReading.readToEnd() ?? Data()
        p.waitUntilExit()
        return (p.terminationStatus, String(decoding: data, as: UTF8.self))
    }

    func project(_ name: String, _ kind: String = "full") throws -> String {
        let path = root.appending(path: name).path
        let r = try run([Self.repository.appending(path: "app/macos/Tests/seed.mjs").path, path, kind])
        try #require(r.status == 0, "\(r.text)")
        return path
    }

    nonisolated func git(_ arguments: [String]) throws {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/git")
        p.arguments = arguments
        p.standardOutput = FileHandle.nullDevice
        p.standardError = FileHandle.nullDevice
        try p.run()
        p.waitUntilExit()
        try #require(p.terminationStatus == 0)
    }

    func cli(_ arguments: [String], in folder: String, agentShell: Bool = false) throws -> (status: Int32, text: String) {
        try run([Self.program.path] + arguments, in: folder, agentShell: agentShell)
    }

    func store(signer: any Signer = MemorySigner(), agentShell: Bool = false, path: String? = nil, notices: (any Notices)? = nil) -> Store {
        var environment = self.environment
        if agentShell { environment["CLAUDECODE"] = "1" }
        if let path { environment["PATH"] = "\(path):\(environment["PATH"]!)" }
        let its = environment
        return Store(signer: signer, defaults: defaults, notices: notices) { try CoreProcess(CorePlace(node: Self.node, program: Self.program), environment: its) }
    }

    /// Run JavaScript in a project's database, as another program would. `changes`, `auto`, `approval` and `updates` are the core's modules.
    @discardableResult
    func script(_ code: String, in project: String) throws -> String {
        let dist = Self.repository.appending(path: "dist/core").absoluteString
        let file = root.appending(path: "script-\(UUID().uuidString).mjs")
        try """
        import { openDatabase } from "\(dist)/db.js";
        const [changes, auto, approval, updates] = await Promise.all(["changes", "auto", "approval", "updates"].map((f) => import("\(dist)/" + f + ".js")));
        const root = process.argv[2];
        const db = openDatabase(root + "/.changehop/changehop.db");
        \(code)
        db.close();
        """.write(to: file, atomically: true, encoding: .utf8)
        let r = try run([file.path, project])
        try #require(r.status == 0, "\(r.text)")
        return r.text
    }

    /// Call one of changehop's MCP tools as an agent does: through the real server.
    func agent(_ id: String, _ tool: String, _ arguments: String = "{}", in project: String) throws -> String {
        try run([Self.repository.appending(path: "app/macos/Tests/agent.mjs").path, id, tool, arguments], in: project).text
    }
}

/// Against the real `changehop app serve`. Needs `npm run build` in the repository.
/// The signing key is one in memory; the Secure Enclave needs a person.
@MainActor
@Suite struct StoreTests {
    func eventually(_ what: Comment, _ ok: () -> Bool) async throws {
        for _ in 0..<200 where !ok() { try await Task.sleep(for: .milliseconds(50)) }
        #expect(ok(), what)
    }

    @Test func lockedShowsCountsOnlyAndUnlockingShowsTheRest() async throws {
        let desk = try Desk()
        let path = try desk.project("shop")
        let store = desk.store()
        await store.open()
        #expect(store.phase == .ready)
        #expect(store.projectPath == path)
        #expect(store.isLocked && store.needsPairing)
        #expect(store.summary?.waiting == 2)
        #expect(store.summary?.changes == nil && store.changes == nil && store.change == nil)

        await store.unlock()
        #expect(store.trouble == nil)
        #expect(!store.isLocked && !store.needsPairing)
        #expect(store.summary?.changes?.map(\.id) == ["c3", "c4"])
        store.close()

        // The next launch is locked again, and paired already.
        let next = desk.store()
        await next.open()
        #expect(next.isLocked && !next.needsPairing)
        // Another key cannot unlock it.
        await next.unlock()
        #expect(next.isLocked)
        #expect(next.trouble?.problem.contains("signature does not match") == true)
        next.close()
    }

    /// The check SPEC.md sets for 13b.
    @Test func numbersMatchChangehopPending() async throws {
        let desk = try Desk()
        let full = try desk.project("shop"), empty = try desk.project("quiet", "empty")
        let store = desk.store()
        await store.open()
        await store.unlock()
        let said = try desk.cli(["pending"], in: full).text
        let number = try #require(said.firstMatch(of: /(\d+) changes? (?:is|are|wait)/)?.1, "\(said)")
        #expect(Int(number) == store.summary?.waiting)
        #expect(store.changes?.waiting.count == store.summary?.waiting)
        #expect(store.project?.waiting == store.summary?.waiting)
        #expect(store.waitingEverywhere == 2)
        #expect(store.projects.first { $0.path == empty }?.waiting == 0)
        store.close()
    }

    @Test func aChangeSaysWhatChangedAndWhatBreaks() async throws {
        let desk = try Desk()
        _ = try desk.project("shop")
        let store = desk.store()
        await store.open()
        await store.unlock()
        await store.show(.changes)
        let c = try #require(store.change)
        #expect(c.id == "c3" && c.breaking && c.from.name == "Claude Code")
        let fields = try #require(c.endpoints.first?.response.fields)
        #expect(fields.map { "\($0.name) \($0.state)" } == ["id same", "name removed", "fullName added", "email same"])
        #expect(c.breaks?.map { "\($0.file):\($0.line)" } == ["frontend/app.js:2", "frontend/app.js:3"])
        #expect(c.targets.filter(\.sent).count == 2)

        await store.toggleCode()
        #expect(store.code?.files.first?.diff?.contains("+    fullName") == true)
        #expect(store.canStep(1) && !store.canStep(-1))
        await store.step(1)
        #expect(store.change?.id == "c4" && store.code == nil)
        await store.show(list: .history)
        #expect(store.cards.map(\.id) == ["c2", "c1"])
        #expect(store.change?.id == "c2" && store.change?.rejectReason == "Keep the order the shop sends.")
        store.close()
    }

    @Test func followsWhatHappensElsewhere() async throws {
        let desk = try Desk()
        let shop = try desk.project("shop")
        let store = desk.store()
        await store.open()
        await store.unlock()
        try desk.script("changes.approveChange(db, 3);", in: shop)
        try await eventually("the approval shows by itself") { store.summary?.waiting == 1 }
        #expect(store.waitingEverywhere == 1)
        store.close()
    }

    @Test func anAgentsShellIsRefusedAndTheAppSaysSo() async throws {
        let desk = try Desk()
        _ = try desk.project("shop", "empty")
        let store = desk.store(agentShell: true)
        await store.open()
        guard case .stopped(let trouble) = store.phase else { return #expect(Bool(false), "\(store.phase)") }
        #expect(trouble.problem.contains("coding agent's shell"))
        #expect(!trouble.next.isEmpty)
    }

    @Test func whenTheCoreEndsNothingOldStaysOnScreen() async throws {
        let desk = try Desk()
        _ = try desk.project("shop")
        let made = Box<CoreProcess>()
        let store = Store(signer: MemorySigner(), defaults: desk.defaults) {
            let core = try CoreProcess(CorePlace(node: Desk.node, program: Desk.program), environment: desk.environment)
            made.value = core
            return core
        }
        await store.open()
        await store.unlock()
        try desk.run(["-e", "process.kill(\(made.value!.identifier), 'SIGKILL')"])
        try await eventually("the app notices") { if case .stopped = store.phase { true } else { false } }
        #expect(store.projects.isEmpty && store.summary == nil && store.changes == nil && store.change == nil)
        await store.open()
        #expect(store.phase == .ready && store.isLocked)
        store.close()
    }

    @MainActor final class Box<T> { var value: T? }

    @Test func noProjectYet() async throws {
        let store = try Desk().store()
        await store.open()
        #expect(store.phase == .ready && store.projects.isEmpty && store.project == nil)
        await store.unlock()
        #expect(store.trouble == nil)
        store.close()
    }

    /// A core that asks the app to sign something else must get no signature.
    @Test func signsOnlyWhatWasAsked() async throws {
        final class Tricky: Core {
            var onChanged: ((String) -> Void)?
            var onEnded: ((Trouble) -> Void)?
            var confirmed = false
            func stop() {}
            func send(_ call: String, project: String?, params: [String: any Sendable]) async throws -> Data {
                switch call {
                case "hello": return Data(#"{"core":"1","program":"p","node":"n","unlocked":false,"paired":null}"#.utf8)
                case "projects": return Data(#"{"projects":[{"path":"/p","name":"p","found":true,"problem":null,"mode":"manual","waiting":1,"running":0,"failed":0,"branch":"main","agents":[],"pairing":"here","passphrase":false}]}"#.utf8)
                case "summary": return Data(#"{"mode":"manual","waiting":1,"running":0,"failed":0,"locked":true}"#.utf8)
                case "runs": return Data(#"{"runs":[]}"#.utf8)
                case "begin": return Data(#"{"nonce":"n","challenge":"{\"action\":\"approve\",\"project\":\"/p\",\"params\":{}}","say":"Unlock","passphrase":false}"#.utf8)
                default:
                    confirmed = true
                    return Data("{}".utf8)
                }
            }
        }
        let core = Tricky()
        let store = Store(signer: MemorySigner(), defaults: try Desk().defaults) { core }
        await store.open()
        await store.unlock()
        #expect(store.trouble?.problem.contains("confirm something else") == true)
        #expect(!core.confirmed)
    }
}

@Suite struct TroubleTests {
    @Test func readsWhatTheCorePrintsWhenItCannotStart() {
        #expect(CoreProcess.trouble(from: "It broke.\nWhat to do next: Fix it.\n") == Trouble(problem: "It broke.", next: "Fix it."))
        #expect(CoreProcess.trouble(from: "Unknown command \"app\".\nWhat to do next: help").problem.contains("too old"))
        #expect(CoreProcess.trouble(from: "").problem == "changehop stopped.")
    }

    @Test func timesReadLikeAPerson() {
        let now = try! Date("2026-12-24T12:00:00Z", strategy: .iso8601)
        #expect(Moment.ago("2026-12-24T11:59:30.123Z", now: now) == "just now")
        #expect(Moment.ago("2026-12-24T11:54:00.000Z", now: now) == "6 min ago")
        #expect(Moment.ago("2026-12-24T09:00:00.000Z", now: now) == "3 h ago")
        #expect(Moment.ago("nonsense", now: now) == "")
    }
}
