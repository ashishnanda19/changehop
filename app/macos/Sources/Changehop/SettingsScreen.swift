import AppKit
import ChangehopKit
import ServiceManagement
import SwiftUI
import UserNotifications

/// Four tabs: General, Mode, Setup and Projects.
struct SettingsScreen: View {
    let store: Store

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            ScreenHead(title: "Settings") {
                if store.page == .projects { Button { Task { await addProject(to: store) } } label: { Label("Add a project", systemImage: "plus") }.buttonStyle(SoftButton()) }
                Segments(selection: store.page, options: [(.settings, "General"), (.mode, "Mode"), (.setup, "Setup"), (.projects, "Projects")]) { page in Task { await store.show(page) } }
            }
            ScrollView {
                Group {
                    switch store.page {
                    case .projects: ProjectsPart(store: store)
                    case .mode where store.project != nil: ModePart(store: store)
                    case .setup where store.project != nil: SetupPart(store: store)
                    case .settings: GeneralPart(store: store)
                    default: ProjectsPart(store: store)
                    }
                }
                .padding(.bottom, 26)
            }
            .scrollBounceBehavior(.basedOnSize)
            .scrollClipDisabled()
        }
    }
}

private struct GeneralPart: View {
    @Environment(\.palette) private var palette
    @AppStorage(Appearance.key) private var dark = Appearance.first
    let store: Store
    @State private var atLogin = SMAppService.mainApp.status
    @State private var allowed: UNAuthorizationStatus?
    @State private var limits = false

    var body: some View {
        HStack(alignment: .top, spacing: 18) {
            VStack(alignment: .leading, spacing: 18) {
                general
                notifications
            }
            .frame(maxWidth: .infinity)
            VStack(alignment: .leading, spacing: 18) {
                approval
                privacy
            }
            .frame(maxWidth: .infinity)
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
            VStack(spacing: 0, content: rows).pane()
        }
    }

    private func row(_ title: String, _ note: String? = nil, first: Bool = false, @ViewBuilder _ end: () -> some View) -> some View {
        VStack(spacing: 0) {
            if !first { Line().padding(.horizontal, 16) }
            HStack(spacing: 14) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).fontWeight(.medium)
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
            row("Open at login", atLogin == .requiresApproval ? "Allow it in System Settings > General > Login Items." : nil, first: true) {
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
            if store.canUpdate {
                row("Version \(store.version ?? "")") {
                    if store.update == .none { Button("Check now") { Task { await store.lookForUpdate(asked: true) } }.buttonStyle(SoftButton(height: 28)).disabled(store.isLookingForUpdate) } else { UpdateButton(store: store) }
                }
                row("Look for new versions", "Asks npm. Nothing about you is sent.") { toggle("Look for new versions", store.looksForUpdates) { store.looksForUpdates = $0 } }
            }
        }
    }

    private var hereTitle: String { store.project.map { " in \($0.name)" } ?? "" }

    @ViewBuilder private var notifications: some View {
        group("Notifications\(hereTitle)") {
            switch allowed {
            case .denied?:
                row("macOS blocks them", "They come from Script Editor for now.", first: true) {
                    Button("Open System Settings") { NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.Notifications-Settings.extension")!) }.buttonStyle(SoftButton(height: 28))
                }
            case .notDetermined?:
                row("Not allowed in macOS yet", nil, first: true) {
                    Button("Allow\u{2026}") { Task { await store.askForNotices(); await look() } }.buttonStyle(SoftButton(height: 28))
                }
            default: EmptyView()
            }
            let first = allowed != .denied && allowed != .notDetermined
            if let s = store.settings {
                row("A change is waiting", first: first) { toggle("A change is waiting", s.notifications.waiting) { on in Task { await store.set(notify: "waiting", on: on) } } }
                row("A run finished", "Failures always notify you.") { toggle("A run finished", s.notifications.runs) { on in Task { await store.set(notify: "runs", on: on) } } }
                if let on = s.notifications.receipts {
                    row("Something is wrong with finished work", "A failed test, or a file you did not ask for.") { toggle("Something is wrong with finished work", on) { on in Task { await store.set(notify: "receipts", on: on) } } }
                }
                row("An agent does not pick up an update", "After one hour.") { toggle("An agent does not pick up an update", s.notifications.late) { on in Task { await store.set(notify: "late", on: on) } } }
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
                row("Save what I ask my agents", "Stays on this Mac, without secrets.", first: true) {
                    toggle("Save what I ask my agents", s.capture) { on in Task { await store.set(capture: on) } }
                }
                if let on = s.receipts {
                    row("Check finished work", "Compares files and runs your tests.") { toggle("Check finished work", on) { on in Task { await store.set(receipts: on) } } }
                }
            }
            .disabled(store.isLocked)
        }
    }

    private var approval: some View {
        group("Approval\(hereTitle)") {
            row("Touch ID or Mac password", "Asked for every approval.", first: true) { Tag(store.needsPairing ? "Off here" : "On", store.needsPairing ? .gray : .green) }
            if let s = store.settings {
                row("Approval passphrase", s.passphrase ? "On. No automatic mode with it." : "A second lock, if you want one.") {
                    if s.passphrase { Button("Turn off\u{2026}") { Task { await store.askPassphraseOff() } }.buttonStyle(SoftButton(height: 28)) }
                    Button(s.passphrase ? "Change\u{2026}" : "Set\u{2026}") { Task { await store.askPassphrase() } }.buttonStyle(SoftButton(height: 28))
                }
                .disabled(store.isLocked || store.isAsking)
            }
            row("What approval cannot stop") { Button("Read") { limits = true }.buttonStyle(SoftButton(height: 28)) }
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
            Text("What approval cannot protect against").font(.system(size: 19, weight: .semibold)).accessibilityAddTraits(.isHeader)
            Text("Approval guards against mistakes and over-eager agents. It is not a wall against a program that wants to harm you.").foregroundStyle(palette.ink2)
            ForEach(Self.limits, id: \.0) { title, text in
                VStack(alignment: .leading, spacing: 3) {
                    Text(title).fontWeight(.medium)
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
        .background(palette.paper)
    }
}
