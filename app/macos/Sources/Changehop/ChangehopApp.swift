import AppKit
import ChangehopKit
import SwiftUI

@main
struct ChangehopApp: App {
    @NSApplicationDelegateAdaptor private var delegate: Delegate
    @AppStorage(Appearance.key) private var dark = Appearance.first

    var body: some Scene {
        let store = delegate.store
        Window("changehop", id: "main") {
            MainWindow(store: store).themed()
        }
        .windowStyle(.hiddenTitleBar)
        .defaultSize(width: 1120, height: 760)
        .commands {
            CommandGroup(replacing: .newItem) {
                Button("New Job\u{2026}") { Task { await store.startDrafting() } }.keyboardShortcut("n").disabled(!store.canStartJob)
                Button("Add Project\u{2026}") { Task { await addProject(to: store) } }.keyboardShortcut("o").disabled(store.phase != .ready)
            }
            CommandGroup(after: .appInfo) {
                if store.canUpdate { Button("Check for Updates\u{2026}") { Task { await store.lookForUpdate(asked: true) } }.disabled(store.isLookingForUpdate) }
            }
            CommandGroup(replacing: .appSettings) {
                Button("Settings\u{2026}") { Task { await store.show(.settings) } }.keyboardShortcut(",")
            }
            CommandGroup(replacing: .textEditing) {
                Button("Search Memory") { Task { await store.searchMemory() } }.keyboardShortcut("f").disabled(store.phase != .ready)
            }
            CommandGroup(before: .sidebar) {
                Button("Home") { Task { await store.show(.home) } }.keyboardShortcut("1")
                Button("Changes") { Task { await store.show(.changes) } }.keyboardShortcut("2")
                Button("Requests") { Task { await store.show(.asked) } }.keyboardShortcut("3")
                Button("Memory") { Task { await store.show(.memory) } }.keyboardShortcut("4")
                Button("Hand Off") { Task { await store.show(.handoff) } }.keyboardShortcut("5")
                Button("Mode") { Task { await store.show(.mode) } }
                Button("Setup") { Task { await store.show(.setup) } }
                Button("Projects") { Task { await store.show(.projects) } }
                Divider()
                Button("Previous") { Task { await store.step(-1) } }.keyboardShortcut("[").disabled(!store.canStep(-1))
                Button("Next") { Task { await store.step(1) } }.keyboardShortcut("]").disabled(!store.canStep(1))
                Divider()
                Toggle("Dark", isOn: $dark)
                Divider()
            }
        }
        .commands {
            CommandMenu("Change") {
                Button("Approve\u{2026}") { Task { await store.askApprove() } }.keyboardShortcut(.return).disabled(!store.canDecide)
                Button("Reject\u{2026}") { Task { await store.reject() } }.keyboardShortcut(.delete).disabled(!store.canDecide)
                Divider()
                Button("Stop All") { Task { await store.stopAll() } }.keyboardShortcut(".")
            }
        }
        MenuBarExtra {
            Popover(store: store).themed()
        } label: {
            MenuBarLabel(store: store)
        }
        .menuBarExtraStyle(.window)
    }
}

@MainActor
final class Delegate: NSObject, NSApplicationDelegate {
    let store: Store
    private let notifier = Notifier()
    #if DEBUG
    private var popover: NSWindow?
    #endif

    override init() {
        let environment = ProcessInfo.processInfo.environment
        var signer: any Signer = EnclaveSigner()
        #if DEBUG
        // Looking at the screens without a fingerprint: this code is not in release builds.
        if environment["CHANGEHOP_APP_TEST_KEY"] == "1" { signer = MemorySigner() }
        #endif
        let info = { Bundle.main.object(forInfoDictionaryKey: $0) as? String }
        let mac = ThisMac(development: info("ChangehopDevelopmentCore"), wanted: info("CFBundleShortVersionString"), environment: environment)
        var machine: any Machine = mac
        #if DEBUG
        if let missing = environment["CHANGEHOP_APP_TEST_MISSING"] { machine = LesserMac(mac, without: missing) }
        #endif
        // A program built in the repository is not replaced by a release.
        var updates: (any Updates)?
        if info("ChangehopDevelopmentCore") == nil, let id = Bundle.main.bundleIdentifier, let version = info("CFBundleShortVersionString") { updates = AppUpdater(app: Bundle.main.bundleURL, id: id, version: version) }
        #if DEBUG
        // npm and GitHub in a folder.
        if let shelf = environment["CHANGEHOP_APP_TEST_SHELF"].map({ URL(fileURLWithPath: $0) }), let id = Bundle.main.bundleIdentifier, let version = info("CFBundleShortVersionString") {
            updates = AppUpdater(app: Bundle.main.bundleURL, id: id, version: version, feed: shelf.appending(path: "latest")) { shelf.appending(path: "changehop-\($0).dmg") }
        }
        #endif
        store = Store(signer: signer, notices: notifier, machine: machine, updates: updates) { try mac.start() }
        super.init()
        notifier.open = { [store] place in Task { await store.open(place) } }
        store.openImage = { NSWorkspace.shared.open($0) }
    }

    func applicationWillFinishLaunching(_ notification: Notification) { notifier.start() }

    func applicationDidFinishLaunching(_ notification: Notification) {
        Task {
            while !Task.isCancelled {
                await store.lookForUpdate()
                try? await Task.sleep(for: .seconds(6 * 3600))
            }
        }
        Task {
            await store.open()
            #if DEBUG
            if let size = ProcessInfo.processInfo.environment["CHANGEHOP_APP_TEST_SIZE"]?.split(separator: "x").compactMap({ Double($0) }), size.count == 2 {
                NSApp.windows.first { $0.title == "changehop" }?.setContentSize(NSSize(width: size[0], height: size[1]))
            }
            if ProcessInfo.processInfo.environment["CHANGEHOP_APP_TEST_KEY"] == "1" { await store.unlock() }
            if ProcessInfo.processInfo.environment["CHANGEHOP_APP_TEST_PAGE"] == "changes" { await store.show(.changes) }
            if ProcessInfo.processInfo.environment["CHANGEHOP_APP_TEST_PAGE"] == "code" { await store.show(.changes); await store.toggleCode() }
            if ProcessInfo.processInfo.environment["CHANGEHOP_APP_TEST_PAGE"] == "history" { await store.show(.changes); await store.show(list: .history) }
            switch ProcessInfo.processInfo.environment["CHANGEHOP_APP_TEST_PAGE"] {
            case "mode": await store.show(.mode)
            case "allow": if let step = store.job?.list.first(where: { $0.allow != nil }) { await store.askAllow(step) }
            case "newjob", "plan":
                await store.startDrafting()
                store.drafting?.draft.task = "Customers can cancel an order"
                store.drafting?.draft.steps[0].task = "Add POST /api/orders/:id/cancel with a test"
                if let able = store.drafting?.able.map(\.id) { store.drafting?.draft.add(able) }
                store.drafting?.draft.steps[1].task = "Add a Cancel button to each order"
                if ProcessInfo.processInfo.environment["CHANGEHOP_APP_TEST_PAGE"] == "plan" { await store.reviewDraft() }
            case "handoff": await store.show(.handoff)
            case "last": await store.show(.changes); await store.show(change: store.cards.last?.id)
            case "rejecting": await store.show(.changes); await store.reject()
            case "ask": await store.show(.changes); await store.askApprove()
            case "reject": await store.show(.changes); store.rejectNote = "Keep name: the phone app reads it."; await store.askReject(note: store.rejectNote); await store.confirm()
            case "approve": await store.show(.changes); await store.askApprove(); await store.confirm()
            case "automatic": await store.show(.mode); await store.askAutomatic()
            case "send": store.handoff.to = "cursor"; store.handoff.task = "Add the Pay button"; await store.show(.handoff); await store.askHandoff(); await store.confirm()
            case "report": if let run = store.runs.first { await store.show(run: run.id) }
            case "stop": await store.stopAll()
            case "asked": await store.show(.asked)
            case "memory": await store.show(.memory)
            case "projects": await store.show(.projects)
            case "setup": await store.show(.setup)
            case "settings": await store.show(.settings)
            case "add": await store.show(.projects); await store.startAdding(store.projects.first?.path ?? "/")
            case "addnew": await store.startAdding(ProcessInfo.processInfo.environment["CHANGEHOP_APP_TEST_FOLDER"] ?? "/")
            case "added": await store.startAdding(ProcessInfo.processInfo.environment["CHANGEHOP_APP_TEST_FOLDER"] ?? "/"); await store.add()
            case "touch": await store.startAdding(ProcessInfo.processInfo.environment["CHANGEHOP_APP_TEST_FOLDER"] ?? "/"); await store.add(); store.adding = nil
            case "remove": if let path = store.projectPath { await store.startRemoving(path) }
            case "passphrase": await store.show(.settings); await store.askPassphrase()
            case "update": await store.lookForUpdate(); await replaceApp(store)
            default: break
            }
            if ProcessInfo.processInfo.environment["CHANGEHOP_APP_TEST_PAGE"] == "hidden" { NSApp.hide(nil) }
            if let page = ProcessInfo.processInfo.environment["CHANGEHOP_APP_TEST_PAGE"], ["popover", "report", "add", "addnew", "added", "remove", "passphrase", "limits", "allow", "newjob", "plan"].contains(page) {
                // In a window of its own: a script cannot open the menu bar's popover, or picture a sheet on another desktop.
                let view = switch page {
                case "popover": AnyView(Popover(store: store).themed())
                case "report": AnyView(ReportSheet(store: store).themed())
                case "remove": AnyView(RemoveSheet(store: store).themed())
                case "newjob": AnyView(NewJobSheet(store: store).themed())
                case "passphrase", "allow", "plan": AnyView(AskSheet(store: store).themed())
                case "limits": AnyView(LimitsSheet().themed())
                default: AnyView(AddSheet(store: store).themed())
                }
                let window = NSWindow(contentViewController: NSHostingController(rootView: view))
                window.title = page
                window.makeKeyAndOrderFront(nil)
                popover = window
            }
            #endif
        }
    }

    /// It lives in the menu bar.
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }
    func applicationWillTerminate(_ notification: Notification) { store.close() }
}

#if DEBUG
/// To look at the first steps on a Mac that has everything: `node,git,changehop`, or `node:20.1.0` for an old one.
@MainActor private final class LesserMac: Machine {
    private let mac: ThisMac
    private var parts: [String: Found.Part] = [:]

    init(_ mac: ThisMac, without missing: String) {
        self.mac = mac
        for part in missing.split(separator: ",") {
            let p = part.split(separator: ":").map(String.init)
            parts[p[0]] = p.count > 1 ? .old(p[1]) : .missing
        }
    }

    func look(fresh: Bool) async -> Found {
        var found = await mac.look(fresh: fresh)
        if let p = parts["node"] { found.node = p }
        if let p = parts["git"] { found.git = p }
        if let p = parts["changehop"] { found.changehop = p }
        if !parts.isEmpty { found.place = nil }
        return found
    }

    func choose(node: String) async throws { try await mac.choose(node: node) }
    func startGitInstaller() throws { parts["git"] = nil }
    func updateCore(to version: String) async throws { try await mac.updateCore(to: version) }
    func installCore() async throws {
        try await Task.sleep(for: .seconds(4))
        throw Trouble(problem: "npm does not have changehop 0.3.0.", next: "It may not be published yet. Try again later. Nothing was changed.")
    }
}
#endif
