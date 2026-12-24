import AppKit
import ChangehopKit
import SwiftUI

@main
struct ChangehopApp: App {
    @NSApplicationDelegateAdaptor private var delegate: Delegate
    @AppStorage(Appearance.key) private var dark = false

    var body: some Scene {
        let store = delegate.store
        Window("changehop", id: "main") {
            MainWindow(store: store).themed()
        }
        .windowStyle(.hiddenTitleBar)
        .defaultSize(width: 1200, height: 790)
        .commands {
            CommandGroup(replacing: .newItem) {
                Button("Add Project\u{2026}") { Task { await addProject(to: store) } }.keyboardShortcut("o").disabled(store.phase != .ready)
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
                Button("Handoff") { Task { await store.show(.handoff) } }.keyboardShortcut("3")
                Button("Asked and Done") { Task { await store.show(.asked) } }.keyboardShortcut("4")
                Button("Memory") { Task { await store.show(.memory) } }.keyboardShortcut("5")
                Button("Mode") { Task { await store.show(.mode) } }.keyboardShortcut("6")
                Button("Projects") { Task { await store.show(.projects) } }
                Button("Setup") { Task { await store.show(.setup) } }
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
                Button("Reject\u{2026}") { Task { await store.askReject(note: store.rejectNote) } }.keyboardShortcut(.delete).disabled(!store.canDecide)
                Divider()
                Button("Stop All Runs") { Task { await store.stopAll() } }.keyboardShortcut(".")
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
        store = Store(signer: signer, notices: notifier) {
            let locator = Locator(development: Bundle.main.object(forInfoDictionaryKey: "ChangehopDevelopmentCore") as? String)
            // Asking each Node for its version, and the shell for its PATH, takes a moment: not on the main thread.
            async let shell = Task.detached { ShellPath.ask() }.value
            let place = try await Task.detached { try locator.find() }.value
            return try CoreProcess(place, environment: ShellPath.environment(environment, with: await shell, node: place.node))
        }
        super.init()
        notifier.open = { [store] place in Task { await store.open(place) } }
    }

    func applicationWillFinishLaunching(_ notification: Notification) { notifier.start() }

    func applicationDidFinishLaunching(_ notification: Notification) {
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
            case "handoff": await store.show(.handoff)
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
            case "remove": if let path = store.projectPath { await store.startRemoving(path) }
            case "passphrase": await store.show(.settings); await store.askPassphrase()
            default: break
            }
            if ProcessInfo.processInfo.environment["CHANGEHOP_APP_TEST_PAGE"] == "hidden" { NSApp.hide(nil) }
            if let page = ProcessInfo.processInfo.environment["CHANGEHOP_APP_TEST_PAGE"], ["popover", "report", "add", "addnew", "added", "remove", "passphrase", "limits"].contains(page) {
                // In a window of its own: a script cannot open the menu bar's popover, or picture a sheet on another desktop.
                let view = switch page {
                case "popover": AnyView(Popover(store: store).themed())
                case "report": AnyView(ReportSheet(store: store).themed())
                case "remove": AnyView(RemoveSheet(store: store).themed())
                case "passphrase": AnyView(AskSheet(store: store).themed())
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
