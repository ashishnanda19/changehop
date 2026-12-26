import Foundation
import Testing
@testable import ChangehopKit

/// What a screen shows at once: the first statement of a long text, what changed, and what is wrong.
@Suite struct ShortTests {
    @Test func aTitleIsTheFirstThingALongTextSays() {
        #expect(brief("New orders API in server.js: list, get one, create (customer + items, total computed by the server) and mark paid/unpaid. GET /api/items is unchanged.") == "New orders API in server.js…")
        #expect(brief("The users API now returns fullName instead of name") == "The users API now returns fullName instead of name")
        #expect(brief("Orders can be cancelled. The page has a button for it, and the server says why when it is too late.") == "Orders can be cancelled…")
        // Too little before the colon says nothing.
        #expect(brief("Breaking: every price in the orders API is now in whole cents, and the old field total is gone") == "Breaking: every price in the orders API is now in whole cents, and…")
        #expect(brief("First line\nand a second one") == "First line…")
        #expect(brief(String(repeating: "x", count: 200)).count == 71)
        #expect(brief("  short  ") == "short")
    }

    private func change(_ more: String) throws -> Wire.Change {
        // What is given replaces what is there.
        let given = try #require(JSONSerialization.jsonObject(with: Data("{\(more.dropFirst())}".utf8)) as? [String: Any])
        let all = """
        {"id":"c1","seen":"x","from":{"id":"a","name":"A"},"summary":"s","breaking":false,"status":"pending","statusText":"","createdAt":"","endpoints":[],"items":[],"decisions":[],"files":["a.js"],"drafts":[],"replaces":[],"contradictions":[],"targets":[],"applied":[],"gitNotes":[],"unreadFolders":[],"canUndo":false}
        """
        let usual = try #require(JSONSerialization.jsonObject(with: Data(all.utf8)) as? [String: Any])
        return try JSONDecoder().decode(Wire.Change.self, from: JSONSerialization.data(withJSONObject: usual.merging(given) { $1 }))
    }

    @Test func whatIsWrongOrNotCheckedNeverLooksFine() throws {
        let good = try change(#","breaks":[],"tests":{"ok":true,"at":"","commands":[]}"#).verdict
        #expect(good.fine == ["No broken calls found", "Files match git", "Tests passed"] && good.open.isEmpty)

        let unknown = try change(#","breaksNote":"no frontend was found","testsNote":"none is set""#).verdict
        #expect(unknown.fine == ["Files match git"])
        #expect(unknown.open == [.init(nil, "Not checked for broken calls", "no frontend was found"), .init(nil, "Tests not run", "none is set")])

        let half = try change(#","breaks":[],"breaksNote":"one file could not be read","unreadFolders":["ios"],"tests":{"ok":true,"at":"","commands":[]}"#).verdict
        #expect(!half.fine.contains("No broken calls found"))
        #expect(half.open == [.init(nil, "Only partly checked for broken calls", "one file could not be read"), .init(nil, "Not checked: ios", "changehop cannot read that code.")])

        let bad = try change(#","breaks":[{"file":"f.js","line":2,"message":"m"}],"tests":{"ok":false,"at":"","commands":[{"label":"test","command":"npm test","ok":false},{"label":"lint","command":"npm run lint","ok":true}]}"#).verdict
        #expect(bad.fine == ["Files match git"])
        #expect(bad.open == [.init(false, "Tests failed: `npm test`", nil)])
        // A finding of git is a sentence of its own.
        #expect(try change(#","breaks":[],"gitNotes":[{"change":"c1","kind":"x","text":"a.js did not change"}]"#).verdict.open.first == .init(false, "a.js did not change", nil))
        #expect(try change(#","breaks":[],"gitNotes":[{"change":"c1","kind":"not-checked","text":"no git"}]"#).verdict.open.first == .init(nil, "Files not compared with git", "no git"))
    }

    @Test func whatNeedsALookComesFirstAndOpen() throws {
        func result(_ kind: String, _ text: String, _ confirmed: String...) -> String {
            #"{"kind":"\#(kind)","text":"\#(text)","tag":"","files":[\#(confirmed.map { #"{"path":"a","confirmed":\#($0)}"# }.joined(separator: ","))]}"#
        }
        let all = [result("said", "fine", "true"), result("said", "nobody knows", "null"), result("said", "no files"), result("said", "not in git", "true", "false"), result("extra", "extra", "null"), result("unsaid", "unsaid", "true")]
        // An older core does not say who asked.
        let asked = try JSONDecoder().decode(Wire.Asked.self, from: Data(#"{"id":"q1","agent":{"id":"a","name":"A"},"text":"t","source":"hook","redacted":false,"createdAt":"","state":"extra","tag":"","results":[\#(all.joined(separator: ","))]}"#.utf8))
        #expect(asked.by == nil)
        #expect(asked.ordered.map(\.text) == ["not in git", "extra", "unsaid", "fine", "nobody knows", "no files"])
        #expect(asked.ordered.map(\.isOpen) == [true, true, true, false, false, false])
        #expect(asked.results.prefix(4).map(\.shown) == [true, nil, nil, false])
    }

    @Test func aBriefInPartsLosesNothing() {
        let text = "Brief for B.\n\nWhat is built\n- a\n- b\n\nLeft\n- c"
        let parts = BriefPart.all(text)
        #expect(parts.map(\.title) == ["Brief for B.", "What is built", "Left"])
        #expect(parts.map(\.text) == ["", "- a\n- b", "- c"])
        #expect(BriefPart.all("").isEmpty)
    }

    @Test func anEndpointShowsOnlyWhatChanged() throws {
        func endpoint(_ from: String) throws -> Wire.Endpoint {
            try JSONDecoder().decode(Wire.Endpoint.self, from: Data(#"{"method":"GET","path":"/a","breaking":false,"request":{"text":"none","fields":[]},"response":{"text":"","fields":[{"name":"id","type":"number","state":"same"},{"name":"name","type":"string","state":"removed"},{"name":"full","type":"string","state":"added"}]}\#(from)}"#.utf8))
        }
        #expect(try endpoint(#","comparedWith":"c1""#).changed.map(\.name) == ["name", "full"])
        // Nothing to compare with: every field would look new.
        #expect(try endpoint("").changed.isEmpty)
    }
}
