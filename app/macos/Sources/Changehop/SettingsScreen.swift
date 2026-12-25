import AppKit
import ChangehopKit
import ServiceManagement
import SwiftUI
import UserNotifications

struct SettingsScreen: View {
    @Environment(\.palette) private var palette
    @AppStorage(Appearance.key) private var dark = false
    let store: Store
    @State private var atLogin = SMAppService.mainApp.status
    @State private var allowed: UNAuthorizationStatus?
    @State private var limits = false

    var body: some View {
        ScrollView {
            HStack(alignment: .top, spacing: 22) {
                VStack(alignment: .leading, spacing: 20) {
                    general
                    notifications
                    privacy
                }
                .frame(maxWidth: .infinity)
                VStack(alignment: .leading, spacing: 20) {
                    approval
                    keyboard
                }
                .frame(maxWidth: .infinity)
            }
            .padding(EdgeInsets(top: 0, leading: 28, bottom: 28, trailing: 28))
        }
        .sheet(isPresented: $limits) { LimitsSheet().themed() }
        .task { await look() }
        // The person may come back from System Settings.
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in Task { await look() } }
    }

    private func look() async {
        atLogin = SMAppService.mainApp.status
        allowed = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
        await store.checkNotices()
    }

    private func group(_ title: String, @ViewBuilder _ rows: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 9) {
            SectionLabel(title)
            VStack(spacing: 0, content: rows).card()
        }
    }

    private func row(_ title: String, _ note: String? = nil, first: Bool = false, @ViewBuilder _ end: () -> some View) -> some View {
        VStack(spacing: 0) {
            if !first { Rectangle().fill(palette.line).frame(height: 1) }
            HStack(spacing: 14) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).fontWeight(.semibold)
                    if let note { Text(note).font(.system(size: 12)).foregroundStyle(palette.ink2).fixedSize(horizontal: false, vertical: true) }
                }
                Spacer(minLength: 0)
                end()
            }
            .padding(EdgeInsets(top: 12, leading: 16, bottom: 12, trailing: 16))
        }
    }

    private func toggle(_ name: String, _ on: Bool, _ set: @escaping (Bool) -> Void) -> some View {
        Toggle(name, isOn: Binding { on } set: { set($0) }).labelsHidden().toggleStyle(.switch).controlSize(.small).accessibilityLabel(name)
    }

    private var general: some View {
        group("This app") {
            row("Open at login", atLogin == .requiresApproval ? "macOS wants your OK in System Settings > General > Login Items." : nil, first: true) {
                if atLogin == .requiresApproval { Button("Open") { SMAppService.openSystemSettingsLoginItems() }.buttonStyle(SoftButton(height: 28)) }
                toggle("Open at login", atLogin == .enabled || atLogin == .requiresApproval) { on in
                    do {
                        if on { try SMAppService.mainApp.register() } else { try SMAppService.mainApp.unregister() }
                    } catch {
                        store.trouble = Trouble(problem: "macOS did not change it: \(error.localizedDescription)", next: "Move changehop to your Applications folder and try again, or add it in System Settings > General > Login Items.")
                    }
                    atLogin = SMAppService.mainApp.status
                }
            }
            row("Appearance") { Segments(selection: dark, options: [(false, "Light"), (true, "Dark")]) { dark = $0 } }
        }
    }

    private var hereTitle: String { store.project.map { " in \($0.name)" } ?? "" }

    @ViewBuilder private var notifications: some View {
        group("Notifications\(hereTitle)") {
            switch allowed {
            case .denied?:
                row("macOS does not let changehop show them", "changehop shows them itself, under the name Script Editor. A click on those opens nothing.", first: true) {
                    Button("Open System Settings") { NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.Notifications-Settings.extension")!) }.buttonStyle(SoftButton(height: 28))
                }
            case .notDetermined?:
                row("macOS has not asked you yet", "Until you allow it, changehop shows them itself.", first: true) {
                    Button("Allow\u{2026}") { Task { await store.askForNotices(); await look() } }.buttonStyle(SoftButton(height: 28))
                }
            default: EmptyView()
            }
            let first = allowed != .denied && allowed != .notDetermined
            if let s = store.settings {
                row("A change is waiting", first: first) { toggle("A change is waiting", s.notifications.waiting) { on in Task { await store.set(notify: "waiting", on: on) } } }
                row("A run finished", "When one fails or needs you, changehop always tells you.") { toggle("A run finished", s.notifications.runs) { on in Task { await store.set(notify: "runs", on: on) } } }
                if let on = s.notifications.receipts {
                    row("An agent says it is done, and something is wrong", "A command of yours failed, or a file changed that nothing you asked points to.") { toggle("An agent says it is done, and something is wrong", on) { on in Task { await store.set(notify: "receipts", on: on) } } }
                }
                row("An update is not picked up", "After one hour, while this app is open.") { toggle("An update is not picked up", s.notifications.late) { on in Task { await store.set(notify: "late", on: on) } } }
            } else {
                row("Add or open a project to choose", first: first) { EmptyView() }
            }
        }
        .disabled(store.isLocked && store.project != nil && allowed == .authorized)
        if store.isLocked, store.project != nil { UnlockCard(store: store) }
    }

    @ViewBuilder private var privacy: some View {
        if let s = store.settings {
            group("Privacy\(hereTitle)") {
                row("Save what I ask my agents", "Needed for Asked and done. It stays on this Mac, and secrets are taken out.", first: true) {
                    toggle("Save what I ask my agents", s.capture) { on in Task { await store.set(capture: on) } }
                }
                if let on = s.receipts {
                    row("Check when an agent says it is done", "changehop compares the files and runs the commands you allowed in Setup.") { toggle("Check when an agent says it is done", on) { on in Task { await store.set(receipts: on) } } }
                }
            }
            .disabled(store.isLocked)
        }
    }

    private var approval: some View {
        group("Approval\(hereTitle)") {
            row("Touch ID or Mac password", "Each time you approve, reject, hand off, change the story or go automatic.", first: true) { Tag(store.needsPairing ? "Not turned on here" : "On", store.needsPairing ? .gray : .green) }
            if let s = store.settings {
                row("Approval passphrase", s.passphrase ? "Set. An approval counts only with it. Automatic mode cannot be on." : "Optional. With one, editing changehop's database is not enough to forge an approval.") {
                    if s.passphrase { Button("Turn off\u{2026}") { Task { await store.askPassphraseOff() } }.buttonStyle(SoftButton(height: 28)) }
                    Button(s.passphrase ? "Change\u{2026}" : "Set\u{2026}") { Task { await store.askPassphrase() } }.buttonStyle(SoftButton(height: 28))
                }
                .disabled(store.isLocked || store.isAsking)
            }
            row("What approval cannot protect against") { Button("Read") { limits = true }.buttonStyle(SoftButton(height: 28)) }
        }
    }

    private static let keys = [("Home, Changes, Handoff", "⌘1  ⌘2  ⌘3"), ("Asked, Story, Mode", "⌘4  ⌘5  ⌘6"), ("Previous and next", "⌘[  ⌘]"), ("Approve", "⌘↩"), ("Reject", "⌘⌫"), ("Search the story", "⌘F"), ("Add a project", "⌘O"), ("Stop all runs", "⌘."), ("Settings", "⌘,")]

    private var keyboard: some View {
        group("Keyboard") {
            ForEach(Array(Self.keys.enumerated()), id: \.offset) { i, k in
                row(k.0, first: i == 0) { Text(k.1).font(.system(size: 12.5, design: .monospaced)).foregroundStyle(palette.ink2) }.accessibilityElement(children: .combine)
            }
        }
    }
}

/// The same limits as in docs/REFERENCE.md.
struct LimitsSheet: View {
    @Environment(\.palette) private var palette
    @Environment(\.dismiss) private var dismiss

    private static let limits = [
        ("A hostile program that runs as you", "It can change changehop itself, or its database. A passphrase makes editing the database useless, but does not stop a changed changehop."),
        ("A program that pairs before you do", "The first pairing in a project is trusted. You get a notification when it happens."),
        ("A prompt you did not ask for", "Another program can make macOS ask for your fingerprint. Cancel any prompt that does not follow something you just did here."),
        ("Approving without reading", "Your fingerprint proves that it was you, not that the change is good. Anyone who knows your Mac password can use it too."),
        ("What your agents may do by themselves", "Their own accounts and permissions are outside changehop."),
    ]

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("What approval cannot protect against").font(.system(size: 21, weight: .bold)).accessibilityAddTraits(.isHeader)
            Text("Approval guards against mistakes and over-eager agents. It is not a wall against a program that wants to harm you.").foregroundStyle(palette.ink2)
            ForEach(Self.limits, id: \.0) { title, text in
                VStack(alignment: .leading, spacing: 3) {
                    Text(title).fontWeight(.semibold)
                    Text(text).foregroundStyle(palette.ink2)
                }
            }
            HStack {
                Spacer()
                Button("Close") { dismiss() }.buttonStyle(SoftButton(kind: .main, height: 36)).keyboardShortcut(.defaultAction)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .textSelection(.enabled)
        .padding(24)
        .frame(width: 520)
        .background(palette.sheet)
    }
}
