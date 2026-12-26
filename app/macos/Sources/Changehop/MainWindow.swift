import ChangehopKit
import SwiftUI

struct MainWindow: View {
    @Environment(\.accessibilityReduceMotion) private var still
    let store: Store

    var body: some View {
        HStack(spacing: 0) {
            Sidebar(store: store).frame(width: 206)
            VStack(spacing: 14) {
                if let trouble = store.trouble { TroubleNote(trouble: trouble) { store.trouble = nil } }
                content.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            }
            .padding(EdgeInsets(top: 34, leading: 14, bottom: 22, trailing: 26))
            .overlay(alignment: .bottom) { if let said = store.said { Said(text: said) { store.said = nil }.padding(.bottom, 34).transition(.move(edge: .bottom).combined(with: .opacity)) } }
            .animation(still ? nil : .easeOut(duration: 0.2), value: store.said)
        }
        .sheet(isPresented: Binding { store.ask != nil } set: { if !$0 { store.cancelAsk() } }) { AskSheet(store: store).themed().interactiveDismissDisabled(store.isProving) }
        .sheet(isPresented: Binding { store.report != nil && store.ask == nil } set: { if !$0, store.ask == nil { Task { await store.show(run: nil) } } }) { ReportSheet(store: store).themed() }
        .sheet(isPresented: Binding { store.drafting != nil && store.ask == nil } set: { if !$0, store.ask == nil { store.stopDrafting() } }) { NewJobSheet(store: store).themed().interactiveDismissDisabled(store.drafting?.isWorking == true) }
        .sheet(isPresented: Binding { store.adding != nil } set: { if !$0 { store.adding = nil } }) { AddSheet(store: store).themed().interactiveDismissDisabled(store.adding?.isWorking == true) }
        .sheet(isPresented: Binding { store.removing != nil && store.ask == nil } set: { if !$0, store.ask == nil { store.removing = nil } }) { RemoveSheet(store: store).themed() }
        .environment(\.onSky, true)
        .foregroundStyle(Sky.ink)
        .background(Sky())
        .ignoresSafeArea()
        .frame(minWidth: 940, minHeight: 620)
        .background(RoomForWindowButtons())
    }

    @ViewBuilder private var content: some View {
        switch store.phase {
        case .starting:
            ProgressView("Starting changehop").controlSize(.small).environment(\.colorScheme, .dark).frame(maxHeight: .infinity)
        case .missing:
            FirstRunScreen(store: store)
        case .stopped(let trouble):
            VStack(spacing: 16) {
                TroubleNote(trouble: trouble).frame(maxWidth: 520)
                Button("Try again") { Task { await store.open() } }.buttonStyle(SoftButton(kind: .main, height: 36)).keyboardShortcut(.defaultAction)
            }
            .frame(maxHeight: .infinity)
        case .ready:
            if store.page == .projects || store.page == .settings {
                SettingsScreen(store: store)
            } else if store.project == nil || (store.isFirstRun && store.page == .home) {
                FirstRunScreen(store: store)
            } else if let trouble = store.project?.problem {
                VStack(spacing: 16) {
                    TroubleNote(trouble: trouble).frame(maxWidth: 520)
                    Button("Open Projects") { Task { await store.show(.projects) } }.buttonStyle(SoftButton(kind: .main, height: 36))
                }
                .frame(maxHeight: .infinity)
            } else if store.summary == nil {
                ProgressView().controlSize(.small).environment(\.colorScheme, .dark).accessibilityLabel("Reading the project").frame(maxHeight: .infinity)
            } else if let outcome = store.outcome {
                OutcomeView(store: store, outcome: outcome).id(outcome.id).appears()
            } else {
                Group {
                    switch store.page {
                    case .home: HomeView(store: store)
                    case .changes: ChangesView(store: store)
                    case .handoff: HandoffScreen(store: store)
                    case .asked: RequestsScreen(store: store)
                    case .memory: MemoryScreen(store: store)
                    case .setup, .mode, .projects, .settings: SettingsScreen(store: store)
                    }
                }
                .id(store.page.isSettings ? .settings : store.page)
                .appears()
            }
        }
    }
}

extension Store.Page {
    /// The four tabs of Settings.
    var isSettings: Bool { [.settings, .mode, .setup, .projects].contains(self) }
}

private struct Sidebar: View {
    let store: Store

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            projectMenu.disabled(isWaiting)
            VStack(spacing: 2) {
                item(.home, "Home", "house")
                item(.changes, "Changes", "arrow.left.arrow.right", store.summary?.waiting ?? 0)
                item(.asked, "Requests", "checklist")
                item(.memory, "Memory", "book.closed")
                item(.handoff, "Hand off", "arrow.turn.up.right")
            }
            .disabled(isWaiting)
            Spacer()
            // Also when changehop does not run: a newer version may be what helps.
            UpdateButton(store: store, wide: true).environment(\.colorScheme, .dark).padding(.horizontal, 6)
            VStack(spacing: 2) {
                if let mode = store.summary?.mode { modeItem(mode) }
                item(.settings, "Settings", "gearshape")
            }
            .disabled(isWaiting)
        }
        // The window's own buttons sit above.
        .padding(EdgeInsets(top: 54, leading: 12, bottom: 16, trailing: 4))
    }

    /// Until changehop runs, there is only one page.
    private var isWaiting: Bool { store.phase != .ready }

    private var projectMenu: some View {
        Menu {
            ProjectChoices(store: store)
            Divider()
            Button("Add Project\u{2026}") { Task { await addProject(to: store) } }
            Button("All Projects") { Task { await store.show(.projects) } }
        } label: {
            HStack(spacing: 9) {
                LogoMark().frame(width: 30, height: 30)
                VStack(alignment: .leading, spacing: 1) {
                    Text(store.project?.name ?? "changehop").font(.system(size: 14, weight: .medium)).lineLimit(1)
                    if let branch = store.project?.branch { Text(branch).font(.system(size: 11.5)).foregroundStyle(Sky.ink2).lineLimit(1).truncationMode(.middle) }
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.up.chevron.down").font(.system(size: 9, weight: .semibold)).foregroundStyle(Sky.ink2)
            }
            .padding(.horizontal, 6)
            .padding(.vertical, 5)
            .contentShape(.rect)
        }
        .menuStyle(.button)
        .buttonStyle(.plain)
        .menuIndicator(.hidden)
        .accessibilityLabel("Project: \(store.project?.name ?? "none"). Choose another.")
    }

    private func modeItem(_ mode: Wire.Mode) -> some View {
        SideRow(on: false, action: { Task { await store.show(.mode) } }) {
            Circle().fill(mode == .automatic ? Color(hex: 0x3DDC97) : Color(hex: 0xFFCF4D)).frame(width: 8, height: 8).frame(width: 18)
            Text(mode == .automatic ? "Automatic" : "Manual")
        }
        .help(mode == .automatic ? "Ordinary changes go through. Risky ones wait for you." : "Every change waits for your yes.")
        .accessibilityLabel("Mode: \(mode == .automatic ? "automatic" : "manual")")
    }

    private func item(_ page: Store.Page, _ name: String, _ icon: String, _ count: Int = 0) -> some View {
        let on = page == .settings ? store.page.isSettings : store.page == page
        return SideRow(on: on, action: { Task { await store.show(page) } }) {
            Image(systemName: icon).font(.system(size: 13, weight: .medium)).frame(width: 18)
            Text(name)
            Spacer(minLength: 0)
            if count > 0 { Text("\(count)").font(.system(size: 11, weight: .semibold)).monospacedDigit().foregroundStyle(Palette.brandBlue).padding(.horizontal, 6).frame(minWidth: 20, minHeight: 18).background(.white, in: .capsule) }
        }
        .accessibilityLabel(count > 0 ? "\(name), \(count) waiting" : name)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

private struct SideRow<Label: View>: View {
    let on: Bool
    let action: () -> Void
    @ViewBuilder let label: Label
    @State private var over = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 9) { label }
                .fontWeight(.medium)
                .foregroundStyle(on ? Sky.ink : Sky.ink2)
                .padding(.horizontal, 9)
                .frame(maxWidth: .infinity, minHeight: 32, alignment: .leading)
                .background(on ? Sky.veilOver : over ? Sky.veil : .clear, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .onHover { over = $0 }
    }
}

/// What just happened, when it needed no sheet. Goes away by itself.
struct Said: View {
    @Environment(\.palette) private var palette
    let text: String
    let close: () -> Void

    var body: some View {
        HStack(spacing: 11) {
            Image(systemName: "checkmark.circle.fill").foregroundStyle(palette.green).accessibilityHidden(true)
            Text(said: text).fixedSize(horizontal: false, vertical: true)
            CloseButton(action: close)
        }
        .padding(EdgeInsets(top: 10, leading: 15, bottom: 10, trailing: 9))
        .frame(maxWidth: 560)
        .fixedSize(horizontal: true, vertical: false)
        .pane()
        .task(id: text) {
            AccessibilityNotification.Announcement(text).post()
            try? await Task.sleep(for: .seconds(8))
            if !Task.isCancelled { close() }
        }
    }
}

/// Always works: locked or not, in every project.
struct StopButton: View {
    let store: Store
    var height: CGFloat = 32

    var body: some View {
        Button { Task { await store.stopAll() } } label: { Label("Stop all", systemImage: "stop.fill") }
            .buttonStyle(SoftButton(kind: store.canStop ? .danger : .plain, height: height))
            .disabled(store.isStopping || store.phase != .ready)
            .help("Stop every job and run, and go back to manual, in every project (\u{2318}.)")
            .accessibilityLabel("Stop every job and run, and go back to manual, in every project")
    }
}

struct ProjectChoices: View {
    let store: Store

    var body: some View {
        ForEach(store.projects) { p in
            Button { Task { await store.choose(project: p.path) } } label: {
                Text("\(p.path == store.projectPath ? "\u{2713} " : "")\(p.name)\((p.waiting ?? 0) > 0 ? " (\(p.waiting!) waiting)" : p.problem != nil ? " (problem)" : "")")
            }
        }
    }
}
