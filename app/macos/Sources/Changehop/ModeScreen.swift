import ChangehopKit
import SwiftUI

/// The Mode tab of Settings: who approves, and what changehop did by itself.
struct ModePart: View {
    @Environment(\.palette) private var palette
    let store: Store

    private var automatic: Bool { store.summary?.mode == .automatic }

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            VStack(spacing: 0) {
                choice(.manual, "Manual", "You approve every change.")
                Line().padding(.horizontal, 16)
                choice(.automatic, "Automatic", "Ordinary changes go through and agents start by themselves. Risky ones wait for you.")
            }
            .padding(4)
            .pane()
            .disabled(store.isAsking)
            if store.isLocked { UnlockCard(store: store) }
            HStack(alignment: .top, spacing: 18) {
                part("Automatic mode") {
                    VStack(alignment: .leading, spacing: 8) {
                        Details(title: "What still waits for you") { lines((store.mode?.rules ?? []).map { (sentence(String($0.prefix { $0 != ":" })), $0) }) }
                        Details(title: "Limits") { lines((store.mode?.limits ?? []).map { ($0, $0) }) }
                    }
                    .padding(16)
                }
                // Nothing happened yet: no empty windows.
                if !decisions.isEmpty || !store.runs.isEmpty {
                    VStack(alignment: .leading, spacing: 18) {
                        if !decisions.isEmpty { did }
                        if !store.runs.isEmpty { runs }
                    }
                    .frame(maxWidth: .infinity)
                }
            }
        }
    }

    private func choice(_ mode: Wire.Mode, _ name: String, _ text: String) -> some View {
        let on = store.summary?.mode == mode
        return Button {
            guard !on else { return }
            Task { if mode == .manual { await store.turnManual() } else { await store.askAutomatic() } }
        } label: {
            HStack(spacing: 13) {
                Image(systemName: on ? "largecircle.fill.circle" : "circle").font(.system(size: 16)).foregroundStyle(on ? palette.brandText : palette.ink3).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(name).font(.system(size: 14, weight: .medium))
                    Text(text).foregroundStyle(palette.ink2).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
                if store.isAsking, mode == .automatic { ProgressView().controlSize(.small).accessibilityLabel("Asking which agents changehop can start") }
            }
            .padding(14)
        }
        .buttonStyle(RowButton())
        .disabled(store.isLocked && mode == .automatic)
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    private func part(_ title: String, @ViewBuilder _ content: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 9) {
            SectionLabel(title)
            content().frame(maxWidth: .infinity, alignment: .leading).pane()
        }
    }

    /// The short words, and all of them under the pointer.
    private func lines(_ all: [(String, String)]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(all, id: \.1) { line, full in
                HStack(alignment: .firstTextBaseline, spacing: 9) {
                    Circle().fill(palette.ink3).frame(width: 4, height: 4).accessibilityHidden(true)
                    Text(said: line).fixedSize(horizontal: false, vertical: true).help(sentence(full))
                }
            }
        }
    }

    private static let names: [String: (String, Tag.Kind)] = [
        "approved": ("Approved", .green), "asked": ("Left for you", .blue), "ran": ("Started an agent", .blue), "could-not-run": ("Could not start", .amber),
        "stopped": ("Stopped", .amber), "undone": ("Undone", .gray), "mode": ("Mode", .gray),
    ]

    private var decisions: ArraySlice<Wire.ModeView.Decision> { (store.mode?.decisions ?? []).prefix(12) }

    private var did: some View {
        part("Done without you") {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(decisions.enumerated()), id: \.offset) { i, d in
                    if i > 0 { Line().padding(.horizontal, 16) }
                    HStack(alignment: .top, spacing: 12) {
                        VStack(alignment: .leading, spacing: 4) {
                            HStack(spacing: 8) {
                                let (name, kind) = Self.names[d.action] ?? (d.action, .gray)
                                Tag(name, kind)
                                Text([d.change, Moment.ago(d.at)].compactMap { $0 }.joined(separator: " · ")).font(.system(size: 12)).foregroundStyle(palette.ink2)
                            }
                            if let reason = d.reason { Text(said: sentence(reason)).fixedSize(horizontal: false, vertical: true) }
                        }
                        Spacer(minLength: 0)
                        if let id = d.change, !store.isLocked {
                            Button("Open") { Task { await store.show(change: id) } }.buttonStyle(SoftButton(height: 26)).accessibilityLabel("Open \(id)")
                            if d.canUndo { Button("Undo\u{2026}") { Task { await store.askUndo(id) } }.buttonStyle(SoftButton(height: 26)).accessibilityLabel("Undo \(id)") }
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 11)
                }
            }
        }
    }

    private var runs: some View {
        part("Agents changehop started") {
            VStack(spacing: 0) {
                ForEach(store.runs.prefix(6)) { r in
                    Button { Task { await store.show(run: r.id) } } label: {
                        HStack(spacing: 11) {
                            AgentMark(id: r.agent.id, name: r.agent.name, size: 26)
                            Text("\(r.agent.name) on \(r.change)").fontWeight(.medium)
                            Text(Moment.ago(r.startedAt)).font(.system(size: 12)).foregroundStyle(palette.ink2)
                            Spacer(minLength: 0)
                            RunTag(running: r.isRunning, problem: r.problem)
                        }
                        .padding(10)
                    }
                    .buttonStyle(RowButton())
                    .disabled(store.isLocked)
                }
            }
            .padding(4)
        }
    }
}

struct RunTag: View {
    let running: Bool
    let problem: String?

    var body: some View {
        if running { Tag("Running", .blue) } else if let problem { Tag(sentence(problem), .red) } else { Tag("Finished", .green) }
    }
}
