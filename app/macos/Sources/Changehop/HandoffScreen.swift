import ChangehopKit
import SwiftUI

struct HandoffScreen: View {
    @Environment(\.palette) private var palette
    @Bindable var store: Store

    var body: some View {
        if store.isLocked {
            LockedView(store: store)
        } else if store.agentsToHandTo.isEmpty {
            VStack(spacing: 12) {
                LogoMark(color: palette.arc).frame(width: 110, height: 110)
                Text("Handoff needs two agents").font(.system(size: 26, weight: .bold)).tracking(-0.5)
                Text("This project has one agent. Add another one to hand work over.").foregroundStyle(palette.ink2)
                if let path = store.projectPath { Button("Add an agent") { Task { await store.startAdding(path) } }.buttonStyle(SoftButton(kind: .main, height: 40)).padding(.top, 4) }
            }
        } else {
            HStack(alignment: .top, spacing: 28) {
                ScrollView { choices.padding(EdgeInsets(top: 0, leading: 28, bottom: 28, trailing: 4)) }.frame(width: 318)
                preview.padding(EdgeInsets(top: 0, leading: 0, bottom: 28, trailing: 28))
            }
            .task(id: store.handoff) {
                // Not on every letter typed.
                try? await Task.sleep(for: .milliseconds(300))
                if !Task.isCancelled { await store.readBrief() }
            }
        }
    }

    private var choices: some View {
        VStack(alignment: .leading, spacing: 20) {
            VStack(alignment: .leading, spacing: 10) {
                SectionLabel("Who takes over")
                ForEach(store.agentsToHandTo) { agent in
                    let on = store.handoff.to == agent.id
                    Button {
                        store.handoff.to = agent.id
                        if store.handoff.from == agent.id { store.handoff.from = nil }
                    } label: {
                        HStack(spacing: 12) {
                            AgentMark(id: agent.id, name: agent.name, size: 34)
                            Text(agent.name).fontWeight(.semibold)
                            Spacer(minLength: 0)
                            Image(systemName: on ? "checkmark.circle.fill" : "circle").font(.system(size: 17)).foregroundStyle(on ? palette.brandText : palette.ink3)
                        }
                        .padding(12)
                    }
                    .buttonStyle(RowButton(radius: 15))
                    .overlay(RoundedRectangle(cornerRadius: 15, style: .continuous).strokeBorder(on ? palette.brandText : .clear, lineWidth: 1.5))
                    .accessibilityAddTraits(on ? .isSelected : [])
                }
            }
            VStack(alignment: .leading, spacing: 10) {
                SectionLabel("Whose work it continues")
                Picker("Whose work it continues", selection: $store.handoff.from) {
                    Text("Nobody's in particular").tag(String?.none)
                    ForEach(store.agentsToHandTo.filter { $0.id != store.handoff.to }) { Text($0.name).tag(Optional($0.id)) }
                }
                .labelsHidden()
                Text("If you choose an agent, its open requests and unfinished steps go into the brief.").font(.system(size: 12)).foregroundStyle(palette.ink2).fixedSize(horizontal: false, vertical: true)
            }
            VStack(alignment: .leading, spacing: 10) {
                SectionLabel("What to do next")
                TextField("For example: add the Pay button", text: $store.handoff.task, axis: .vertical)
                    .textFieldStyle(.plain)
                    .lineLimit(3...8)
                    .padding(12)
                    .background(palette.field, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(palette.line))
                    .accessibilityLabel("What to do next")
            }
        }
    }

    @ViewBuilder private var preview: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                SectionLabel("The brief, exactly as it is sent")
                Spacer()
                if let brief = store.brief { Text(brief.size).font(.system(size: 12)).foregroundStyle(palette.ink3) }
            }
            ScrollView {
                Text(store.brief?.text ?? "").font(.system(size: 12.5, design: .monospaced)).lineSpacing(3).foregroundStyle(palette.ink2).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading).padding(18)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
            .overlay { if store.brief == nil { ProgressView().controlSize(.small).accessibilityLabel("Writing the brief") } }
            .card()
            if let reveals = store.brief?.reveals, !reveals.isEmpty {
                HStack(alignment: .top, spacing: 11) {
                    Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(palette.amber).accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 3) {
                        Text("The brief names \(things(reveals.count, "change", "changes")) you have not approved").fontWeight(.semibold)
                        ForEach(reveals, id: \.id) { Text("\($0.id): \($0.summary)").foregroundStyle(palette.ink2) }
                    }
                    Spacer(minLength: 0)
                }
                .fixedSize(horizontal: false, vertical: true)
                .padding(14)
                .background(palette.amberTint, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            }
            HStack {
                Text("changehop starts nothing: you open the agent yourself.").font(.system(size: 12)).foregroundStyle(palette.ink2)
                Spacer()
                Button("Hand off to \(store.brief?.to.name ?? "\u{2026}")") { Task { await store.askHandoff() } }
                    .buttonStyle(SoftButton(kind: .main, height: 40))
                    .disabled(store.brief == nil || store.brief?.to.id != store.handoff.to || store.isAsking)
            }
            .padding(.top, 4)
        }
    }
}
