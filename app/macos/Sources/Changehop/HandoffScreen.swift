import ChangehopKit
import SwiftUI

struct HandoffScreen: View {
    @Environment(\.palette) private var palette
    @Bindable var store: Store

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            ScreenHead(title: "Hand off", more: "Give another agent everything it needs to go on.")
            if store.isLocked {
                LockedView(store: store)
            } else if store.agentsToHandTo.isEmpty {
                Empty(title: "This needs two agents", text: "This project has one.") {
                    if let path = store.projectPath { Button("Add an agent") { Task { await store.startAdding(path) } }.buttonStyle(SoftButton(kind: .main, height: 34)) }
                }
                .pane()
            } else {
                SplitPane { ScrollView { choices.padding(18) } } detail: { preview }
                    .task(id: store.handoff) {
                        // Not on every letter typed.
                        try? await Task.sleep(for: .milliseconds(300))
                        if !Task.isCancelled { await store.readBrief() }
                    }
            }
        }
    }

    private var choices: some View {
        VStack(alignment: .leading, spacing: 20) {
            VStack(alignment: .leading, spacing: 6) {
                SectionLabel("To")
                ForEach(store.agentsToHandTo) { agent in
                    let on = store.handoff.to == agent.id
                    ChoiceRow(on: on) {
                        store.handoff.to = agent.id
                        if store.handoff.from == agent.id { store.handoff.from = nil }
                    } label: {
                        HStack(spacing: 10) {
                            AgentMark(id: agent.id, name: agent.name, size: 26)
                            Text(agent.name).fontWeight(.medium)
                            Spacer(minLength: 0)
                            if on { Image(systemName: "checkmark").font(.system(size: 11, weight: .bold)).foregroundStyle(palette.brandText).accessibilityHidden(true) }
                        }
                    }
                }
            }
            VStack(alignment: .leading, spacing: 7) {
                SectionLabel("Goes on with the work of")
                Picker("Goes on with the work of", selection: $store.handoff.from) {
                    Text("Nobody in particular").tag(String?.none)
                    ForEach(store.agentsToHandTo.filter { $0.id != store.handoff.to }) { Text($0.name).tag(Optional($0.id)) }
                }
                .labelsHidden()
            }
            VStack(alignment: .leading, spacing: 7) {
                SectionLabel("What to do next")
                Field("For example: add the Pay button", text: $store.handoff.task, lines: 3...8)
            }
        }
    }

    private var preview: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                SectionLabel("Exactly what it gets")
                Spacer()
                if let brief = store.brief { Text(sentence(brief.size.components(separatedBy: ", ").last ?? brief.size)).font(.system(size: 12)).foregroundStyle(palette.ink3).lineLimit(1).help(brief.size) }
            }
            .padding(EdgeInsets(top: 16, leading: 24, bottom: 10, trailing: 24))
            Line()
            ScrollView {
                Text(store.brief?.text ?? "").font(.system(size: 12.5, design: .monospaced)).lineSpacing(3).foregroundStyle(palette.ink2).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading).padding(24)
            }
            .overlay { if store.brief == nil { ProgressView().controlSize(.small).accessibilityLabel("Writing the brief") } }
            if let reveals = store.brief?.reveals, !reveals.isEmpty {
                TroubleNote(trouble: Trouble(problem: "It names \(things(reveals.count, "change", "changes")) you have not approved", next: reveals.map { "\($0.id): \($0.summary)" }.joined(separator: "\n"))).padding(.horizontal, 24).padding(.bottom, 12)
            }
            Line()
            HStack {
                Text("You start the agent yourself.").font(.system(size: 12)).foregroundStyle(palette.ink2)
                Spacer()
                Button("Hand off to \(store.brief?.to.name ?? "\u{2026}")\u{2026}") { Task { await store.askHandoff() } }
                    .buttonStyle(SoftButton(kind: .main, height: 34))
                    .disabled(store.brief == nil || store.brief?.to.id != store.handoff.to || store.isAsking)
            }
            .padding(EdgeInsets(top: 12, leading: 24, bottom: 14, trailing: 24))
        }
    }
}
