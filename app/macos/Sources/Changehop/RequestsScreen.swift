import AppKit
import ChangehopKit
import SwiftUI

/// Each request, what the agent says came of it, and what nobody asked for.
struct RequestsScreen: View {
    @Environment(\.palette) private var palette
    let store: Store
    @State private var writing = false

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            ScreenHead(title: "Requests", more: "What you asked, and what was done.") { if !store.isLocked { addButton } }
            if store.isLocked {
                LockedView(store: store)
            } else if let r = store.requests {
                if r.asked.isEmpty { empty(r).pane() } else { SplitPane { list(r) } detail: { if let q = store.request { detail(q, r).id(q.id) } } }
            } else {
                ProgressView().controlSize(.small).environment(\.colorScheme, .dark).accessibilityLabel("Reading the requests").frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
    }

    private func list(_ r: Wire.Requests) -> some View {
        ScrollView {
            LazyVStack(spacing: 2) {
                ForEach(r.asked) { q in
                    ChoiceRow(on: q.id == store.request?.id) { store.show(request: q.id) } label: {
                        VStack(alignment: .leading, spacing: 5) {
                            Text(q.text).fontWeight(.medium).lineLimit(2)
                            HStack(spacing: 6) {
                                Text("\(q.agent.name) · \(Moment.ago(q.createdAt))").font(.system(size: 12)).foregroundStyle(palette.ink2).lineLimit(1)
                                Spacer(minLength: 0)
                                Tag(q.tag, q.state.color)
                            }
                        }
                    }
                }
                if r.older > 0 { Text(said: "\(r.older) older: `\(store.command("requests"))`").font(.system(size: 12)).foregroundStyle(palette.ink2).padding(8) }
            }
            .padding(8)
        }
    }

    private var addButton: some View {
        Button { writing = true } label: { Label("Add a request", systemImage: "plus") }
            .buttonStyle(SoftButton())
            .popover(isPresented: $writing, arrowEdge: .bottom) { AddRequest(store: store) { writing = false }.environment(\.onSky, false).themed() }
    }

    private func detail(_ q: Wire.Asked, _ r: Wire.Requests) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 8) {
                        AgentMark(id: q.agent.id, name: q.agent.name, size: 22)
                        Text("You asked \(q.agent.name) · \(Moment.ago(q.createdAt))").foregroundStyle(palette.ink2)
                    }
                    Text(q.text).font(.system(size: q.text.count > 160 ? 14 : 18, weight: .semibold)).lineSpacing(2).lineLimit(16).fixedSize(horizontal: false, vertical: true)
                    if q.redacted { Text("A secret was taken out of this text.").foregroundStyle(palette.ink2) }
                }
                VStack(alignment: .leading, spacing: 10) {
                    SectionLabel("What was done")
                    if q.results.isEmpty { Text(q.state == .nothing ? "\(q.agent.name) reported no work, and git shows no change." : "\(q.agent.name) has not said yet.").foregroundStyle(palette.ink2) }
                    ForEach(Array(q.results.enumerated()), id: \.offset) { _, x in result(x, q) }
                }
                if let receipt = store.receipt { ReceiptPart(receipt: receipt).id(receipt.seq) }
                if !r.unattributed.isEmpty {
                    VStack(alignment: .leading, spacing: 5) {
                        SectionLabel("Changed, and no agent said why")
                        ForEach(r.unattributed, id: \.self) { u in Text(u.files.joined(separator: "\n")).font(.system(size: 12, design: .monospaced)).foregroundStyle(palette.ink2) }
                    }
                }
                Text("Files are compared with git. Whether the work is right is for you to judge.").font(.system(size: 12)).foregroundStyle(palette.ink3)
                if !r.capture { Button("Save what I ask my agents") { Task { await store.set(capture: true) } }.buttonStyle(SoftButton()) }
            }
            .textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(24)
        }
    }

    private func result(_ r: Wire.Asked.Result, _ q: Wire.Asked) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Text(r.text).fontWeight(.medium).fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                Tag(r.tag, r.kind != .said ? .amber : !r.files.isEmpty && r.files.allSatisfy { $0.confirmed == true } ? .green : .gray)
            }
            ForEach(r.files.prefix(8), id: \.self) { f in
                HStack(spacing: 7) {
                    if r.kind == .said {
                        Image(systemName: f.confirmed == true ? "checkmark" : f.confirmed == false ? "xmark" : "questionmark").font(.system(size: 9, weight: .bold)).foregroundStyle(f.confirmed == true ? palette.green : palette.ink3).frame(width: 12)
                            .accessibilityLabel(f.confirmed == true ? "Changed:" : f.confirmed == false ? "Not changed:" : "Git cannot tell:")
                    }
                    Text(f.path).font(.system(size: 12, design: .monospaced)).foregroundStyle(palette.ink2).lineLimit(1).truncationMode(.middle).help(f.path)
                }
            }
            if r.files.count > 8 { Text("and \(r.files.count - 8) more").font(.system(size: 12)).foregroundStyle(palette.ink2) }
            if r.change != nil || r.undo != nil {
                HStack(spacing: 8) {
                    if let id = r.change { Button("Open \(id)") { Task { await store.show(change: id) } }.buttonStyle(SoftButton(height: 28)) }
                    if let undo = r.undo {
                        Button("Copy a message to undo it") {
                            NSPasteboard.general.clearContents()
                            NSPasteboard.general.setString(undo, forType: .string)
                            store.said = "Message copied. Paste it to \(q.agent.name)."
                        }
                        .buttonStyle(SoftButton(height: 28))
                        .help(undo)
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .well()
        .accessibilityElement(children: .contain)
    }

    private func empty(_ r: Wire.Requests) -> some View {
        VStack(spacing: 0) {
            // A receipt can be there without any request.
            if let receipt = store.receipt { ReceiptPart(receipt: receipt).padding(24) }
            Empty(title: r.capture ? "No requests yet" : "Compare what you asked with what was done", text: r.capture ? "The next thing you ask an agent shows up here." : "changehop can save what you type to your agents. It stays on this Mac, and secrets are taken out.") {
                if !r.capture { Button("Save what I ask my agents") { Task { await store.set(capture: true) } }.buttonStyle(SoftButton(kind: .main, height: 34)) }
            }
        }
    }
}

/// What was checked when the agent said it was done. Never that the work is right.
private struct ReceiptPart: View {
    @Environment(\.palette) private var palette
    let receipt: Wire.Receipt

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                SectionLabel("Checked when \(receipt.agent.name) said it was done, \(Moment.ago(receipt.createdAt))")
                if receipt.running { ProgressView().controlSize(.mini).accessibilityLabel("Your commands still run") }
            }
            ForEach(receipt.look, id: \.self) { l in
                Checked(false, l.text)
                if !l.lines.isEmpty {
                    Text(l.lines.joined(separator: "\n"))
                        .font(.system(size: 12, design: .monospaced)).foregroundStyle(palette.ink2).lineLimit(8)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(10)
                        .well()
                        .padding(.leading, 21)
                }
            }
            ForEach(receipt.proven, id: \.self) { Checked(true, $0) }
            ForEach(receipt.notProven, id: \.self) { Checked(nil, $0) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain)
    }
}

extension Wire.Asked.State {
    var color: Tag.Kind {
        switch self {
        case .reported: .blue
        case .extra, .unsaid: .amber
        case .open, .nothing: .gray
        }
    }
}

private struct AddRequest: View {
    @Environment(\.palette) private var palette
    let store: Store
    let close: () -> Void
    @State private var agent = ""
    @State private var text = ""
    @State private var saving = false

    var body: some View {
        let agents = store.project?.agents ?? []
        VStack(alignment: .leading, spacing: 12) {
            Text("What did you ask?").font(.system(size: 15, weight: .semibold))
            Picker("Agent", selection: $agent) { ForEach(agents) { Text($0.name).tag($0.id) } }.labelsHidden()
            Field("For example: let people cancel an order", text: $text, lines: 3...8)
            Text("This only records it. Ask the agent in its own window.").font(.system(size: 12)).foregroundStyle(palette.ink2).fixedSize(horizontal: false, vertical: true)
            if let trouble = store.trouble { TroubleNote(trouble: trouble) }
            HStack {
                Spacer()
                Button("Cancel", action: close).buttonStyle(SoftButton()).keyboardShortcut(.cancelAction)
                Button("Add") {
                    saving = true
                    Task {
                        if await store.add(request: text, agent: agent) { close() }
                        saving = false
                    }
                }
                .buttonStyle(SoftButton(kind: .main))
                .keyboardShortcut(.defaultAction)
                .disabled(saving || agent.isEmpty || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        }
        .padding(18)
        .frame(width: 360)
        .background(palette.paper)
        .onAppear { agent = agents.first?.id ?? "" }
    }
}
