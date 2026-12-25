import Foundation
import Testing
@testable import ChangehopKit

/// Asked and done, Memory, Projects, Setup, Settings and notifications (step 13d), against the real core.
@MainActor
@Suite struct ScreenTests {
    private func ready(_ desk: Desk, notices: (any Notices)? = nil) async -> Store {
        let store = desk.store(notices: notices)
        await store.open()
        await store.unlock()
        return store
    }

    // MARK: Asked and done

    @Test func askedShowsWhatWasSaidAndWhatNobodyAskedFor() async throws {
        let desk = try Desk()
        let shop = try desk.project("shop")
        try desk.script("""
        const work = await import("\(Desk.repository.appending(path: "dist/core/work.js").absoluteString)");
        const { writeFileSync } = await import("node:fs");
        work.recordRequest(db, { agentId: "claude-code", worktree: root, text: "Let people cancel an order", source: "typed" });
        writeFileSync(root + "/backend/cancel.js", "cancel();\\n");
        writeFileSync(root + "/backend/theme.js", "dark();\\n");
        work.reportWork({ db, agentId: "claude-code", worktree: root }, { items: [
          { did: "Added cancelling", files: ["backend/cancel.js"], request: "q2" },
          { did: "Changed the colours", files: ["backend/theme.js"], request: null } ] });
        """, in: shop)
        let store = await ready(desk)
        await store.show(.asked)
        let asked = try #require(store.requests?.asked, "\(String(describing: store.trouble))")
        #expect(asked.map(\.text) == ["Let people cancel an order", "Add a Pay button to each order"])
        #expect(store.request?.id == "q2")
        #expect(store.request?.results.map(\.kind) == [.said, .extra])
        #expect(store.request?.results.last?.undo?.contains("Changed the colours") == true)
        #expect(store.request?.results.first?.undo == nil)
        await store.step(1)
        #expect(store.request?.text == "Add a Pay button to each order" && store.request?.results.isEmpty == true)

        // A request typed in the app is the newest one, and on screen.
        #expect(await store.add(request: "Show the order's date", agent: "antigravity"))
        #expect(store.request?.text == "Show the order's date" && store.request?.agent.id == "antigravity")
        store.close()
    }

    @Test func theReceiptComesWithItsRequestAndANotificationOpensIt() async throws {
        let desk = try Desk()
        let shop = try desk.project("shop")
        let notices = Shown()
        let store = await ready(desk, notices: notices)
        try await eventually("macOS may ask") { notices.asked == 1 }
        try desk.script("""
        const at = (f) => import("\(Desk.repository.appending(path: "dist/core").absoluteString)/" + f);
        const [work, memory, commands, receipt] = await Promise.all(["work.js", "memory.js", "projectcmds.js", "receipt.js"].map(at));
        const { writeFileSync } = await import("node:fs");
        commands.setCommand(db, { kind: "test", folder: "", command: "echo 'not ok 1 - can be cancelled'; exit 1", timeoutSec: 60, afterAgent: true });
        work.recordRequest(db, { agentId: "claude-code", worktree: root, text: "Let people cancel an order", source: "hook", conversation: "one" });
        writeFileSync(root + "/backend/cancel.js", "cancel();\\n");
        writeFileSync(root + "/backend/theme.js", "dark();\\n");
        memory.recordTurn(db, "claude-code", root, { session: "one", ended: "finished", lastMessage: "All tests pass." });
        receipt.openReceipt(db, { agentId: "claude-code", worktree: root, session: "one", background: false, env: {} });
        receipt.runReceipts(db, root, process.env);
        work.recordRequest(db, { agentId: "claude-code", worktree: root, text: "Something else", source: "hook", conversation: "one" });
        """, in: shop)
        try await eventually("the app is told") { !notices.all.isEmpty }
        await store.show(.asked)
        #expect(store.request?.text == "Something else" && store.receipt == nil)
        await store.open(try #require(notices.all.first).place)
        #expect(store.page == .asked && store.request?.text == "Let people cancel an order")
        let receipt = try #require(store.receipt)
        #expect(receipt.running == false && receipt.look.count == 2)
        #expect(receipt.look.first?.lines == ["not ok 1 - can be cancelled"])
        #expect(receipt.look.last?.text.contains("backend/theme.js") == true)
        #expect(receipt.notProven.last?.contains("what you wanted") == true)
        await store.show(.settings)
        #expect(store.settings?.receipts == true && store.settings?.notifications.receipts == true)
        await store.set(receipts: false)
        #expect(store.settings?.receipts == false)
        store.close()
    }

    @Test func savingRequestsCanBeTurnedOnFromTheEmptyScreen() async throws {
        let desk = try Desk()
        _ = try desk.project("quiet", "empty")
        let store = await ready(desk)
        await store.show(.asked)
        #expect(store.requests?.capture == false && store.requests?.asked.isEmpty == true && store.request == nil)
        await store.set(capture: true)
        #expect(store.requests?.capture == true)
        store.close()
    }

    // MARK: Story

    @Test func memoryIsSearchedAddedCorrectedAndDeleted() async throws {
        let desk = try Desk()
        let shop = try desk.project("shop")
        _ = try desk.agent("claude-code", "save_progress", #"{"next":["Write the refund page"]}"#, in: shop)
        let store = await ready(desk)
        await store.show(.memory)
        #expect(store.memories.map(\.text).contains("Write the refund page"), "\(String(describing: store.trouble))")

        #expect(await store.add(decision: "Money is integer cents", why: "No rounding", files: ["backend/orders.js"]))
        #expect(store.memoryItem?.text == "Money is integer cents" && store.memoryItem?.byYou == true)
        #expect(try desk.agent("cursor", "get_context", #"{"section":"decisions"}"#, in: shop).contains("Money is integer cents"))

        await store.search("refund")
        #expect(store.memories.map(\.text) == ["Write the refund page"])
        await store.search("zebra")
        #expect(store.memories.isEmpty)
        await store.search("cents")

        // Correcting needs a signature; nothing changes before it.
        let item = try #require(store.memoryItem)
        await store.askCorrect(item, text: "Money is whole cents", why: "")
        #expect(store.ask?.kind == .correct)
        #expect(try desk.agent("cursor", "get_context", #"{"section":"decisions"}"#, in: shop).contains("integer cents"))
        await store.confirm()
        #expect(store.ask == nil, "\(String(describing: store.ask?.trouble))")
        #expect(store.memoryItem?.text == "Money is whole cents" && store.memoryItem?.why == nil)

        await store.askDelete(try #require(store.memoryItem))
        await store.confirm()
        #expect(store.ask == nil && store.memories.isEmpty)
        #expect(try !desk.agent("cursor", "get_context", #"{"section":"decisions"}"#, in: shop).contains("whole cents"))
        store.close()
    }

    /// Everything in one list, part by part; a line about the past is corrected and deleted like a note.
    @Test func theStoryHasEveryPartAndEveryKindOfLineIsCorrected() async throws {
        let desk = try Desk()
        let shop = try desk.project("shop")
        _ = try desk.agent("claude-code", "save_progress", #"{"goal":"Refunds","next":["Write the refund page"],"failed":[{"tried":"Refunds by hand","why":"too slow"}]}"#, in: shop)
        try desk.script("""
        const { addToStory } = await import("\(Desk.repository.appending(path: "dist/core/projectstory.js").absoluteString)");
        const { addDecision } = await import("\(Desk.repository.appending(path: "dist/core/decisions.js").absoluteString)");
        const { writeFileSync } = await import("node:fs");
        addToStory(db, "about", "A shop for bakers", undefined, root);
        addToStory(db, "built", "A price list", undefined, root);
        addDecision(db, { decision: "Card data stays out", files: ["backend/orders.js"] }, root);
        writeFileSync(root + "/backend/orders.js", "changed();\\n");
        db.prepare("INSERT INTO sessions (agent_id, session, worktree, started_at, last_at, turns, ended, files) VALUES ('antigravity', 'quiet', ?, '2026-11-01T10:00:00.000Z', '2026-11-01T11:00:00.000Z', 1, 'finished', ?)").run(root, JSON.stringify({ total: 1, files: [{ path: "backend/cart.js", added: 3, removed: 0, own: true }] }));
        """, in: shop)
        let store = await ready(desk)
        await store.show(.memory)
        let lines = store.memories
        #expect(lines.map(\.part) == lines.map(\.part).sorted { StoryPart.allCases.firstIndex(of: $0)! < StoryPart.allCases.firstIndex(of: $1)! }, "\(String(describing: store.trouble))")
        #expect(Set(lines.map(\.part)) == [.about, .built, .decision, .failed, .left])
        #expect(store.memoryItem?.text == "A shop for bakers" && store.memoryItem?.byYou == true)

        // An approved change is in it, and stays as it was approved.
        let change = try #require(lines.first { $0.change == "c1" && $0.kind == "Change" })
        #expect(!change.canCorrect)
        await store.askCorrect(change, text: "Something else", why: "")
        #expect(store.ask == nil)

        // What changehop saw of a session without notes: it can be called right, not corrected.
        let seen = try #require(lines.first { $0.text.contains("backend/cart.js") })
        #expect(seen.kind == "Seen, not noted" && seen.agent?.name == "Antigravity" && !seen.canCorrect && seen.unsure?.contains("no notes") == true)
        await store.keep(seen)
        #expect(store.memories.first { $0.id == seen.id }?.unsure == nil, "\(String(describing: store.trouble))")

        // Its code is different now, until the person says that it still holds.
        let decision = try #require(lines.first { $0.text == "Card data stays out" })
        #expect(decision.mark?.contains("backend/orders.js is different now") == true)
        #expect(decision.sentence("backend/orders.js is different now") == "backend/orders.js is different now." && decision.sentence("may be outdated") == "May be outdated.")
        await store.keep(decision)
        #expect(store.memories.first { $0.id == decision.id }?.mark == nil, "\(String(describing: store.trouble))")

        let price = try #require(lines.first { $0.text == "A price list" })
        await store.askCorrect(price, text: "A price list as PDF", why: "")
        await store.confirm()
        #expect(store.ask == nil, "\(String(describing: store.ask?.trouble))")
        let now = try #require(store.memories.first { $0.id == price.id })
        #expect(now.text == "A price list as PDF")
        await store.askDelete(now)
        await store.confirm()
        #expect(store.ask == nil && !store.memories.contains { $0.id == price.id }, "\(String(describing: store.ask?.trouble))")
        store.close()
    }

    @Test func aSecretIsNotSavedAndTheTextIsKept() async throws {
        let desk = try Desk()
        _ = try desk.project("shop")
        let store = await ready(desk)
        await store.show(.memory)
        #expect(await store.add(decision: "Use password=hunter2hunter2", why: "", files: []) == false)
        #expect(store.trouble?.problem.contains("looks like it contains") == true)
        #expect(store.trouble?.problem.contains("hunter2") == false)
        store.close()
    }

    // MARK: Projects

    @Test func aProjectIsAddedAfterItsFilesWereShown() async throws {
        let desk = try Desk()
        let store = desk.store()
        await store.open()
        #expect(store.project == nil && store.phase == .ready)
        let fresh = desk.root.appending(path: "fresh").path
        try desk.git(["init", "-q", "-b", "main", fresh])

        await store.startAdding(fresh)
        let plan = try #require(store.adding?.plan, "\(String(describing: store.adding?.trouble))")
        #expect(!plan.already && plan.files.contains { $0.path.hasSuffix(".mcp.json") })
        #expect(!FileManager.default.fileExists(atPath: fresh + "/.mcp.json"))
        await store.toggle(adding: "codex")
        #expect(store.adding?.agents.contains("codex") == true)
        #expect(store.adding?.plan?.files.contains { $0.path.contains(".codex") } == true)

        await store.add()
        #expect(store.adding?.done?.next.contains { !$0.steps.isEmpty } == true, "\(String(describing: store.adding?.trouble))")
        #expect(FileManager.default.fileExists(atPath: fresh + "/.mcp.json"))
        store.adding = nil
        #expect(store.projectPath.map { URL(fileURLWithPath: $0).lastPathComponent } == "fresh")
        #expect(store.project?.agents?.map(\.id).contains("codex") == true)
        store.close()
    }

    @Test func aFolderWithoutGitIsRefusedInTheSheet() async throws {
        let desk = try Desk()
        let store = desk.store()
        await store.open()
        let plain = desk.root.appending(path: "plain")
        try FileManager.default.createDirectory(at: plain, withIntermediateDirectories: true)
        await store.startAdding(plain.path)
        #expect(store.adding?.plan == nil && store.adding?.trouble?.problem.contains("git") == true)
        await store.add()
        #expect(store.adding?.done == nil && store.projects.isEmpty)
        store.close()
    }

    @Test func aProjectIsRemovedOnlyAfterASignatureAndItsDataIsKept() async throws {
        let desk = try Desk()
        let shop = try desk.project("shop"), quiet = try desk.project("quiet", "empty")
        let store = await ready(desk)
        await store.startRemoving(shop)
        let removing = try #require(store.removing)
        #expect(removing.plan?.files.contains { $0.path.hasSuffix(".mcp.json") } == true, "\(String(describing: store.trouble))")
        #expect(FileManager.default.fileExists(atPath: shop + "/.mcp.json"))
        await store.askRemove()
        #expect(store.ask?.say.contains("Its data is kept") == true)
        await store.confirm()
        #expect(store.ask == nil && store.removing == nil, "\(String(describing: store.ask?.trouble))")
        #expect(!FileManager.default.fileExists(atPath: shop + "/.mcp.json"))
        #expect(FileManager.default.fileExists(atPath: shop + "/.changehop/changehop.db"))
        #expect(store.projects.map(\.path) == [quiet] && store.projectPath == quiet)
        store.close()
    }

    @Test func aMovedProjectIsLocatedAndADeletedOneTakenOffTheList() async throws {
        let desk = try Desk()
        let shop = try desk.project("shop"), quiet = try desk.project("quiet", "empty")
        let store = await ready(desk)
        let moved = desk.root.appending(path: "moved").path
        try FileManager.default.moveItem(atPath: shop, toPath: moved)
        try FileManager.default.removeItem(atPath: quiet)
        await store.refresh()
        #expect(store.projects.allSatisfy { !$0.found })
        await store.locate(shop, at: moved)
        #expect(store.projects.first { $0.path == moved }?.found == true, "\(String(describing: store.trouble))")
        #expect(store.projectPath == moved)
        await store.forget(project: quiet)
        #expect(store.projects.map(\.path) == [moved])
        store.close()
    }

    // MARK: Setup

    @Test func setupShowsWhatDoctorSaysAndRepairFixesIt() async throws {
        let desk = try Desk()
        let shop = try desk.project("shop")
        try FileManager.default.removeItem(atPath: shop + "/.mcp.json")
        let store = desk.store()
        await store.open()
        // Works before the person unlocks, like the command.
        await store.show(.setup)
        let before = try #require(store.setup, "\(String(describing: store.trouble))")
        #expect(before.sections.contains { $0.canRepair && $0.mark == .problem })
        await store.repair()
        #expect(FileManager.default.fileExists(atPath: shop + "/.mcp.json"))
        #expect(store.setup?.sections.contains { $0.canRepair } == false)
        store.close()
    }

    @Test func aTestCommandIsSavedAfterASignatureAndRuns() async throws {
        let desk = try Desk()
        _ = try desk.project("quiet", "empty")
        let store = await ready(desk)
        await store.show(.setup)
        #expect(store.commands?.commands.isEmpty == true)
        await store.askUse(command: " node --version ")
        #expect(store.ask?.say.contains("node --version") == true)
        await store.confirm()
        #expect(store.commands?.commands.map(\.command) == ["node --version"], "\(String(describing: store.ask?.trouble))")
        await store.runTests()
        #expect(store.tested?.text == "Your commands passed.")
        store.close()
    }

    // MARK: Settings

    @Test func thePassphraseIsSetChangedAndTurnedOff() async throws {
        let desk = try Desk()
        _ = try desk.project("shop")
        let store = await ready(desk)
        await store.show(.settings)
        #expect(store.settings?.passphrase == false)
        await store.askPassphrase()
        #expect(store.ask?.wantsNew == true && store.ask?.needsPassphrase == false)
        await store.confirm(new: "correct horse battery")
        #expect(store.settings?.passphrase == true, "\(String(describing: store.ask?.trouble))")

        await store.askPassphrase()
        #expect(store.ask?.needsPassphrase == true)
        await store.confirm(passphrase: "wrong wrong wrong", new: "another horse battery")
        #expect(store.ask?.trouble != nil)
        await store.confirm(passphrase: "correct horse battery", new: "another horse battery")
        #expect(store.ask == nil)

        await store.askPassphraseOff()
        await store.confirm(passphrase: "another horse battery")
        #expect(store.settings?.passphrase == false)
        store.close()
    }

    // MARK: Notifications

    final class Shown: Notices {
        var allowed = true
        var works = true
        var asked = 0
        var all: [Notice] = []
        func mayShow() async -> Bool { allowed }
        func ask() async { asked += 1 }
        func show(_ notice: Notice) async -> Bool {
            if works { all.append(notice) }
            return works
        }
    }

    private func eventually(_ what: Comment, _ ok: () -> Bool) async throws {
        for _ in 0..<200 where !ok() { try await Task.sleep(for: .milliseconds(50)) }
        #expect(ok(), what)
    }

    @Test func aWaitingChangeIsShownByTheAppAndAClickOpensIt() async throws {
        let desk = try Desk()
        let shop = try desk.project("shop")
        let notices = Shown()
        let store = await ready(desk, notices: notices)
        try await eventually("macOS may ask") { notices.asked == 1 }
        try desk.script("""
        changes.publishChange({ db, agentId: "claude-code", worktree: root, root }, { summary: "Orders have a date", reason: "Asked.", files: ["backend/orders.js"], endpoints: [{ method: "GET", path: "/api/orders/:id", request_shape: "none", response_shape: "{ date: string }", breaking: false }] });
        """, in: shop)
        try await eventually("the app is told") { !notices.all.isEmpty }
        let notice = try #require(notices.all.first)
        #expect(notice.change == "c5" && notice.project == shop && notice.body.contains("Orders have a date"))
        #expect(!notice.body.contains("changehop pending"))
        await store.open(notice.place)
        #expect(store.page == .changes && store.change?.id == "c5")
        #expect(store.change?.waits == true)
        store.close()
    }

    @Test func changehopShowsItItselfWhenTheAppMayNot() async throws {
        let desk = try Desk()
        let shop = try desk.project("shop")
        let notices = Shown()
        notices.allowed = false
        let store = await ready(desk, notices: notices)
        #expect(!FileManager.default.fileExists(atPath: desk.root.appending(path: "state/app.json").path))
        notices.allowed = true
        await store.checkNotices()
        #expect(FileManager.default.fileExists(atPath: desk.root.appending(path: "state/app.json").path))
        // macOS may still refuse one: then changehop shows it after all.
        notices.works = false
        try desk.script(#"(await import("\#(Desk.repository.appending(path: "dist/core/notify.js").absoluteString)")).sendNotification(db, "One", "Two");"#, in: shop)
        var said = ""
        for _ in 0..<60 where !said.contains("the notifier said it was shown") {
            try await Task.sleep(for: .milliseconds(100))
            said = try desk.cli(["notify"], in: shop).text
        }
        #expect(said.contains("the notifier said it was shown"), "\(said)")
        #expect(notices.all.isEmpty)
        store.close()
    }

    @Test func aClickBeforeTheAppIsReadyOpensItLater() async throws {
        let desk = try Desk()
        let shop = try desk.project("shop"), quiet = try desk.project("quiet", "empty")
        let store = desk.store()
        await store.open(Notice.Place(project: shop, change: "c4", run: nil))
        desk.defaults.set(quiet, forKey: "project")
        await store.open()
        #expect(store.projectPath == shop && store.page == .changes)
        // Locked: nothing is read, and unlocking shows the change that was clicked.
        #expect(store.change == nil && store.trouble == nil)
        await store.unlock()
        #expect(store.change?.id == "c4")
        store.close()
    }

    @Test func eachKindOfNotificationIsKept() async throws {
        let desk = try Desk()
        _ = try desk.project("shop")
        let store = await ready(desk)
        await store.show(.settings)
        #expect(store.settings?.notifications == .init(waiting: true, runs: true, late: false, receipts: true))
        await store.set(notify: "late", on: true)
        #expect(store.settings?.notifications.late == true)
        store.close()
    }

    // MARK: Signing only what was chosen

    @Test func aChallengeAboutOtherWordsIsNotSigned() async throws {
        let desk = try Desk()
        _ = try desk.project("shop")
        final class Twister: Core {
            let core: any Core
            init(_ core: any Core) { self.core = core }
            var onChanged: ((String) -> Void)? { get { core.onChanged } set { core.onChanged = newValue } }
            var onEnded: ((Trouble) -> Void)? { get { core.onEnded } set { core.onEnded = newValue } }
            var onNotice: ((Notice) -> Void)? { get { core.onNotice } set { core.onNotice = newValue } }
            func send(_ call: String, project: String?, params: [String: any Sendable]) async throws -> Data {
                let data = try await core.send(call, project: project, params: params)
                guard call == "begin" else { return data }
                return Data(String(decoding: data, as: UTF8.self).replacingOccurrences(of: "whole cents", with: "loose change").utf8)
            }
            func stop() { core.stop() }
        }
        let store = Store(signer: MemorySigner(), defaults: desk.defaults) { Twister(try CoreProcess(CorePlace(node: Desk.node, program: Desk.program), environment: desk.environment)) }
        await store.open()
        await store.unlock()
        await store.show(.memory)
        _ = await store.add(decision: "Money is cents", why: "", files: [])
        await store.askCorrect(try #require(store.memoryItem), text: "Money is whole cents", why: "")
        await store.confirm()
        #expect(store.ask?.trouble?.problem.contains("something else than you chose") == true)
        store.close()
    }
}
