import Foundation
import Testing
@testable import ChangehopKit

/// npm and GitHub in a folder, and an app that can be replaced.
@MainActor private final class Shelf {
    let root: URL
    var app: URL { root.appending(path: "Apps/changehop.app") }
    private static let id = "test.changehop"

    init() throws {
        root = URL(fileURLWithPath: String(cString: realpath(FileManager.default.temporaryDirectory.path, nil))).appending(path: "changehop-update-test-\(UUID().uuidString)")
        try make(app, version: "0.8.0")
    }

    deinit {
        try? FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: root.appending(path: "Apps").path)
        try? FileManager.default.removeItem(at: root)
    }

    private func tool(_ path: String, _ arguments: [String]) throws {
        let r = try #require(Tool.run(path, arguments, limit: 60))
        try #require(r.status == 0, "\(path): \(r.errors)")
    }

    func make(_ app: URL, version: String, id: String = Shelf.id, macOS: String = "14.0", breaking: Bool = false) throws {
        let inside = app.appending(path: "Contents/MacOS")
        try FileManager.default.createDirectory(at: inside, withIntermediateDirectories: true)
        try tool("/bin/cp", ["/usr/bin/true", inside.appending(path: "changehop").path])
        let info = ["CFBundleIdentifier": id, "CFBundleShortVersionString": version, "CFBundleExecutable": "changehop", "CFBundlePackageType": "APPL", "LSMinimumSystemVersion": macOS]
        try PropertyListSerialization.data(fromPropertyList: info, format: .xml, options: 0).write(to: app.appending(path: "Contents/Info.plist"))
        try tool("/usr/bin/codesign", ["--force", "--sign", "-", app.path])
        if breaking { try PropertyListSerialization.data(fromPropertyList: info.merging(["Added": "later"]) { $1 }, format: .xml, options: 0).write(to: app.appending(path: "Contents/Info.plist")) }
    }

    /// Puts a version on the shelf. What npm says can be made to differ from what lies there.
    func publish(_ version: String, says: String? = nil, inside: String? = nil, id: String = Shelf.id, macOS: String = "14.0", breaking: Bool = false, sha: String? = nil, bytes: Int? = nil) throws {
        let folder = root.appending(path: "image-\(version)")
        try make(folder.appending(path: "changehop.app"), version: inside ?? version, id: id, macOS: macOS, breaking: breaking)
        let dmg = root.appending(path: "changehop-\(version).dmg")
        try tool("/usr/bin/hdiutil", ["create", "-quiet", "-volname", "changehop \(version)", "-srcfolder", folder.path, "-format", "UDZO", dmg.path])
        try say(version, #""macApp":{"version":"\#(says ?? version)","sha256":"\#(sha ?? Replacement.sum(dmg))","bytes":\#(bytes ?? FileManager.default.attributesOfItem(atPath: dmg.path)[.size] as! Int)}"#)
    }

    func say(_ version: String, _ more: String = "") throws {
        try "{\"name\":\"changehop\",\"version\":\"\(version)\"\(more.isEmpty ? "" : ",")\(more)}".write(to: root.appending(path: "latest"), atomically: true, encoding: .utf8)
    }

    func updater() -> AppUpdater {
        let root = root
        return AppUpdater(app: app, id: Self.id, version: "0.8.0", feed: root.appending(path: "latest")) { root.appending(path: "changehop-\($0).dmg") }
    }

    var version: String? { (NSDictionary(contentsOf: app.appending(path: "Contents/Info.plist")))?["CFBundleShortVersionString"] as? String }
    var beside: [String] { (try? FileManager.default.contentsOfDirectory(atPath: root.appending(path: "Apps").path)) ?? [] }
}

@MainActor private final class PretendUpdates: Updates {
    let version = "0.8.0"
    var newest: Release? = Release(version: "0.8.1", sha256: "", bytes: 1)
    var looks = 0, installs = 0, restarts = 0
    var trouble: (any Error)?
    func latest() async throws -> Release? {
        looks += 1
        if let trouble { throw trouble }
        return newest
    }
    func check() throws {}
    func install(_ release: Release, core: @escaping @Sendable () async throws -> Void) async throws {
        installs += 1
        if let trouble { throw trouble }
        try await core()
    }
    func restart() throws { restarts += 1 }
}

/// The app updates itself (SPEC.md, "The Mac app updates itself").
@MainActor
@Suite(.serialized) struct UpdateTests {
    @Test func oneInstallPutsTheNewAppInThePlaceOfTheOld() async throws {
        let shelf = try Shelf()
        try shelf.publish("0.8.1")
        let updater = shelf.updater()
        let release = try #require(await updater.latest())
        #expect(release.version == "0.8.1")
        try await confirmation { core in try await updater.install(release) { core() } }
        #expect(shelf.version == "0.8.1" && shelf.beside == ["changehop.app"])
        #expect(Tool.run("/usr/bin/codesign", ["--verify", "--strict", shelf.app.path], limit: 30)?.status == 0)
    }

    @Test func onlyANewerVersionWithItsDiskImageCounts() async throws {
        let shelf = try Shelf()
        let updater = shelf.updater()
        await #expect(throws: Trouble.self) { try await updater.latest() }
        let good = #""sha256":"\#(String(repeating: "a", count: 64))","bytes":10"#
        for (version, more) in [("0.8.0", #""macApp":{"version":"0.8.0",\#(good)}"#), ("0.7.9", #""macApp":{"version":"0.7.9",\#(good)}"#), ("0.9.0", ""), ("0.9.0", #""macApp":{"version":"0.8.1",\#(good)}"#), ("0.9.0-beta.1", #""macApp":{"version":"0.9.0-beta.1",\#(good)}"#), ("../../x", #""macApp":{"version":"../../x",\#(good)}"#), ("0.9.0", #""macApp":{"version":"0.9.0","sha256":"short","bytes":10}"#), ("0.9.0", #""macApp":{"version":"0.9.0",\#(good)}"#)] {
            try shelf.say(version, more)
            // The last one is all right, but its image is not there yet.
            #expect(try await updater.latest() == nil, "\(version) \(more)")
        }
        try Data("x".utf8).write(to: shelf.root.appending(path: "changehop-0.9.0.dmg"))
        #expect(try await updater.latest()?.version == "0.9.0")
    }

    @Test(arguments: ["checksum", "size", "identifier", "version", "signature", "macOS", "changehop"])
    func whateverIsWrongTheOldAppStays(_ what: String) async throws {
        let shelf = try Shelf()
        switch what {
        case "checksum": try shelf.publish("0.8.1", sha: String(repeating: "a", count: 64))
        case "size": try shelf.publish("0.8.1", bytes: 12)
        case "identifier": try shelf.publish("0.8.1", id: "somebody.else")
        case "version": try shelf.publish("0.8.1", inside: "0.7.0")
        case "signature": try shelf.publish("0.8.1", breaking: true)
        case "macOS": try shelf.publish("0.8.1", macOS: "99.0")
        default: try shelf.publish("0.8.1")
        }
        let updater = shelf.updater()
        let release = try #require(await updater.latest())
        await #expect { try await updater.install(release) { if what == "changehop" { throw Trouble(problem: "npm could not be reached.", next: "Nothing was changed.") } else { Issue.record("changehop was installed for a wrong app") } } } throws: { ($0 as? Trouble)?.next.contains("Nothing was changed.") == true }
        #expect(shelf.version == "0.8.0" && shelf.beside == ["changehop.app"])
    }

    @Test func saysWhenItCannotBeReplacedWhereItIs() throws {
        let shelf = try Shelf()
        try shelf.updater().check()
        try FileManager.default.setAttributes([.posixPermissions: 0o555], ofItemAtPath: shelf.root.appending(path: "Apps").path)
        #expect(throws: Trouble.self) { try shelf.updater().check() }
        for path in ["/Volumes/changehop 0.8.0/changehop.app", "/private/var/folders/x/AppTranslocation/1/d/changehop.app"] {
            #expect(throws: Trouble.self) { try AppUpdater(app: URL(fileURLWithPath: path), id: "x", version: "0.8.0").check() }
        }
    }

    // MARK: The button

    private func store(_ desk: Desk, _ updates: PretendUpdates) -> Store {
        Store(signer: MemorySigner(), defaults: desk.defaults, updates: updates) { try CoreProcess(CorePlace(node: Desk.node, program: Desk.program), environment: desk.environment) }
    }

    @Test func thePersonPressesOnceAndIsToldAfterwards() async throws {
        let desk = try Desk(), updates = PretendUpdates()
        let store = store(desk, updates)
        await store.open()
        await store.lookForUpdate()
        #expect(store.update == .available(updates.newest!) && updates.installs == 0)
        #expect(await store.installUpdate())
        #expect(updates.installs == 1 && updates.restarts == 1 && store.update == .working(updates.newest!, .restarting))
        store.close()

        // The new one says so once.
        desk.defaults.set("0.8.0", forKey: Store.updatedKey)
        for says in [true, false] {
            let next = self.store(desk, updates)
            await next.open()
            #expect(next.said?.contains("0.8.0") == (says ? true : nil))
            next.close()
        }
    }

    @Test func itLooksOnlyWhenItMayAndAnswersWhenAsked() async throws {
        let desk = try Desk(), updates = PretendUpdates()
        updates.newest = nil
        let store = store(desk, updates)
        await store.lookForUpdate()
        #expect(updates.looks == 1 && store.update == .none && store.said == nil)
        store.looksForUpdates = false
        await store.lookForUpdate()
        #expect(updates.looks == 1 && self.store(desk, updates).looksForUpdates == false)
        await store.lookForUpdate(asked: true)
        #expect(updates.looks == 2 && store.said?.contains("0.8.0") == true)
        // Without a connection, only somebody who asked hears of it.
        updates.trouble = Trouble(problem: "no", next: "x")
        store.trouble = nil
        await store.lookForUpdate(asked: true)
        #expect(store.trouble?.problem == "no")
    }

    @Test func aFailureOffersItAgain() async throws {
        let desk = try Desk(), updates = PretendUpdates()
        let store = store(desk, updates)
        await store.open()
        await store.lookForUpdate()
        updates.trouble = Trouble(problem: "The download is not the file that was published.", next: "x")
        #expect(await !store.installUpdate())
        #expect(store.update == .available(updates.newest!) && store.trouble?.problem.contains("not the file") == true && updates.restarts == 0)
        // macOS may say no: the checked image is opened instead.
        var opened: URL?
        store.openImage = { opened = $0 }
        updates.trouble = Refused(image: URL(fileURLWithPath: "/x.dmg"))
        #expect(await !store.installUpdate())
        #expect(opened?.path == "/x.dmg" && store.trouble?.next.contains("Applications") == true && updates.restarts == 0)
        store.close()
    }

    @Test func notWhileAnAgentWorks() async throws {
        let desk = try Desk(), updates = PretendUpdates()
        let shop = try desk.project("shop", "job")
        let store = store(desk, updates)
        await store.open()
        await store.choose(project: shop)
        await store.unlock()
        try #require(store.job?.isGoing == true)
        await store.lookForUpdate()
        #expect(await !store.installUpdate())
        #expect(updates.installs == 0 && store.trouble?.problem == "Your agents are working on something.")
        store.close()
    }

    @Test func onlyTheAppsOwnChangehopIsUpdated() async throws {
        let desk = try Desk()
        let home = desk.root.appending(path: "home")
        let own = home.appending(path: "Library/Application Support/changehop/core/node_modules/changehop")
        try FileManager.default.createDirectory(at: own.appending(path: "bin"), withIntermediateDirectories: true)
        try #"{"name":"changehop","version":"0.8.0","type":"module"}"#.write(to: own.appending(path: "package.json"), atomically: true, encoding: .utf8)
        try "console.log('0.8.0')".write(to: own.appending(path: "bin/changehop.js"), atomically: true, encoding: .utf8)
        // A Node of its own, with an npm beside it that leaves a mark.
        let bin = desk.root.appending(path: "node/bin")
        try FileManager.default.createDirectory(at: bin, withIntermediateDirectories: true)
        try FileManager.default.createSymbolicLink(at: bin.appending(path: "node"), withDestinationURL: Desk.node)
        let mark = desk.root.appending(path: "asked")
        try """
        #!/bin/sh
        echo "$2" > "\(mark.path)"
        while [ $# -gt 0 ]; do [ "$1" = --prefix ] && to=$2; shift; done
        mkdir -p "$to/node_modules/changehop/bin" && echo '{"name":"changehop","version":"0.8.1","type":"module"}' > "$to/node_modules/changehop/package.json" && echo "console.log('0.8.1')" > "$to/node_modules/changehop/bin/changehop.js"
        """.write(to: bin.appending(path: "npm"), atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: bin.appending(path: "npm").path)
        desk.defaults.set(bin.appending(path: "node").path, forKey: "node")

        // A repository's copy stands for the person's own: it stays as it is.
        let theirs = ThisMac(home: home, development: Desk.program.path, wanted: "0.8.0", defaults: desk.defaults, environment: desk.environment)
        try await theirs.updateCore(to: "0.8.1")
        #expect(!FileManager.default.fileExists(atPath: mark.path))

        let mac = ThisMac(home: home, development: nil, wanted: "0.8.0", defaults: desk.defaults, environment: desk.environment)
        let program = await mac.look(fresh: false).place?.program.path
        try #require(program?.hasPrefix(home.path) == true, "this Mac has a changehop of its own")
        try await mac.updateCore(to: "0.8.1")
        #expect(try String(contentsOf: mark, encoding: .utf8) == "changehop@0.8.1\n")
        #expect(Locator.coreVersion(own.path) == "0.8.1")
    }
}
