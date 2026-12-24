import Foundation
import Testing
@testable import ChangehopKit

@Suite struct LocatorTests {
    let home = URL(fileURLWithPath: "/Users/me")

    func locator(files: Set<String>, folders: [String: [String]] = [:], versions: [String: String], development: String? = nil) -> Locator {
        Locator(home: home, development: development, exists: { files.contains($0) }, folders: { folders[$0] ?? [] }, versionOf: { versions[$0] })
    }

    @Test func findsHomebrewNodeAndItsGlobalChangehop() throws {
        let program = "/opt/homebrew/lib/node_modules/changehop/bin/changehop.js"
        let place = try locator(files: ["/opt/homebrew/bin/node", program], versions: ["/opt/homebrew/bin/node": "v24.1.0\n"]).find()
        #expect(place.node.path == "/opt/homebrew/bin/node")
        #expect(place.program.path == program)
    }

    @Test func skipsAnOldNodeForTheNewestOneOfAVersionManager() throws {
        let nvm = "/Users/me/.nvm/versions/node"
        let files: Set = ["/usr/local/bin/node", "\(nvm)/v22.9.0/bin/node", "\(nvm)/v22.14.0/bin/node", "\(nvm)/v22.14.0/lib/node_modules/changehop/bin/changehop.js"]
        let place = try locator(files: files, folders: [nvm: ["v22.9.0", "v22.14.0"]], versions: ["/usr/local/bin/node": "v18.0.0", "\(nvm)/v22.14.0/bin/node": "v22.14.0", "\(nvm)/v22.9.0/bin/node": "v22.9.0"]).find()
        #expect(place.node.path == "\(nvm)/v22.14.0/bin/node")
        #expect(place.program.path.hasPrefix("\(nvm)/v22.14.0/lib"))
    }

    @Test func saysWhatIsMissing() {
        #expect { try locator(files: [], versions: [:]).find() } throws: { ($0 as? Trouble)?.problem.contains("Node is not on this Mac") == true }
        #expect { try locator(files: ["/usr/local/bin/node"], versions: ["/usr/local/bin/node": "v20.11.1\n"]).find() } throws: { ($0 as? Trouble)?.problem == "This Mac has Node v20.11.1, and changehop needs 22.13 or later." }
        #expect { try locator(files: ["/usr/local/bin/node"], versions: ["/usr/local/bin/node": "v22.13.0"]).find() } throws: { ($0 as? Trouble)?.problem.contains("changehop is not installed") == true }
    }

    @Test func aDevelopmentBuildUsesItsRepository() throws {
        let global = "/usr/local/lib/node_modules/changehop/bin/changehop.js"
        let place = try locator(files: ["/usr/local/bin/node", global, "/repo/bin/changehop.js"], versions: ["/usr/local/bin/node": "v22.16.0"], development: "/repo/bin/changehop.js").find()
        #expect(place.program.path == "/repo/bin/changehop.js")
    }

    @Test(arguments: [("v22.13.0", true), ("v22.12.9", false), ("v23.0.0", true), ("18.20.1", false), ("nonsense", false), ("", false)])
    func versions(_ text: String, _ ok: Bool) {
        #expect(Locator.supported(text) == ok)
    }
}
