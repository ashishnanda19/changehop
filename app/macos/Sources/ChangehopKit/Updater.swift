import CryptoKit
import Foundation

/// A newer version of the app, with what its disk image must be.
public struct Release: Equatable, Sendable {
    public let version: String
    let sha256: String
    let bytes: Int
}

public enum UpdateStep: Sendable { case downloading, installing, restarting }

/// Where newer versions come from. A stand-in in tests.
@MainActor
public protocol Updates: AnyObject {
    var version: String { get }
    /// Nil when there is nothing newer.
    func latest() async throws -> Release?
    /// Throws when this app cannot be replaced where it is.
    func check() throws
    /// Returns when the new app is in the place of this one. `core` gets the changehop that belongs to it.
    func install(_ release: Release, core: @escaping @Sendable () async throws -> Void) async throws
    /// Open the new one once this one has quit.
    func restart() throws
}

/// The app replaces itself with the newest release. npm says what that is, GitHub has the file (SPEC.md, "The Mac app updates itself").
public final class AppUpdater: Updates {
    static let feed = URL(string: "https://registry.npmjs.org/changehop/latest")!
    nonisolated static func image(_ version: String) -> URL { URL(string: "https://github.com/ashishnanda19/changehop/releases/download/v\(version)/changehop-\(version).dmg")! }

    public let version: String
    let app: URL
    let id: String
    private let feed: URL
    private let image: @Sendable (String) -> URL
    private static let largest = 200_000_000

    /// `app` is the bundle that runs.
    public convenience init(app: URL, id: String, version: String) { self.init(app: app, id: id, version: version, feed: Self.feed, image: { Self.image($0) }) }

    /// Other places than the real ones: for tests.
    public init(app: URL, id: String, version: String, feed: URL, image: @escaping @Sendable (String) -> URL) {
        (self.app, self.id, self.version, self.feed, self.image) = (app, id, version, feed, image)
    }

    /// No cookies, nothing kept, and no name of the app or the Mac.
    private static func session() -> URLSession {
        let c = URLSessionConfiguration.ephemeral
        c.timeoutIntervalForRequest = 30
        c.timeoutIntervalForResource = 600
        c.httpAdditionalHeaders = ["User-Agent": "changehop", "Accept-Language": "en"]
        return URLSession(configuration: c)
    }

    private static let unreachable = Trouble(problem: "The new version could not be reached.", next: "Check the internet connection, then try again. Nothing was changed.")

    public func latest() async throws -> Release? {
        struct Answer: Decodable {
            struct App: Decodable { let version: String, sha256: String, bytes: Int }
            let version: String
            let macApp: App?
        }
        let session = Self.session()
        defer { session.finishTasksAndInvalidate() }
        guard let (data, answer) = try? await session.data(from: feed), Self.isFine(answer) else { throw Self.unreachable }
        // A release without a disk image, or whose checksum is of an older one, is nothing for the app.
        guard let found = try? JSONDecoder().decode(Answer.self, from: data), let its = found.macApp, its.version == found.version,
              found.version.wholeMatch(of: /\d{1,4}\.\d{1,4}\.\d{1,4}/) != nil, its.sha256.wholeMatch(of: /[0-9a-f]{64}/) != nil, (1...Self.largest).contains(its.bytes),
              !Locator.version(version, atLeast: found.version) else { return nil }
        // npm can have it before GitHub does.
        var ask = URLRequest(url: image(found.version))
        ask.httpMethod = "HEAD"
        guard let (_, there) = try? await session.data(for: ask), Self.isFine(there) else { return nil }
        return Release(version: found.version, sha256: its.sha256, bytes: its.bytes)
    }

    private nonisolated static func isFine(_ answer: URLResponse) -> Bool { answer.url?.isFileURL == true || (answer as? HTTPURLResponse)?.statusCode == 200 }

    public func check() throws {
        let path = app.path
        guard !path.contains("/AppTranslocation/"), !path.hasPrefix("/Volumes/"), app.pathExtension == "app" else {
            throw Trouble(problem: "changehop does not run from your Applications folder.", next: "Drag it there, open it again, then update.")
        }
        guard FileManager.default.isWritableFile(atPath: app.deletingLastPathComponent().path) else {
            throw Trouble(problem: "changehop may not change the folder it is in.", next: "Ask someone who may manage this Mac, or move changehop to a folder of your own.")
        }
    }

    public func install(_ release: Release, core: @escaping @Sendable () async throws -> Void) async throws {
        try check()
        try await Replacement(app: app, id: id, release: release).run(from: image(release.version), session: Self.session(), core: core)
    }

    public func restart() throws {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/bin/sh")
        // At most a minute, so that it never stays behind.
        // `-n`: this one, also when a copy from another folder is running.
        p.arguments = ["-c", "n=0; while kill -0 \"$0\" 2>/dev/null && [ $n -lt 300 ]; do sleep 0.2; n=$((n+1)); done; exec /usr/bin/open -n \"$1\"", "\(ProcessInfo.processInfo.processIdentifier)", app.path]
        p.standardInput = FileHandle.nullDevice
        p.standardOutput = FileHandle.nullDevice
        p.standardError = FileHandle.nullDevice
        do { try p.run() } catch { throw Trouble(problem: "The new version is there, but could not be opened.", next: "Quit changehop and open it again.") }
    }
}

/// One update, from the download to the swap. Until the swap nothing of the old app is touched.
struct Replacement: Sendable {
    let app: URL
    let id: String
    let release: Release

    @concurrent
    func run(from image: URL, session: URLSession, core: @Sendable () async throws -> Void) async throws {
        defer { session.finishTasksAndInvalidate() }
        let files = FileManager.default
        let work = files.temporaryDirectory.appending(path: "changehop-update-\(UUID().uuidString)")
        try files.createDirectory(at: work, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        defer { try? files.removeItem(at: work) }

        guard let (loaded, answer) = try? await session.download(from: image), answer.url?.isFileURL == true || (answer as? HTTPURLResponse)?.statusCode == 200 else {
            throw Trouble(problem: "The new version could not be downloaded.", next: "Check the internet connection, then try again. Nothing was changed.")
        }
        let dmg = work.appending(path: "changehop-\(release.version).dmg")
        try files.moveItem(at: loaded, to: dmg)
        guard try Self.sum(dmg) == release.sha256, try files.attributesOfItem(atPath: dmg.path)[.size] as? Int == release.bytes else {
            throw wrong("The download is not the file that was published.")
        }

        // On the disk of the old one, so that the swap is a rename.
        guard let beside = try? files.url(for: .itemReplacementDirectory, in: .userDomainMask, appropriateFor: app, create: true) else { throw wrong("There is no room for the new version.") }
        defer { try? files.removeItem(at: beside) }
        let new = beside.appending(path: "new.app"), old = beside.appending(path: "old.app")
        try unpack(dmg, to: new, work: work)
        try examine(new)
        try await core()

        do {
            try files.moveItem(at: app, to: old)
        } catch {
            throw try refused(dmg)
        }
        do {
            try files.moveItem(at: new, to: app)
        } catch {
            try files.moveItem(at: old, to: app)
            throw try refused(dmg)
        }
    }

    private func wrong(_ problem: String) -> Trouble { Trouble(problem: problem, next: "Try again later. Nothing was changed.") }

    /// macOS did not let the app change itself: the checked disk image is for the person to drag, as before.
    private func refused(_ dmg: URL) throws -> Refused {
        let kept = FileManager.default.temporaryDirectory.appending(path: "changehop-\(release.version)-\(UUID().uuidString.prefix(8)).dmg")
        try FileManager.default.copyItem(at: dmg, to: kept)
        return Refused(image: kept)
    }

    private func unpack(_ dmg: URL, to new: URL, work: URL) throws {
        let disk = work.appending(path: "disk")
        try FileManager.default.createDirectory(at: disk, withIntermediateDirectories: false)
        guard Tool.run("/usr/bin/hdiutil", ["attach", "-quiet", "-readonly", "-nobrowse", "-noautoopen", "-mountpoint", disk.path, dmg.path], limit: 120)?.status == 0 else { throw wrong("The new version could not be unpacked.") }
        defer { if Tool.run("/usr/bin/hdiutil", ["detach", "-quiet", disk.path], limit: 60)?.status != 0 { _ = Tool.run("/usr/bin/hdiutil", ["detach", "-quiet", "-force", disk.path], limit: 60) } }
        guard Tool.run("/usr/bin/ditto", [disk.appending(path: "changehop.app").path, new.path], limit: 120)?.status == 0 else { throw wrong("The new version could not be unpacked.") }
    }

    private func examine(_ new: URL) throws {
        let info = (try? PropertyListSerialization.propertyList(from: Data(contentsOf: new.appending(path: "Contents/Info.plist")), format: nil)) as? [String: Any] ?? [:]
        guard info["CFBundleIdentifier"] as? String == id, info["CFBundleShortVersionString"] as? String == release.version else { throw wrong("The download is not changehop \(release.version).") }
        let needs = info["LSMinimumSystemVersion"] as? String ?? "0"
        let v = ProcessInfo.processInfo.operatingSystemVersion
        guard Locator.version("\(v.majorVersion).\(v.minorVersion).\(v.patchVersion)", atLeast: needs) else {
            throw Trouble(problem: "changehop \(release.version) needs macOS \(needs) or later.", next: "Update macOS first. Nothing was changed.")
        }
        guard Tool.run("/usr/bin/codesign", ["--verify", "--strict", "--deep", new.path], limit: 60)?.status == 0 else { throw wrong("The new version is damaged.") }
    }

    static func sum(_ file: URL) throws -> String {
        let h = try FileHandle(forReadingFrom: file)
        defer { try? h.close() }
        var hash = SHA256()
        while let part = try h.read(upToCount: 1 << 20), !part.isEmpty { hash.update(data: part) }
        return hash.finalize().map { String(format: "%02x", $0) }.joined()
    }
}

/// The old app is where it was; `image` is the new one, checked.
public struct Refused: Error {
    public let image: URL
}

// MARK: What the windows show

extension Store {
    public enum Update: Equatable, Sendable {
        case none
        case available(Release)
        case working(Release, UpdateStep)
    }

    static let looksKey = "looksForUpdates"
    static let updatedKey = "updatedTo"

    public var canUpdate: Bool { updates != nil }
    public var version: String? { updates?.version }
    public var looksForUpdates: Bool {
        get { looksNow }
        set {
            looksNow = newValue
            defaults.set(newValue, forKey: Self.looksKey)
            if newValue { Task { await lookForUpdate() } }
        }
    }

    /// `asked`: the person pressed Check now, and gets an answer in any case.
    public func lookForUpdate(asked: Bool = false) async {
        guard let updates, asked || looksForUpdates, !isLookingForUpdate else { return }
        if case .working = update { return }
        isLookingForUpdate = true
        defer { isLookingForUpdate = false }
        do {
            let found = try await updates.latest()
            if case .working = update { return }
            update = found.map { .available($0) } ?? .none
            if asked, found == nil { said = "You have the newest version, \(updates.version)." }
        } catch {
            if asked { note(error) }
        }
    }

    /// Download, check, swap. True when the app now has to quit, and the new one opens.
    public func installUpdate() async -> Bool {
        guard let updates, case .available(let release) = update else { return false }
        trouble = nil
        guard job?.isGoing != true, !projects.contains(where: { ($0.running ?? 0) > 0 }) else {
            trouble = Trouble(problem: "Your agents are working on something.", next: "Update when they are done, or press Stop all first.")
            return false
        }
        do {
            try updates.check()
            update = .working(release, .downloading)
            try await updates.install(release) { [weak self] in try await self?.updateCore(for: release) }
        } catch let refused as Refused {
            update = .available(release)
            // Its changehop may be the new one already.
            await open()
            trouble = Trouble(problem: "macOS did not let changehop replace itself.", next: "The new version is open in Finder: quit changehop, then drag it to Applications.")
            openImage?(refused.image)
            return false
        } catch {
            update = .available(release)
            trouble = error as? Trouble ?? Trouble(problem: error.localizedDescription, next: "Try again later.")
            return false
        }
        // From here on the new one is in place, whatever happens.
        update = .working(release, .restarting)
        defaults.set(release.version, forKey: Self.updatedKey)
        do {
            try updates.restart()
            return true
        } catch {
            update = .none
            trouble = error as? Trouble
            return false
        }
    }

    private func updateCore(for release: Release) async throws {
        update = .working(release, .installing)
        try await machine?.updateCore(to: release.version)
    }

    /// Once, after an update.
    func sayUpdated() {
        guard let updates, defaults.string(forKey: Self.updatedKey) == updates.version else { return }
        defaults.removeObject(forKey: Self.updatedKey)
        let older = hello.map { !Locator.version($0.core, atLeast: updates.version) } ?? false
        said = "changehop is now \(updates.version)." + (older ? " Your terminal has its own, older one: `npm install -g changehop@latest`" : " Restart your agents, so that they use it too.")
    }
}
