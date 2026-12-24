import Foundation
import Testing
@testable import ChangehopKit

/// The whole way on a Mac without changehop, with a real `npm install` of a packed changehop into an empty home
/// folder with a space in its name. It downloads from npm, so it runs only when asked:
///     npm pack && CHANGEHOP_TEST_PACKAGE="$PWD/changehop-0.3.0.tgz" app/macos/test.sh --filter CleanMacTests
/// Not covered: Node and git are this computer's own, and the key is one in memory instead of a fingerprint.
@MainActor
@Suite(.enabled(if: ProcessInfo.processInfo.environment["CHANGEHOP_TEST_PACKAGE"] != nil)) struct CleanMacTests {
    @Test func fromNothingToAHandoff() async throws {
        let desk = try Desk()
        let home = desk.root.appending(path: "My Home")
        try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
        let version = try #require(Locator.coreVersion(Desk.repository.path))
        let environment = desk.environment.merging(["HOME": home.path, "npm_config_cache": home.appending(path: ".npm").path]) { $1 }
        let mac = ThisMac(home: home, development: nil, wanted: version, defaults: desk.defaults, environment: environment)
        mac.package = ProcessInfo.processInfo.environment["CHANGEHOP_TEST_PACKAGE"]
        let store = Store(signer: MemorySigner(), defaults: desk.defaults, machine: mac) { try mac.start() }

        // Nothing is there, and nothing is started.
        await store.open()
        guard case .missing(let found) = store.phase else { return #expect(Bool(false), "This Mac has changehop itself: \(store.phase)") }
        #expect(found.node.isOk && found.git.isOk && found.changehop == .missing)
        await store.installCore()
        #expect(store.phase == .ready && store.trouble == nil, "\(String(describing: store.trouble))")
        let core = home.appending(path: "Library/Application Support/changehop/core/node_modules/changehop").path
        #expect(mac.found?.place?.program.path == "\(core)/bin/changehop.js" && mac.found?.changehop == .ok(version))

        // The first project, then Touch ID.
        let shop = desk.root.appending(path: "my shop").path
        try FileManager.default.createDirectory(atPath: "\(shop)/backend", withIntermediateDirectories: true)
        try "app.get('/api/orders', (req, res) => res.json([{ id: 1, name: 'x' }]));\n".write(toFile: "\(shop)/backend/orders.js", atomically: true, encoding: .utf8)
        try desk.git(["init", "-q", "-b", "main", shop])
        await store.startAdding(shop)
        if store.adding?.agents.contains("claude-code") == false { await store.toggle(adding: "claude-code") }
        if store.adding?.agents.contains("antigravity") == false { await store.toggle(adding: "antigravity") }
        await store.add()
        #expect(store.adding?.done != nil, "\(String(describing: store.adding?.trouble))")
        store.adding = nil
        #expect(store.isFirstRun)
        await store.unlock()
        #expect(!store.isFirstRun && store.trouble == nil, "\(String(describing: store.trouble))")

        // Two agents, each started as its own config in the project says: with the app's copy.
        func agent(_ config: String, _ tool: String, _ arguments: String = "{}") throws -> String {
            #expect(try String(contentsOfFile: "\(shop)/\(config)", encoding: .utf8).contains("\(core)/bin/changehop.js"))
            let p = Process(), out = Pipe()
            p.executableURL = Desk.node
            p.arguments = ["--no-warnings", Desk.repository.appending(path: "app/macos/Tests/agent.mjs").path, "", tool, arguments]
            p.environment = environment.merging(["CHANGEHOP_TEST_CONFIG": "\(shop)/\(config)"]) { $1 }
            p.currentDirectoryURL = URL(fileURLWithPath: shop)
            p.standardInput = FileHandle.nullDevice
            p.standardOutput = out
            p.standardError = out
            try p.run()
            let data = try out.fileHandleForReading.readToEnd() ?? Data()
            p.waitUntilExit()
            return String(decoding: data, as: UTF8.self)
        }
        let claude = ".mcp.json", antigravity = ".agents/mcp_config.json"
        let published = try agent(claude, "publish_change", #"{"summary":"name is now title","reason":"Clearer.","files":["backend/orders.js"],"endpoints":[{"method":"GET","path":"/api/orders","request_shape":"none","response_shape":"Array<{ id: number; title: string }>","breaking":true}]}"#)
        #expect(published.contains("c1"), "\(published)")
        #expect(try !agent(antigravity, "get_updates").contains("title"))

        // A change of a real server, approved in the app.
        await store.refresh()
        await store.show(.changes)
        #expect(store.change?.id == "c1", "\(String(describing: store.trouble))")
        await store.askApprove()
        await store.confirm()
        #expect(store.ask == nil && store.outcome != nil, "\(String(describing: store.ask?.trouble))")
        #expect(try agent(antigravity, "get_updates").contains("title"))

        // And handed off.
        store.handoff.to = "antigravity"
        store.handoff.task = "Show the title in the list"
        await store.show(.handoff)
        await store.askHandoff()
        await store.confirm()
        #expect(store.ask == nil, "\(String(describing: store.ask?.trouble))")
        #expect(try agent(antigravity, "get_context").contains("Show the title in the list"))

        // The hooks run in a shell: the space in the paths must not break them.
        let settings = try JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: "\(shop)/.claude/settings.local.json"))) as? [String: Any]
        let hooks = (settings?["hooks"] as? [String: [[String: Any]]] ?? [:]).values.joined().flatMap { $0["hooks"] as? [[String: Any]] ?? [] }.compactMap { $0["command"] as? String }
        #expect(!hooks.isEmpty)
        for hook in hooks {
            let r = Tool.run("/bin/sh", ["-c", hook], environment: environment, in: URL(fileURLWithPath: shop), limit: 20)
            #expect(r?.status == 0 && r?.errors.isEmpty == true, "\(hook): \(r?.errors ?? "no answer")")
        }

        // The next start finds the copy by itself.
        store.close()
        let next = Store(signer: MemorySigner(), defaults: desk.defaults, machine: mac) { try mac.start() }
        await next.open()
        #expect(next.phase == .ready && !next.isFirstRun && next.summary?.waiting == 0)
        next.close()
    }
}
