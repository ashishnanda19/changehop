import Foundation
import Testing
@testable import ChangehopKit

@Suite struct LocatorTests {
    let home = URL(fileURLWithPath: "/Users/me")

    let own = "/Users/me/Library/Application Support/changehop/core/node_modules/changehop"

    /// `cores` are package folders with their version; `git` is what git on this pretended Mac is.
    func locator(files: Set<String> = [], folders: [String: [String]] = [:], versions: [String: String], cores: [String: String] = [:], git: Found.Part = .ok("2.50.1"), development: String? = nil, chosen: String? = nil, path: [String] = []) -> Locator {
        Locator(home: home, development: development, wanted: "0.3.1", chosen: chosen, path: path, exists: { files.contains($0) || versions[$0] != nil }, folders: { folders[$0] ?? [] }, versionOf: { versions[$0] }, coreOf: { cores[$0] }, git: { _ in git })
    }

    @Test func findsHomebrewNodeAndItsGlobalChangehop() {
        let found = locator(versions: ["/opt/homebrew/bin/node": "v24.1.0\n"], cores: ["/opt/homebrew/lib/node_modules/changehop": "0.3.0"]).look()
        #expect(found.isReady && found.node == .ok("24.1.0") && found.changehop == .ok("0.3.0"))
        #expect(found.place?.node.path == "/opt/homebrew/bin/node")
        #expect(found.place?.program.path == "/opt/homebrew/lib/node_modules/changehop/bin/changehop.js")
    }

    @Test func skipsAnOldNodeForTheNewestOneOfAVersionManager() {
        let nvm = "/Users/me/.nvm/versions/node"
        let found = locator(folders: [nvm: ["v22.9.0", "v22.14.0"]], versions: ["/usr/local/bin/node": "v18.0.0", "\(nvm)/v22.14.0/bin/node": "v22.14.0", "\(nvm)/v22.9.0/bin/node": "v22.9.0"], cores: ["\(nvm)/v22.14.0/lib/node_modules/changehop": "0.3.0"]).look()
        #expect(found.place?.node.path == "\(nvm)/v22.14.0/bin/node")
        #expect(found.place?.program.path.hasPrefix("\(nvm)/v22.14.0/lib") == true)
    }

    @Test func saysWhatIsMissing() {
        #expect(locator(versions: [:], git: .missing).look() == Found(node: .missing, git: .missing, changehop: .missing, place: nil))
        #expect(locator(versions: ["/usr/local/bin/node": "v20.11.1\n"]).look().node == .old("20.11.1"))
        let bare = locator(versions: ["/usr/local/bin/node": "v22.13.0"]).look()
        #expect(bare.node == .ok("22.13.0") && bare.changehop == .missing && !bare.isReady)
    }

    /// Without git the core may not start: it would open Apple's installer unasked.
    @Test func isNotReadyWithoutGit() {
        let found = locator(versions: ["/usr/local/bin/node": "v22.13.0"], cores: ["/usr/local/lib/node_modules/changehop": "0.3.0"], git: .missing).look()
        #expect(found.changehop == .ok("0.3.0") && !found.isReady)
    }

    @Test func anOldChangehopIsNamedAndNotUsed() {
        let node = ["/usr/local/bin/node": "v22.13.0"], global = "/usr/local/lib/node_modules/changehop"
        let old = locator(versions: node, cores: [global: "0.2.3"]).look()
        #expect(old.changehop == .old("0.2.3") && old.place == nil)
        // The app's own copy is used instead.
        let both = locator(versions: node, cores: [global: "0.2.3", own: "0.3.1"]).look()
        #expect(both.place?.program.path == "\(own)/bin/changehop.js" && both.replaces == "0.2.3")
        // One that the person installed and that is new enough comes first: their terminal uses the same one.
        let new = locator(versions: node, cores: [global: "0.3.0", own: "0.3.1"]).look()
        #expect(new.place?.program.path == "\(global)/bin/changehop.js" && new.replaces == nil)
    }

    /// A newer app brings a newer changehop.
    @Test func theAppsOwnCopyIsReplacedWhenTheAppIsNewer() {
        #expect(locator(versions: ["/usr/local/bin/node": "v22.13.0"], cores: [own: "0.3.0"]).look().changehop == .old("0.3.0"))
        #expect(locator(versions: ["/usr/local/bin/node": "v22.13.0"], cores: [own: "0.10.0"]).look().isReady)
    }

    @Test func aChosenNodeComesFirstAndTheTerminalsPathIsSearched() {
        let cores = [own: "0.3.1"]
        #expect(locator(versions: ["/usr/local/bin/node": "v22.13.0", "/odd/node": "v24.0.0"], cores: cores, chosen: "/odd/node").look().place?.node.path == "/odd/node")
        #expect(locator(versions: ["/work/tools/node": "v24.0.0"], cores: cores, path: ["/usr/bin", "/work/tools"]).look().place?.node.path == "/work/tools/node")
        // A chosen one that is gone does not stop the app.
        #expect(locator(versions: ["/usr/local/bin/node": "v22.13.0"], cores: cores, chosen: "/gone/node").look().place?.node.path == "/usr/local/bin/node")
    }

    @Test func aDevelopmentBuildUsesItsRepository() {
        let found = locator(files: ["/repo/bin/changehop.js"], versions: ["/usr/local/bin/node": "v22.16.0"], cores: ["/usr/local/lib/node_modules/changehop": "0.3.0", "/repo": "0.2.3"], development: "/repo/bin/changehop.js").look()
        #expect(found.place?.program.path == "/repo/bin/changehop.js" && found.changehop == .ok("0.2.3"))
    }

    @Test(arguments: [("v22.13.0", true), ("v22.12.9", false), ("v23.0.0", true), ("18.20.1", false), ("nonsense", false), ("", false)])
    func versions(_ text: String, _ ok: Bool) {
        #expect(Locator.supported(text) == ok)
    }

    @Test func gitIsTriedOnlyWhenAppleToolsAreThere() {
        // The real /usr/bin/git opens Apple's installer when the tools are missing, so it must not even be started.
        var started: [String] = []
        let none = Locator.git(path: ["/usr/bin"], exists: { $0 == "/usr/bin/git" }, tools: { nil }, ask: { started.append($0); return .ok("x") })
        #expect(none == .missing && started.isEmpty)
        #expect(Locator.git(path: ["/usr/bin"], exists: { ["/usr/bin/git", "/D/usr/bin/git"].contains($0) }, tools: { "/D" }, ask: { _ in .ok("2.50.1") }) == .ok("2.50.1"))
        // The path is set but the tools were deleted.
        #expect(Locator.git(path: ["/usr/bin"], exists: { $0 == "/usr/bin/git" }, tools: { "/D" }, ask: { _ in .ok("x") }) == .missing)
        // Homebrew's needs no Apple tools.
        #expect(Locator.git(path: ["/opt/homebrew/bin", "/usr/bin"], exists: { $0.hasSuffix("/git") }, tools: { nil }, ask: { $0 == "/opt/homebrew/bin/git" ? .ok("2.51.0") : .missing }) == .ok("2.51.0"))
    }
}
