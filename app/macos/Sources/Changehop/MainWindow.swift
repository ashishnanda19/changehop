import ChangehopKit
import SwiftUI

struct MainWindow: View {
    @Environment(\.palette) private var palette
    @Environment(\.accessibilityReduceMotion) private var still
    @AppStorage(Appearance.key) private var dark = false
    @Namespace private var space
    let store: Store

    var body: some View {
        HStack(spacing: 0) {
            sidebar
            VStack(spacing: 0) {
                top
                if let trouble = store.trouble { TroubleNote(trouble: trouble) { store.trouble = nil }.padding(EdgeInsets(top: 0, leading: 28, bottom: 14, trailing: 28)) }
                content.frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            .overlay(alignment: .bottom) { if let said = store.said { Said(text: said) { store.said = nil }.padding(.bottom, 26).transition(.move(edge: .bottom).combined(with: .opacity)) } }
            .animation(still ? nil : .spring(duration: 0.35, bounce: 0.15), value: store.said)
        }
        .sheet(isPresented: Binding { store.ask != nil } set: { if !$0 { store.cancelAsk() } }) { AskSheet(store: store).themed().interactiveDismissDisabled(store.isProving) }
        .sheet(isPresented: Binding { store.report != nil && store.ask == nil } set: { if !$0, store.ask == nil { Task { await store.show(run: nil) } } }) { ReportSheet(store: store).themed() }
        .sheet(isPresented: Binding { store.adding != nil } set: { if !$0 { store.adding = nil } }) { AddSheet(store: store).themed().interactiveDismissDisabled(store.adding?.isWorking == true) }
        .sheet(isPresented: Binding { store.removing != nil && store.ask == nil } set: { if !$0, store.ask == nil { store.removing = nil } }) { RemoveSheet(store: store).themed() }
        .background(Glass())
        .ignoresSafeArea()
        .frame(minWidth: 1000, minHeight: 640)
        .modifier(WatchesWindow())
    }

    @ViewBuilder private var content: some View {
        switch store.phase {
        case .starting:
            ProgressView("Starting changehop").controlSize(.small)
        case .stopped(let trouble):
            VStack(spacing: 16) {
                LogoMark(color: palette.arc).frame(width: 110, height: 110)
                TroubleNote(trouble: trouble).frame(maxWidth: 520)
                Button("Try again") { Task { await store.open() } }.buttonStyle(SoftButton(kind: .main, height: 40)).keyboardShortcut(.defaultAction)
            }
            .padding(28)
        case .ready:
            if store.page == .projects {
                ProjectsScreen(store: store)
            } else if store.page == .settings {
                SettingsScreen(store: store)
            } else if store.project == nil {
                VStack(spacing: 12) {
                    LogoMark(color: palette.arc).frame(width: 110, height: 110)
                    Text("Add your first project").font(.system(size: 28, weight: .bold)).tracking(-0.8)
                    Text("Choose its folder and the agents you use there. changehop shows every file it will add or edit before it writes one.").foregroundStyle(palette.ink2).multilineTextAlignment(.center).frame(width: 400)
                    Button("Choose a folder") { Task { await addProject(to: store) } }.buttonStyle(SoftButton(kind: .main, height: 40)).keyboardShortcut(.defaultAction).padding(.top, 4)
                }
            } else if let trouble = store.project?.problem {
                VStack(spacing: 16) {
                    TroubleNote(trouble: trouble).frame(maxWidth: 520)
                    Button("Open Projects") { Task { await store.show(.projects) } }.buttonStyle(SoftButton(kind: .main, height: 40))
                }
                .padding(28)
            } else if store.summary == nil {
                ProgressView().controlSize(.small).accessibilityLabel("Reading the project")
            } else if let outcome = store.outcome {
                OutcomeView(store: store, outcome: outcome)
            } else {
                switch store.page {
                case .home: HomeView(store: store)
                case .changes: ChangesView(store: store)
                case .handoff: HandoffScreen(store: store)
                case .asked: AskedScreen(store: store)
                case .memory: MemoryScreen(store: store)
                case .setup: SetupScreen(store: store)
                case .mode: ModeScreen(store: store)
                // Above: these two need no project.
                case .projects, .settings: EmptyView()
                }
            }
        }
    }

    private var top: some View {
        HStack(spacing: 10) {
            Text(store.page.name).font(.system(size: 16, weight: .semibold)).accessibilityAddTraits(.isHeader)
            Spacer()
            if store.canStop { StopButton(store: store, height: 28) }
            if let mode = store.summary?.mode {
                Button { Task { await store.show(.mode) } } label: { ModePill(mode: mode) }.buttonStyle(.plain)
            }
            Button { dark.toggle() } label: { Image(systemName: "circle.lefthalf.filled") }
                .buttonStyle(SoftButton(height: 28))
                .help(dark ? "Switch to light" : "Switch to dark")
                .accessibilityLabel(dark ? "Switch to light" : "Switch to dark")
        }
        .padding(EdgeInsets(top: 0, leading: 28, bottom: 0, trailing: 24))
        .frame(height: 58)
    }

    // MARK: Sidebar

    private var sidebar: some View {
        VStack(alignment: .leading, spacing: 12) {
            projectMenu
            VStack(spacing: 2) {
                item(.home, "Home", "house", 0)
                item(.changes, "Changes", "arrow.left.arrow.right", store.summary?.waiting ?? 0)
                item(.handoff, "Handoff", "arrow.right.square", 0)
                item(.asked, "Asked and done", "checklist", 0)
                item(.memory, "Memory", "brain", 0)
                item(.mode, "Mode", "slider.horizontal.3", 0)
            }
            Spacer()
            VStack(spacing: 2) {
                item(.projects, "Projects", "folder", 0)
                item(.setup, "Setup", "wrench.and.screwdriver", 0)
                item(.settings, "Settings", "gearshape", 0)
            }
        }
        // The window's own buttons sit above.
        .padding(EdgeInsets(top: 50, leading: 10, bottom: 14, trailing: 10))
        .frame(width: 212)
        .background(palette.side, in: RoundedRectangle(cornerRadius: 17, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 17, style: .continuous).strokeBorder(palette.line))
        .padding(EdgeInsets(top: 8, leading: 8, bottom: 8, trailing: 0))
    }

    private var projectMenu: some View {
        Menu {
            ProjectChoices(store: store)
        } label: {
            HStack(spacing: 10) {
                LogoTile(size: 34)
                VStack(alignment: .leading, spacing: 1) {
                    Text(store.project?.name ?? "No project").fontWeight(.semibold).lineLimit(1)
                    Text(store.project.map { "\($0.branch ?? "no branch") · \(things($0.agents?.count ?? 0, "agent", "agents"))" } ?? "changehop").font(.system(size: 12)).foregroundStyle(palette.ink2).lineLimit(1)
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.up.chevron.down").font(.system(size: 10, weight: .semibold)).foregroundStyle(palette.ink3)
            }
            .padding(8)
            .contentShape(.rect)
            .card(radius: 12)
        }
        .menuStyle(.button)
        .buttonStyle(.plain)
        .menuIndicator(.hidden)
        .disabled(store.projects.isEmpty)
        .accessibilityLabel("Project: \(store.project?.name ?? "none"). Choose another.")
    }

    private func item(_ page: Store.Page, _ name: String, _ icon: String, _ count: Int) -> some View {
        let on = store.page == page
        return Button { Task { await store.show(page) } } label: {
            HStack(spacing: 11) {
                Image(systemName: icon).font(.system(size: 14, weight: .medium)).frame(width: 18)
                Text(name).fontWeight(.medium)
                Spacer(minLength: 0)
                if count > 0 {
                    Text("\(count)").font(.system(size: 11, weight: .bold)).foregroundStyle(on ? Palette.brandBlue : .white).padding(.horizontal, 6).frame(minWidth: 20, minHeight: 18).background(on ? .white : palette.brand, in: .capsule)
                }
            }
            .foregroundStyle(on ? .white : palette.ink2)
            .padding(.horizontal, 11)
            .frame(height: 36)
            .background {
                if on { RoundedRectangle(cornerRadius: 11, style: .continuous).fill(palette.brand).shadow(color: Palette.brandBlue.opacity(0.35), radius: 8, y: 5).matchedGeometryEffect(id: "chosen", in: space) }
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .animation(still ? nil : .spring(duration: 0.4, bounce: 0.25), value: store.page)
        .accessibilityLabel(count > 0 ? "\(name), \(count) waiting" : name)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

extension Store.Page {
    var name: String {
        switch self {
        case .home: "Home"
        case .changes: "Changes"
        case .handoff: "Handoff"
        case .asked: "Asked and done"
        case .memory: "Memory"
        case .mode: "Mode"
        case .projects: "Projects"
        case .setup: "Setup"
        case .settings: "Settings"
        }
    }
}

/// What just happened, when it needed no sheet. Goes away by itself.
struct Said: View {
    @Environment(\.palette) private var palette
    let text: String
    let close: () -> Void

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: "checkmark.circle.fill").foregroundStyle(palette.green).accessibilityHidden(true)
            Text(said: text).fontWeight(.medium).fixedSize(horizontal: false, vertical: true)
            Button(action: close) { Image(systemName: "xmark").font(.system(size: 11, weight: .bold)).frame(width: 22, height: 22).contentShape(.rect) }.buttonStyle(.plain).foregroundStyle(palette.ink2).accessibilityLabel("Close this message")
        }
        .padding(EdgeInsets(top: 11, leading: 16, bottom: 11, trailing: 10))
        .frame(maxWidth: 560)
        .fixedSize(horizontal: true, vertical: false)
        .background(palette.solid, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(palette.line))
        .shadow(color: palette.shadow, radius: 18, y: 10)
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
    var height: CGFloat = 34
    var wide = false

    var body: some View {
        Button { Task { await store.stopAll() } } label: { Label("Stop all", systemImage: "stop.fill").frame(maxWidth: wide ? .infinity : nil) }
            .buttonStyle(SoftButton(kind: store.canStop ? .danger : .plain, height: height))
            .disabled(store.isStopping || store.phase != .ready)
            .help("Stop every run changehop started and go back to manual, in every project")
            .accessibilityLabel("Stop all runs and go back to manual, in every project")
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

struct ModePill: View {
    @Environment(\.palette) private var palette
    let mode: Wire.Mode

    var body: some View {
        HStack(spacing: 8) {
            Circle().fill(mode == .automatic ? Palette.mint : Color(hex: 0xFFB547)).frame(width: 8, height: 8).accessibilityHidden(true)
            Text(mode == .automatic ? "Automatic" : "Manual").font(.system(size: 12, weight: .semibold))
        }
        .padding(.horizontal, 13)
        .frame(height: 28)
        .card(radius: 14)
        .help(mode == .automatic ? "changehop approves ordinary changes by itself and asks you about risky ones." : "Every change waits for your yes.")
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Mode: \(mode == .automatic ? "automatic" : "manual")")
    }
}
