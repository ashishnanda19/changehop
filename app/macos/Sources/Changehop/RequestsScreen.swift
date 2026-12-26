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
            ScreenHead(title: "Requests") { if !store.isLocked { addButton } }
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
                            Text(brief(q.text)).fontWeight(.medium).lineLimit(2)
                            HStack(spacing: 6) {
                                Text("\(q.agent.name) · \(Moment.ago(q.createdAt))").font(.system(size: 12)).foregroundStyle(palette.ink2).lineLimit(1)
                                Spacer(minLength: 0)
                                // Reported is what one expects: only the rest gets a word.
                                if q.state != .reported { Tag(q.tag, q.state.color) }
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
        Button { writing = true } label: { Label("Add", systemImage: "plus") }
            .buttonStyle(SoftButton())
            .popover(isPresented: $writing, arrowEdge: .bottom) { AddRequest(store: store) { writing = false }.environment(\.onSky, false).themed() }
    }

    private func detail(_ q: Wire.Asked, _ r: Wire.Requests) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 8) {
                        AgentMark(id: q.agent.id, name: q.agent.name, size: 22)
                        Text("\(q.agent.name) · \(Moment.ago(q.createdAt))\(q.by == "changehop" ? " · started by changehop" : "")").foregroundStyle(palette.ink2)
                    }
                    LongText(text: q.text, size: 19, limit: 70)
                    if q.redacted { Text("A secret was taken out.").foregroundStyle(palette.ink2) }
                }
                if q.results.isEmpty {
                    Text(q.state == .nothing ? "Nothing was done: no report, and no change in git." : "Not reported yet.").foregroundStyle(palette.ink2)
                } else {
                    VStack(spacing: 0) {
                        ForEach(Array(q.ordered.enumerated()), id: \.offset) { i, r in
                            if i > 0 { Line() }
                            ResultRow(store: store, result: r, agent: q.agent.name)
                        }
                    }
                    .well()
                }
                if let receipt = store.receipt { ReceiptPart(receipt: receipt).id(receipt.seq) }
                if !r.unattributed.isEmpty {
                    VStack(alignment: .leading, spacing: 5) {
                        SectionLabel("Changed, and no agent said why")
                        ForEach(r.unattributed, id: \.self) { u in Text(u.files.joined(separator: "\n")).font(.system(size: 12, design: .monospaced)).foregroundStyle(palette.ink2) }
                    }
                }
                if !r.capture { Button("Save what I ask my agents") { Task { await store.set(capture: true) } }.buttonStyle(SoftButton()) }
            }
            .textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(24)
        }
    }

    private func empty(_ r: Wire.Requests) -> some View {
        VStack(spacing: 0) {
            // A receipt can be there without any request.
            if let receipt = store.receipt { ReceiptPart(receipt: receipt).padding(24) }
            Empty(title: r.capture ? "No requests yet" : "Compare what you asked with what was done", text: r.capture ? "What you ask an agent shows up here." : "Save what you type to your agents. It stays on this Mac, without secrets.") {
                if !r.capture { Button("Save what I ask my agents") { Task { await store.set(capture: true) } }.buttonStyle(SoftButton(kind: .main, height: 34)) }
            }
        }
    }
}

/// One thing the agent did: its line. A press shows its full words, the files and what can be done about it.
private struct ResultRow: View {
    @Environment(\.palette) private var palette
    let store: Store
    let result: Wire.Asked.Result
    let agent: String
    @State private var open: Bool
    @State private var allFiles = false
    private static let files = 5

    init(store: Store, result: Wire.Asked.Result, agent: String) {
        (self.store, self.result, self.agent) = (store, result, agent)
        _open = State(initialValue: result.isOpen)
    }

    private var title: String { brief(result.text, atMost: 60) }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button { open.toggle() } label: {
                HStack(spacing: 10) {
                    mark
                    Text(title).fontWeight(.medium).lineLimit(2).multilineTextAlignment(.leading)
                    Spacer(minLength: 0)
                    if result.kind == .extra || (result.kind == .said && result.shown != true) { Tag(result.tag, result.isOpen ? .amber : .gray) } else if !open { Text(things(result.files.count, "file", "files")).font(.system(size: 12)).foregroundStyle(palette.ink3) }
                    Image(systemName: "chevron.right").font(.system(size: 9, weight: .bold)).foregroundStyle(palette.ink3).rotationEffect(.degrees(open ? 90 : 0)).accessibilityHidden(true)
                }
                .padding(.horizontal, 14).frame(minHeight: 40).padding(.vertical, 3).contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityValue(open ? "Open" : "Closed")
            if open { inside.padding(EdgeInsets(top: 0, leading: 38, bottom: 14, trailing: 14)) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var mark: some View {
        let (name, color, said) = result.kind != .said ? ("exclamationmark", palette.amber, "Look at this:") : result.shown == true ? ("checkmark", palette.green, "Git shows it:") : result.shown == false ? ("xmark", palette.amber, "Git does not show it:") : ("questionmark", palette.ink3, "Not known:")
        return Image(systemName: name).font(.system(size: 10, weight: .bold)).foregroundStyle(color).frame(width: 14).accessibilityLabel(said)
    }

    private var inside: some View {
        // What git does not show comes first, and is always there.
        let doubt = result.kind == .said ? result.files.filter { $0.confirmed == false } : []
        let rest = result.files.filter { !doubt.contains($0) }
        let shown = allFiles ? doubt + rest : doubt + rest.prefix(max(0, Self.files - doubt.count))
        return VStack(alignment: .leading, spacing: 8) {
            if title != result.text { Text(result.text).lineSpacing(2).foregroundStyle(palette.ink2).fixedSize(horizontal: false, vertical: true) }
            ForEach(shown, id: \.self) { f in
                HStack(spacing: 8) {
                    Text(f.path).font(.system(size: 12, design: .monospaced)).foregroundStyle(palette.ink2).lineLimit(1).truncationMode(.middle).help(f.path)
                    if result.kind == .said, f.confirmed == false { Text("not changed").font(.system(size: 12)).foregroundStyle(palette.amber) }
                }
            }
            if result.files.count > shown.count { Button("Show all \(result.files.count) files") { allFiles = true }.buttonStyle(MoreButton()).font(.system(size: 12)) }
            if result.change != nil || result.undo != nil {
                HStack(spacing: 8) {
                    if let id = result.change { Button("Open \(id)") { Task { await store.show(change: id) } }.buttonStyle(SoftButton(height: 28)) }
                    if let undo = result.undo {
                        Button("Copy undo message") {
                            NSPasteboard.general.clearContents()
                            NSPasteboard.general.setString(undo, forType: .string)
                            store.said = "Message copied. Paste it to \(agent)."
                        }
                        .buttonStyle(SoftButton(height: 28))
                        .help(undo)
                    }
                }
            }
        }
        .textSelection(.enabled)
    }
}

/// What was checked when the agent said it was done. Never that the work is right.
private struct ReceiptPart: View {
    @Environment(\.palette) private var palette
    let receipt: Wire.Receipt

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                SectionLabel("Checks · \(Moment.ago(receipt.createdAt))")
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
            ForEach(receipt.notProven, id: \.self) { Checked(nil, $0) }
            if !receipt.proven.isEmpty { Details(title: things(receipt.proven.count, "check is fine", "checks are fine")) { VStack(alignment: .leading, spacing: 7) { ForEach(receipt.proven, id: \.self) { Checked(true, $0) } } } }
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
            Text("This only notes it. The agent is not asked.").font(.system(size: 12)).foregroundStyle(palette.ink2).fixedSize(horizontal: false, vertical: true)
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
