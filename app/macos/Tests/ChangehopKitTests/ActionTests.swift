import Foundation
import Testing
@testable import ChangehopKit

/// Approving, rejecting and the rest, against the real core.
@MainActor
@Suite struct ActionTests {
    private func ready(_ desk: Desk, signer: any Signer = MemorySigner()) async -> Store {
        let store = desk.store(signer: signer)
        await store.open()
        await store.unlock()
        await store.show(.changes)
        return store
    }

    /// The check SPEC.md sets for 13c, up to the real agents: approved here, received there.
    @Test func approvedInTheAppReceivedByASecondAgent() async throws {
        let desk = try Desk()
        let shop = try desk.project("shop")
        let store = await ready(desk)
        #expect(try !desk.agent("cursor", "get_updates", in: shop).contains("fullName"))
        #expect(store.canDecide)
        await store.askApprove()
        let ask = try #require(store.ask, "\(String(describing: store.trouble))")
        #expect(ask.say == "Approve c3 and send it to Grok Build and Antigravity." && !ask.needsPassphrase)
        // Nothing happens before the person confirms.
        #expect(try !desk.agent("cursor", "get_updates", in: shop).contains("fullName"))

        await store.confirm()
        #expect(store.ask == nil && store.trouble == nil)
        let outcome = try #require(store.outcome)
        #expect(outcome.title == "c3 is approved" && outcome.landings.map(\.name) == ["Grok Build", "Antigravity"])
        #expect(store.summary?.waiting == 1)
        #expect(try desk.agent("cursor", "get_updates", in: shop).contains("fullName"))
        // The next one that waits comes up.
        await store.show(.changes)
        #expect(store.outcome == nil && store.change?.id == "c4")
        store.close()
    }

    /// Once it was sent, the core compares nothing: "new to the other agents" would not be true.
    @Test func aSentChangeIsNotCalledNew() async throws {
        let desk = try Desk()
        _ = try desk.project("shop")
        let store = await ready(desk)
        let waiting = try #require(store.change)
        #expect(waiting.waits && waiting.endpoints.allSatisfy { $0.standing(waits: waiting.waits) != nil })
        await store.askApprove()
        await store.confirm()
        await store.show(change: waiting.id)
        let sent = try #require(store.change)
        #expect(sent.id == waiting.id && !sent.waits && !sent.endpoints.isEmpty)
        #expect(sent.endpoints.map { $0.standing(waits: sent.waits) }.allSatisfy { $0 == nil })
        store.close()
    }

    @Test func onlyTheTickedAgentsGetIt() async throws {
        let desk = try Desk()
        let shop = try desk.project("shop")
        let store = await ready(desk)
        store.toggle(receiver: "antigravity")
        #expect(store.receivers == ["cursor"])
        await store.askApprove()
        #expect(store.ask?.say == "Approve c3 and send it to Grok Build.")
        await store.confirm()
        #expect(store.outcome?.landings.map(\.id) == ["cursor"])
        #expect(try !desk.agent("antigravity", "get_updates", in: shop).contains("fullName"))

        // Later the person sends it to the other one too.
        await store.show(change: "c3")
        let left = try #require(store.change?.targets.first { !$0.sent })
        await store.askSend(to: left)
        await store.confirm()
        #expect(store.outcome?.landings.map(\.id) == ["antigravity"], "\(String(describing: store.ask?.trouble))")
        #expect(try desk.agent("antigravity", "get_updates", in: shop).contains("fullName"))
        store.close()
    }

    @Test func aRejectionGoesBackWithTheNoteAndNowhereElse() async throws {
        let desk = try Desk()
        let shop = try desk.project("shop")
        let store = await ready(desk)
        // The first press only opens the note.
        await store.reject()
        #expect(store.isRejecting && store.ask == nil)
        store.rejectNote = "  Keep name: the phone app reads it. "
        await store.reject()
        #expect(store.ask?.say.contains("and your note") == true)
        await store.confirm()
        #expect(store.outcome?.kind == .reject && store.outcome?.landings.first?.name == "Claude Code")
        #expect(try desk.agent("claude-code", "get_updates", in: shop).contains("Keep name: the phone app reads it."))
        #expect(try !desk.agent("cursor", "get_updates", in: shop).contains("fullName"))
        store.close()
    }

    @Test func aChangeThatBecameAnotherIsNotApproved() async throws {
        let desk = try Desk()
        let shop = try desk.project("shop")
        let store = await ready(desk)
        await store.askApprove()
        try #require(store.ask != nil)
        // The agent publishes again before the person confirms.
        try desk.script("""
        changes.publishChange({ db, agentId: "claude-code", worktree: root, root }, { summary: "The users API returns displayName", reason: "Changed again.", files: ["backend/users.js"], endpoints: [{ method: "GET", path: "/api/users/:id", request_shape: "none", response_shape: "{ id: number; displayName: string }", breaking: true }] });
        """, in: shop)
        await store.confirm()
        #expect(store.outcome == nil && store.ask?.trouble != nil)
        #expect(try desk.script(#"console.log(db.prepare("SELECT COUNT(*) n FROM changes WHERE status = 'approved'").get().n)"#, in: shop) == "1\n")
        #expect(try !desk.agent("cursor", "get_updates", in: shop).contains("displayName"))
        store.close()
    }

    @Test func aCancelledFingerprintLeavesEverythingAsItWas() async throws {
        /// Unlocks, then the person cancels every prompt.
        final class Hesitant: Signer, @unchecked Sendable {
            let key = MemorySigner()
            var asked = 0
            func publicKey() -> String { key.publicKey() }
            func sign(_ text: String, reason: String) throws -> String {
                asked += 1
                if asked > 1 { throw Cancelled() }
                return try key.sign(text, reason: reason)
            }
        }
        let desk = try Desk()
        _ = try desk.project("shop")
        let store = await ready(desk, signer: Hesitant())
        await store.askApprove()
        await store.confirm()
        #expect(store.ask != nil && store.ask?.trouble == nil && store.outcome == nil && !store.isProving)
        #expect(store.summary?.waiting == 2)
        store.cancelAsk()
        #expect(store.ask == nil && store.change?.id == "c3")
        store.close()
    }

    @Test func thePassphraseIsAskedForAndChecked() async throws {
        let desk = try Desk()
        let shop = try desk.project("shop")
        try desk.script(#"approval.setPassphrase(db, "correct horse battery", null);"#, in: shop)
        let store = desk.store()
        await store.open()
        await store.unlock(passphrase: "correct horse battery")
        #expect(!store.isLocked, "\(String(describing: store.trouble))")
        await store.show(.changes)
        await store.askApprove()
        #expect(store.ask?.needsPassphrase == true)
        await store.confirm()
        #expect(store.ask?.trouble != nil && store.outcome == nil)
        await store.confirm(passphrase: "wrong horse battery")
        #expect(store.ask?.trouble != nil && store.outcome == nil && store.summary?.waiting == 2)
        await store.confirm(passphrase: "correct horse battery")
        #expect(store.outcome?.title == "c3 is approved")
        // Automatic mode cannot give a passphrase, and the core's reason is shown.
        await store.askAutomatic()
        #expect(store.ask == nil && store.trouble?.problem.contains("passphrase is set") == true)
        store.close()
    }

    @Test func aContradictionNeedsAChoice() async throws {
        let desk = try Desk()
        let shop = try desk.project("shop")
        try desk.script("""
        changes.publishChange({ db, agentId: "antigravity", worktree: root, root }, { summary: "The users API returns nickname", reason: "Shorter.", files: ["backend/users.js"], endpoints: [{ method: "GET", path: "/api/users/:id", request_shape: "none", response_shape: "{ id: string; nickname: string }", breaking: true }] });
        """, in: shop)
        let store = await ready(desk)
        try #require(store.change?.id == "c3" && store.change?.contradictions.isEmpty == false)
        await store.askApprove()
        #expect(store.ask == nil && store.trouble?.problem.contains("contradicts c5") == true)
        store.toggle(over: "c5")
        await store.askApprove()
        #expect(store.ask?.say.contains("refuse c5") == true, "\(String(describing: store.trouble))")
        await store.confirm()
        #expect(store.outcome?.text.contains("c5 is refused") == true)
        #expect(store.summary?.changes?.map(\.id) == ["c4"])
        store.close()
    }

    @Test func stopWorksWhileLockedAndInEveryProject() async throws {
        let desk = try Desk()
        let one = try desk.project("one", "empty"), two = try desk.project("two", "empty")
        for p in [one, two] { try desk.script(#"auto.setMode(db, "automatic", "test");"#, in: p) }
        let store = desk.store()
        await store.open()
        #expect(store.isLocked && store.isAutomatic)
        await store.stopAll()
        #expect(store.projects.allSatisfy { $0.mode == .manual } && !store.isAutomatic)
        #expect(store.said == "Nothing was running. Every project is in manual mode.")
        store.close()
    }

    @Test func whatChangehopApprovedByItselfCanBeUndone() async throws {
        let desk = try Desk()
        let shop = try desk.project("shop")
        try desk.script(#"db.prepare("UPDATE changes SET auto_approved = 1 WHERE seq = 1").run(); auto.logDecision(db, { action: "approved", changeSeq: 1, reason: "Nothing in it is risky." });"#, in: shop)
        let store = await ready(desk)
        await store.show(.mode)
        #expect(store.mode?.decisions.first { $0.canUndo }?.change == "c1")
        await store.askUndo("c1")
        #expect(store.ask?.say.contains("Undo c1") == true)
        await store.confirm()
        #expect(store.outcome?.title == "c1 is undone")
        #expect(store.mode?.decisions.contains { $0.canUndo } == false)
        store.close()
    }

    @Test func automaticModeSaysWhatItNeedsAndTurnsOn() async throws {
        let desk = try Desk()
        _ = try desk.project("shop")
        // None of the agents' programs is on this Mac's PATH.
        let key = MemorySigner()
        let store = await ready(desk, signer: key)
        await store.askAutomatic()
        #expect(store.ask == nil && store.trouble?.problem.contains("can start none") == true && !store.isAsking)
        store.close()

        let bin = desk.root.appending(path: "bin")
        try FileManager.default.createDirectory(at: bin, withIntermediateDirectories: true)
        let claude = bin.appending(path: "claude")
        try "#!/bin/sh\necho '{\"loggedIn\":true,\"authMethod\":\"api_key\"}'\n".write(to: claude, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: claude.path)
        let next = desk.store(signer: key, path: bin.path)
        await next.open()
        await next.unlock()
        await next.askAutomatic()
        let plan = try #require(next.ask?.plan, "\(String(describing: next.trouble))")
        #expect(plan.agents.filter(\.canStart).map(\.name) == ["Claude Code"] && plan.agents.first { $0.canStart }?.note != nil)
        #expect(next.summary?.mode == .manual)
        await next.confirm()
        #expect(next.summary?.mode == .automatic && next.said?.contains("Automatic mode is on") == true, "\(String(describing: next.ask?.trouble))")
        await next.turnManual()
        #expect(next.summary?.mode == .manual && next.said?.contains("Every change waits") == true)
        next.close()
    }

    @Test func aBriefIsSentAsItWasShown() async throws {
        let desk = try Desk()
        let shop = try desk.project("shop")
        let store = await ready(desk)
        store.handoff.to = "cursor"
        store.handoff.from = "claude-code"
        store.handoff.task = "Add the Pay button"
        await store.show(.handoff)
        let brief = try #require(store.brief, "\(String(describing: store.trouble))")
        #expect(brief.to.name == "Grok Build" && brief.text.contains("Add the Pay button"))
        await store.askHandoff()
        #expect(store.ask?.say == "Give this brief to Grok Build.")
        #expect(try !desk.agent("cursor", "get_context", in: shop).contains("Add the Pay button"))
        await store.confirm()
        #expect(store.outcome?.copy?.contains("get_context") == true)
        #expect(try desk.agent("cursor", "get_context", in: shop).contains("Add the Pay button"))
        store.close()
    }

    @Test func aProjectWithOneAgentHasNobodyToHandTo() async throws {
        let store = try Desk().store()
        #expect(store.agentsToHandTo.isEmpty)
    }

    /// Home shows the job; a yes to a step's work is signed and is about that work only.
    @Test func showsTheJobAndAllowsAStepThatWaits() async throws {
        let desk = try Desk()
        let shop = try desk.project("shop", "job")
        let store = desk.store()
        await store.open()
        #expect(store.job == nil, "Hidden until the person unlocks")
        await store.unlock()
        let job = try #require(store.job, "\(String(describing: store.trouble))")
        // Nothing runs it, and the core says so.
        #expect(job.status == .paused && job.why?.isEmpty == false)
        #expect(job.done == 1 && job.steps == 3 && job.asks == 1 && store.canStop)
        #expect(job.list.map(\.status) == [.done, .running, .question])
        await store.askAllow(job.list[1])
        #expect(store.ask == nil, "A step that waits for nothing cannot be allowed")
        await store.askAllow(job.list[2])
        #expect(store.ask?.say.contains("step 3") == true && store.ask?.isHard == false)
        await store.confirm()
        #expect(store.ask == nil && store.said?.contains("still paused") == true, "\(String(describing: store.ask?.trouble))")
        #expect(try desk.script(#"console.log(db.prepare("SELECT allowed_at IS NOT NULL AS y FROM job_steps WHERE n = 3").get().y)"#, in: shop) == "1\n")
        await store.continueJob()
        #expect(store.job?.status == .running, "\(String(describing: store.trouble))")
        await store.continueJob()
        #expect(store.trouble?.problem.contains("No job is paused") == true)
        await store.stopAll()
        #expect(store.job?.status == .stopped && !store.canStop)
        store.close()
    }

    /// A whole job without a terminal: the form, the plan, one yes.
    @Test func startsAJobFromTheApp() async throws {
        let desk = try Desk()
        let shop = try desk.project("shop")
        // Stands in for Antigravity's program; nothing runs it (CHANGEHOP_NO_BACKGROUND).
        let bin = desk.root.appending(path: "bin")
        try FileManager.default.createDirectory(at: bin, withIntermediateDirectories: true)
        try "#!/bin/sh\nexit 0\n".write(to: bin.appending(path: "agy"), atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: bin.appending(path: "agy").path)
        let store = desk.store()
        await store.open()
        #expect(!store.canStartJob, "Not while locked")
        await store.unlock()
        #expect(store.canStartJob)
        await store.startDrafting()
        let form = try #require(store.drafting?.form, "\(String(describing: store.drafting?.trouble))")
        #expect(store.drafting?.able.contains { $0.id == "antigravity" } == true && form.folders.contains("backend"))
        #expect(store.drafting?.draft.steps.count == 1 && store.drafting?.draft.isReady == false)
        store.drafting?.draft.task = "Customers can cancel an order"
        store.drafting?.draft.steps[0].agent = "antigravity"
        #expect(store.drafting?.draft.isReady == true, "With one step the task says it already")
        // Closing the sheet loses nothing.
        store.stopDrafting()
        #expect(store.drafting == nil)
        await store.startDrafting()
        #expect(store.drafting?.draft.task == "Customers can cancel an order")
        store.drafting?.draft.steps[0].folders = ["../else"]
        await store.reviewDraft()
        #expect(store.ask == nil && store.trouble == nil && store.drafting?.trouble?.problem.contains("not a folder") == true, "Said on the sheet, not behind it")
        store.drafting?.draft.steps[0].folders = ["backend"]
        await store.reviewDraft()
        let plan = try #require(store.ask?.job, "\(String(describing: store.drafting?.trouble))")
        #expect(plan.steps.map(\.task) == ["Customers can cancel an order"] && plan.steps[0].where == "only in backend/")
        // Back to the form, then again.
        store.cancelAsk()
        #expect(store.drafting != nil && store.job == nil)
        await store.reviewDraft()
        await store.confirm()
        #expect(store.ask == nil && store.drafting == nil && store.page == .home, "\(String(describing: store.ask?.trouble))")
        #expect(store.job?.task == "Customers can cancel an order" && store.said?.contains("has begun") == true && !store.canStartJob)
        #expect(try desk.script(#"console.log(db.prepare("SELECT folders FROM job_steps").get().folders)"#, in: shop) == "[\"backend\"]\n")
        store.close()
    }

    @Test func removingAStepKeepsTheOrder() {
        var draft = JobDraft(minutes: 60, tries: 2)
        for _ in 0..<4 { draft.add(["a", "b"]) }
        #expect(draft.steps.map(\.agent) == ["a", "b", "a", "b"])
        #expect(draft.steps.map(\.after) == [[], [1], [2], [3]])
        draft.steps[3].after = [1, 3]
        draft.remove(draft.steps[1].id)
        #expect(draft.steps.map(\.after) == [[], [1], [1, 2]])
    }

    /// The person's own changehop may be older than the app: everything else still has to work.
    @Test func worksWithAChangehopThatCannotShowTheJob() async throws {
        final class Older: Core {
            var onChanged: ((String) -> Void)?
            var onEnded: ((Trouble) -> Void)?
            func stop() {}
            func send(_ call: String, project: String?, params: [String: any Sendable]) async throws -> Data {
                switch call {
                case "hello": Data(#"{"core":"0.6.0","program":"p","node":"n","unlocked":true,"paired":null}"#.utf8)
                case "projects": Data(#"{"projects":[{"path":"/p","name":"p","found":true,"problem":null,"mode":"manual","waiting":1,"running":0,"failed":0,"branch":"main","agents":[],"pairing":"here","passphrase":false}]}"#.utf8)
                case "summary": Data(#"{"mode":"manual","waiting":0,"running":0,"failed":0,"locked":false}"#.utf8)
                case "changes": Data(#"{"waiting":[],"history":[],"notApplied":[]}"#.utf8)
                case "runs": Data(#"{"runs":[]}"#.utf8)
                // The words of 0.3.0 to 0.6.0.
                default: throw Trouble(problem: "changehop does not know the call \"\(call)\".", next: "Update changehop to the newest version.")
                }
            }
        }
        let store = Store(signer: MemorySigner(), defaults: try Desk().defaults) { Older() }
        await store.open()
        #expect(store.trouble == nil && store.changes != nil, "\(String(describing: store.trouble))")
        #expect(store.job == nil && store.cannotShowJobs, "Home must not say that there is no job")
        store.close()
    }

    /// The sentence the person read must still be true when they confirm.
    @Test func signsNothingWhenTheMeaningChanged() async throws {
        final class Shifty: Core {
            var onChanged: ((String) -> Void)?
            var onEnded: ((Trouble) -> Void)?
            var begun = 0, confirmed = false
            var id = "c3"
            func stop() {}
            func send(_ call: String, project: String?, params: [String: any Sendable]) async throws -> Data {
                switch call {
                case "hello": return Data(#"{"core":"1","program":"p","node":"n","unlocked":true,"paired":null}"#.utf8)
                case "projects": return Data(#"{"projects":[{"path":"/p","name":"p","found":true,"problem":null,"mode":"manual","waiting":1,"running":0,"failed":0,"branch":"main","agents":[],"pairing":"here","passphrase":false}]}"#.utf8)
                case "summary": return Data(#"{"mode":"manual","waiting":0,"running":0,"failed":0,"locked":false}"#.utf8)
                case "changes": return Data(#"{"waiting":[],"history":[],"notApplied":[]}"#.utf8)
                case "runs": return Data(#"{"runs":[]}"#.utf8)
                case "job": return Data(#"{"job":null}"#.utf8)
                case "brief": return Data(#"{"to":{"id":"cursor","name":"Grok Build"},"from":null,"task":null,"text":"t","size":"1","reveals":[],"seen":"s"}"#.utf8)
                case "begin":
                    begun += 1
                    let to = begun > 2 ? "antigravity" : "cursor"
                    return Data(#"{"nonce":"n","challenge":"{\"action\":\"handoff\",\"project\":\"/p\",\"params\":{\"to\":\"\#(to)\"},\"seen\":\"s\"}","say":"Give it\#(begun == 2 ? " to all" : "").","passphrase":false}"#.utf8)
                default:
                    confirmed = true
                    return Data("{}".utf8)
                }
            }
        }
        let core = Shifty()
        let store = Store(signer: MemorySigner(), defaults: try Desk().defaults) { core }
        await store.open()
        store.handoff.to = "cursor"
        await store.show(.handoff)
        await store.askHandoff()
        await store.confirm()
        #expect(store.ask?.say == "Give it to all." && store.ask?.trouble != nil && !core.confirmed)
        // Same sentence again, but the challenge names another agent.
        store.ask?.say = "Give it."
        await store.confirm()
        #expect(store.ask?.trouble?.problem.contains("something else") == true && !core.confirmed)
    }
}
