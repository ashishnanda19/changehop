import AppKit
import ChangehopKit
import SwiftUI

/// The menu bar icon: how many changes need you, "Auto", "!" after a failed run, "?" when changehop cannot run.
struct MenuBarLabel: View {
    @Environment(\.openWindow) private var openWindow
    let store: Store

    static func text(phase: Store.Phase, waiting: Int, failed: Int, automatic: Bool, projects: Int) -> String {
        switch phase {
        case .starting: ""
        case .stopped, .missing: "?"
        case .ready where projects == 0: "?"
        case .ready: [waiting > 0 ? "\(waiting)" : "", failed > 0 ? "!" : "", automatic ? "Auto" : ""].filter { !$0.isEmpty }.joined(separator: " ")
        }
    }

    var body: some View {
        let text = Self.text(phase: store.phase, waiting: store.waitingEverywhere, failed: store.failedEverywhere, automatic: store.isAutomatic, projects: store.projects.count)
        HStack(spacing: 4) {
            Image(nsImage: Logo.menuBar)
            if !text.isEmpty { Text(text) }
        }
        // Always on screen, so it can open the window for a clicked notification.
        .onChange(of: store.opened) {
            openWindow(id: "main")
            NSApp.activate()
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("changehop. \(things(store.waitingEverywhere, "change waits", "changes wait")) for you.")
    }
}

struct Popover: View {
    @Environment(\.palette) private var palette
    @Environment(\.openWindow) private var openWindow
    let store: Store

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 11) {
                LogoTile(size: 38)
                VStack(alignment: .leading, spacing: 1) {
                    Text(store.project?.name ?? "changehop").font(.system(size: 15, weight: .semibold)).lineLimit(1)
                    Text(line).font(.system(size: 12)).foregroundStyle(palette.ink2).lineLimit(1)
                }
                Spacer(minLength: 0)
                if let mode = store.summary?.mode { ModePill(mode: mode) }
            }
            middle
            if let said = store.said { Text(said: said).font(.system(size: 12)).foregroundStyle(palette.ink2).fixedSize(horizontal: false, vertical: true) }
            if store.projects.count > 1 {
                Menu("\(store.projects.count) projects") { ProjectChoices(store: store) }.fixedSize()
            }
            HStack(spacing: 8) {
                Button("Quit") { NSApp.terminate(nil) }.buttonStyle(SoftButton())
                StopButton(store: store, wide: true)
                Button { open() } label: { Text("Open changehop").frame(maxWidth: .infinity) }.buttonStyle(SoftButton(kind: .main))
            }
        }
        .padding(16)
        .frame(width: 356)
        .background(palette.sheet)
    }

    private var line: String {
        guard store.phase == .ready, let summary = store.summary else { return "The shared brain between your agents" }
        return summary.waiting == 0 ? "Nothing needs your yes" : things(summary.waiting, "change is waiting", "changes are waiting")
    }

    @ViewBuilder private var middle: some View {
        if case .stopped(let trouble) = store.phase {
            TroubleNote(trouble: trouble)
            Button("Try again") { Task { await store.open() } }.buttonStyle(SoftButton())
        } else if case .missing = store.phase {
            Text("changehop is not set up on this Mac yet. Open it to see what is missing.").foregroundStyle(palette.ink2).fixedSize(horizontal: false, vertical: true)
        } else if let trouble = store.project?.problem {
            TroubleNote(trouble: trouble)
        } else if store.phase == .ready, store.project == nil {
            Text("No project yet. Choose a folder in changehop to add one.").foregroundStyle(palette.ink2)
        } else if store.isLocked, (store.summary?.waiting ?? 0) > 0 {
            if let trouble = store.trouble { TroubleNote(trouble: trouble) }
            Unlocker(store: store)
        } else {
            VStack(spacing: 7) {
                let cards = store.summary?.changes ?? []
                ForEach(cards.prefix(4)) { card in
                    Button { open(card.id) } label: {
                        HStack(spacing: 12) {
                            Tag(card.id, card.breaking ? .red : .blue)
                            Text(card.summary).fontWeight(.semibold).lineLimit(2).multilineTextAlignment(.leading)
                            Spacer(minLength: 0)
                            Image(systemName: "chevron.right").font(.system(size: 11, weight: .bold)).foregroundStyle(palette.ink3).accessibilityHidden(true)
                        }
                        .padding(13)
                    }
                    .buttonStyle(RowButton(radius: 15))
                }
                if cards.count > 4 { Text("and \(cards.count - 4) more").foregroundStyle(palette.ink2) }
                if (store.summary?.waiting ?? 0) == 0 { Text("Nothing needs you").fontWeight(.semibold).frame(maxWidth: .infinity).padding(16).card(radius: 15) }
            }
        }
        if let agents = store.summary?.agents, !agents.isEmpty {
            VStack(alignment: .leading, spacing: 9) {
                ForEach(agents) { a in
                    HStack(spacing: 10) {
                        AgentMark(id: a.id, name: a.name, size: 26)
                        VStack(alignment: .leading, spacing: 0) {
                            Text(a.name).font(.system(size: 12, weight: .semibold))
                            Text(a.now).font(.system(size: 12)).foregroundStyle(palette.ink2).lineLimit(1)
                        }
                    }
                    .help(a.now)
                    .accessibilityElement(children: .combine)
                }
            }
        }
    }

    private func open(_ change: String? = nil) {
        if let change { Task { await store.show(change: change) } }
        openWindow(id: "main")
        NSApp.activate()
    }
}
