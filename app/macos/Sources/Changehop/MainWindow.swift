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
        }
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
            if store.project == nil {
                VStack(spacing: 12) {
                    LogoMark(color: palette.arc).frame(width: 110, height: 110)
                    Text("Add your first project").font(.system(size: 28, weight: .bold)).tracking(-0.8)
                    Text("Open a terminal in your project's folder and run changehop init. It shows up here by itself after you press Look again.").foregroundStyle(palette.ink2).multilineTextAlignment(.center).frame(width: 400)
                    Button("Look again") { Task { await store.refresh() } }.buttonStyle(SoftButton(kind: .main, height: 40))
                }
            } else if let trouble = store.project?.problem {
                TroubleNote(trouble: trouble).frame(maxWidth: 520).padding(28)
            } else if store.summary == nil {
                ProgressView().controlSize(.small).accessibilityLabel("Reading the project")
            } else {
                switch store.page {
                case .home: HomeView(store: store)
                case .changes: ChangesView(store: store)
                }
            }
        }
    }

    private var top: some View {
        HStack(spacing: 10) {
            Text(store.page == .home ? "Home" : "Changes").font(.system(size: 16, weight: .semibold)).accessibilityAddTraits(.isHeader)
            Spacer()
            if let mode = store.summary?.mode { ModePill(mode: mode) }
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
            }
            Spacer()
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
