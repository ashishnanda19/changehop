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
            CommandGroup(replacing: .newItem) {}
            CommandGroup(before: .sidebar) {
                Button("Home") { Task { await store.show(.home) } }.keyboardShortcut("1")
                Button("Changes") { Task { await store.show(.changes) } }.keyboardShortcut("2")
                Divider()
                Button("Previous Change") { Task { await store.step(-1) } }.keyboardShortcut("[").disabled(!store.canStep(-1))
                Button("Next Change") { Task { await store.step(1) } }.keyboardShortcut("]").disabled(!store.canStep(1))
                Divider()
                Toggle("Dark", isOn: $dark)
                Divider()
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
        store = Store(signer: signer) {
            let locator = Locator(development: Bundle.main.object(forInfoDictionaryKey: "ChangehopDevelopmentCore") as? String)
            // Asking each Node for its version takes a moment: not on the main thread.
            let place = try await Task.detached { try locator.find() }.value
            return try CoreProcess(place, environment: environment)
        }
        super.init()
    }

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
            if ProcessInfo.processInfo.environment["CHANGEHOP_APP_TEST_PAGE"] == "hidden" { NSApp.hide(nil) }
            if ProcessInfo.processInfo.environment["CHANGEHOP_APP_TEST_PAGE"] == "popover" {
                // A picture of the menu bar's popover, which a script cannot open.
                let window = NSWindow(contentViewController: NSHostingController(rootView: Popover(store: store).themed()))
                window.title = "popover"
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
