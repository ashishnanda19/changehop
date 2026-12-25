import Foundation

/// Something changehop wants the person to see now. It never approves or rejects anything: a click only opens a screen.
public struct Notice: Decodable, Sendable {
    /// Where a click on it leads.
    public struct Place: Equatable, Sendable {
        public let project: String
        public let change: String?
        public let run: String?
        public let receipt: Int?

        public init(project: String, change: String?, run: String?, receipt: Int? = nil) {
            (self.project, self.change, self.run, self.receipt) = (project, change, run, receipt)
        }
    }

    public let project: String
    public let id: Int
    public let title: String
    public let body: String
    /// All nil while changehop is locked.
    public let change: String?
    public let run: String?
    public let receipt: Int?

    public var place: Place { Place(project: project, change: change, run: run, receipt: receipt) }
}

/// macOS's notifications, or a stand-in for tests.
@MainActor
public protocol Notices: AnyObject {
    func mayShow() async -> Bool
    /// Lets macOS ask the person, the first time only.
    func ask() async
    /// Whether macOS took it.
    func show(_ notice: Notice) async -> Bool
}

extension Store {
    /// Tell the core who shows notifications: the app, or changehop itself as without the app.
    public func checkNotices() async {
        guard let core, let notices else { return }
        let on = await notices.mayShow()
        let _: Nothing? = try? await core.call("notifications.ready", ["on": on])
    }

    /// Lets macOS ask, if it has not yet. Waits for the person.
    public func askForNotices() async {
        await notices?.ask()
        await checkNotices()
    }

    func received(_ notice: Notice) async {
        let shown = await notices?.show(notice) ?? false
        // If macOS did not take it, changehop shows it after all.
        let _: Nothing? = try? await core?.call("notice.done", project: notice.project, ["id": notice.id, "shown": shown])
        if !shown { await checkNotices() }
    }

    /// The person clicked a notification. It may be what started the app.
    public func open(_ place: Notice.Place) async {
        guard phase == .ready else {
            openLater = place
            return
        }
        openLater = nil
        opened += 1
        guard projects.contains(where: { $0.path == place.project }) else { return await show(.projects) }
        await choose(project: place.project)
        if let run = place.run {
            await show(.mode)
            if !isLocked { await show(run: run) }
        } else if let change = place.change {
            await show(change: change)
        } else if let receipt = place.receipt {
            await show(.asked)
            show(receipt: receipt)
        } else {
            await show(.home)
        }
    }
}
