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
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 10) {
                LogoTile(size: 32)
                VStack(alignment: .leading, spacing: 1) {
                    if store.projects.count > 1 {
                        Menu(store.project?.name ?? "changehop") { ProjectChoices(store: store) }.menuStyle(.borderlessButton).font(.system(size: 14, weight: .semibold)).fixedSize()
                    } else {
                        Text(store.project?.name ?? "changehop").font(.system(size: 14, weight: .semibold)).lineLimit(1)
                    }
                    Text(line).font(.system(size: 12)).foregroundStyle(palette.ink2).lineLimit(1)
                }
                Spacer(minLength: 0)
            }
            middle
            UpdateButton(store: store, wide: true, kind: .plain)
            if let said = store.said { Text(said: said).font(.system(size: 12)).foregroundStyle(palette.ink2).fixedSize(horizontal: false, vertical: true) }
            HStack(spacing: 8) {
                Button("Quit") { NSApp.terminate(nil) }.buttonStyle(SoftButton())
                Spacer(minLength: 0)
                if store.canStop { StopButton(store: store) }
                Button("Open changehop") { open() }.buttonStyle(SoftButton(kind: .main))
            }
        }
        .padding(16)
        .frame(width: 340)
        .background(palette.paper)
    }

    private var line: String {
        guard store.phase == .ready, let summary = store.summary else { return "Not ready" }
        return summary.waiting == 0 ? "Nothing needs you" : things(summary.waiting, "change waits for you", "changes wait for you")
    }

    @ViewBuilder private var middle: some View {
        if case .stopped(let trouble) = store.phase {
            TroubleNote(trouble: trouble)
            Button("Try again") { Task { await store.open() } }.buttonStyle(SoftButton())
        } else if case .missing = store.phase {
            Text("Open changehop to finish the setup.").foregroundStyle(palette.ink2)
        } else if let trouble = store.project?.problem {
            TroubleNote(trouble: trouble)
        } else if store.phase == .ready, store.project == nil {
            Text("Open changehop to add your first project.").foregroundStyle(palette.ink2)
        } else if store.isLocked, (store.summary?.waiting ?? 0) > 0 {
            if let trouble = store.trouble { TroubleNote(trouble: trouble) }
            Unlocker(store: store)
        } else {
            if let job = store.job, job.isGoing || job.asks > 0 {
                Button { open() } label: {
                    HStack(spacing: 10) {
                        Text(brief(job.task)).fontWeight(.medium).lineLimit(1)
                        Spacer(minLength: 0)
                        if job.asks > 0 { Tag("Needs you", .amber) } else { Text("\(job.done) of \(job.steps)").font(.system(size: 12)).monospacedDigit().foregroundStyle(palette.ink2) }
                    }
                    .padding(11)
                }
                .buttonStyle(RowButton())
                .well()
            }
            let cards = store.summary?.changes ?? []
            if !cards.isEmpty {
                VStack(spacing: 0) {
                    ForEach(cards.prefix(4)) { card in
                        Button { open(card.id) } label: {
                            HStack(spacing: 10) {
                                AgentMark(id: card.from.id, name: card.from.name, size: 22)
                                Text(brief(card.summary)).lineLimit(1)
                                Spacer(minLength: 0)
                                if card.breaking { Tag("Breaking", .red) }
                            }
                            .padding(10)
                        }
                        .buttonStyle(RowButton())
                    }
                    if cards.count > 4 { Text("and \(cards.count - 4) more").font(.system(size: 12)).foregroundStyle(palette.ink2).padding(8) }
                }
                .well()
            }
        }
    }

    private func open(_ change: String? = nil) {
        if let change { Task { await store.show(change: change) } }
        openWindow(id: "main")
        NSApp.activate()
    }
}
