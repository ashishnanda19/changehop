import ChangehopKit
import SwiftUI

struct HandoffScreen: View {
    @Environment(\.palette) private var palette
    @Bindable var store: Store

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            ScreenHead(title: "Hand off", more: "Let another agent go on from here.")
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
                SectionLabel("Continue the work of")
                Picker("Continue the work of", selection: $store.handoff.from) {
                    Text("Anyone").tag(String?.none)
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
                SectionLabel("What it gets")
                Spacer()
                if let brief = store.brief { Text(sentence(brief.size.components(separatedBy: ", ").last ?? brief.size)).font(.system(size: 12)).foregroundStyle(palette.ink3).lineLimit(1).help(brief.size) }
            }
            .padding(EdgeInsets(top: 16, leading: 24, bottom: 10, trailing: 24))
            Line()
            ScrollView {
                VStack(spacing: 0) {
                    ForEach(BriefPart.all(store.brief?.text ?? "")) { part in
                        if part.id > 0 { Line() }
                        BriefRow(part: part)
                    }
                }
                .padding(EdgeInsets(top: 4, leading: 24, bottom: 12, trailing: 24))
            }
            .overlay { if store.brief == nil { ProgressView().controlSize(.small).accessibilityLabel("Writing the brief") } }
            if let reveals = store.brief?.reveals, !reveals.isEmpty {
                TroubleNote(trouble: Trouble(problem: "It names \(things(reveals.count, "change", "changes")) you have not approved", next: reveals.map { "\($0.id): \($0.summary)" }.joined(separator: "\n"))).padding(.horizontal, 24).padding(.bottom, 12)
            }
            Line()
            HStack {
                Spacer()
                Button("Hand off to \(store.brief?.to.name ?? "\u{2026}")\u{2026}") { Task { await store.askHandoff() } }
                    .buttonStyle(SoftButton(kind: .main, height: 34))
                    .disabled(store.brief == nil || store.brief?.to.id != store.handoff.to || store.isAsking)
            }
            .padding(EdgeInsets(top: 12, leading: 24, bottom: 14, trailing: 24))
        }
    }
}

/// One part of the brief by its name; a press shows it word for word.
private struct BriefRow: View {
    @Environment(\.palette) private var palette
    let part: BriefPart
    @State private var open = false

    private var whole: String { [brief(part.title) == part.title ? nil : part.title, part.text.isEmpty ? nil : part.text].compactMap { $0 }.joined(separator: "\n") }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button { open.toggle() } label: {
                HStack(spacing: 10) {
                    Text(brief(part.title)).fontWeight(.medium).lineLimit(1)
                    Spacer(minLength: 0)
                    if !whole.isEmpty { Image(systemName: "chevron.right").font(.system(size: 10, weight: .bold)).foregroundStyle(palette.ink3).rotationEffect(.degrees(open ? 90 : 0)).accessibilityHidden(true) }
                }
                .frame(minHeight: 40)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .disabled(whole.isEmpty)
            .accessibilityValue(open ? "Open" : "Closed")
            if open { Text(verbatim: whole).font(.system(size: 12.5, design: .monospaced)).lineSpacing(3).foregroundStyle(palette.ink2).textSelection(.enabled).fixedSize(horizontal: false, vertical: true).padding(.bottom, 14) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
