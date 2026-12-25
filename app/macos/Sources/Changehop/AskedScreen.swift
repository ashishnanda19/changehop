import AppKit
import ChangehopKit
import SwiftUI

/// Each request, what the agent says came of it, and what nobody asked for.
struct AskedScreen: View {
    @Environment(\.palette) private var palette
    let store: Store
    @State private var writing = false

    var body: some View {
        if store.isLocked {
            LockedView(store: store)
        } else if let r = store.requests {
            VStack(alignment: .leading, spacing: 14) {
                if r.asked.isEmpty {
                    if let receipt = store.receipt { ReceiptCard(receipt: receipt) }
                    empty(r)
                } else {
                    HStack(alignment: .top, spacing: 26) {
                        list(r).frame(width: 236)
                        if let q = store.request { AskedMap(store: store, asked: q, receipt: store.receipt).id("\(q.id) \(q.results.count)") }
                    }
                    notes(r)
                }
            }
            .padding(EdgeInsets(top: 0, leading: 28, bottom: 18, trailing: 28))
        } else {
            ProgressView().controlSize(.small).accessibilityLabel("Reading the requests")
        }
    }

    private func list(_ r: Wire.Requests) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            addButton
            ScrollView {
                LazyVStack(spacing: 8) {
                    ForEach(r.asked) { q in
                        ChoiceRow(on: q.id == store.request?.id) { store.show(request: q.id) } label: {
                            VStack(alignment: .leading, spacing: 6) {
                                Text("\(q.agent.name) · \(Moment.ago(q.createdAt))").font(.system(size: 12)).foregroundStyle(palette.ink2)
                                Text(q.text).fontWeight(.semibold).lineLimit(2)
                                Tag(q.tag, q.state.color)
                            }
                        }
                    }
                    if r.older > 0 { Text("\(things(r.older, "older request is", "older requests are")) in `changehop requests`.").font(.system(size: 12)).foregroundStyle(palette.ink2).padding(8) }
                }
                .padding(.trailing, 4)
            }
        }
    }

    private var addButton: some View {
        Button { writing = true } label: { Label("Add a request", systemImage: "plus") }
            .buttonStyle(SoftButton())
            .popover(isPresented: $writing, arrowEdge: .bottom) { AddRequest(store: store) { writing = false }.themed() }
    }

    @ViewBuilder private func notes(_ r: Wire.Requests) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            ForEach(r.unattributed, id: \.self) { u in
                Text("Also changed in \(URL(fileURLWithPath: u.worktree).lastPathComponent), and no agent said why: \(u.files.joined(separator: ", ")).")
            }
            HStack(spacing: 10) {
                Text("changehop compares files with git. It cannot judge what a change means.")
                if !r.capture {
                    Text("It saves only the requests you type here.")
                    Button("Save what I ask my agents") { Task { await store.set(capture: true) } }.buttonStyle(.link)
                }
            }
        }
        .font(.system(size: 12))
        .foregroundStyle(palette.ink2)
        .fixedSize(horizontal: false, vertical: true)
    }

    private func empty(_ r: Wire.Requests) -> some View {
        VStack(spacing: 12) {
            LogoMark().frame(width: 110, height: 110)
            Text(r.capture ? "No requests yet" : "See what you asked next to what was done").font(.system(size: 26, weight: .bold)).tracking(-0.5).multilineTextAlignment(.center)
            Text(r.capture ? "changehop saves what you ask your agents. The next thing you ask shows up here." : "changehop can save what you type to your agents and compare it with what they say they did and what git shows. It stays on this Mac, and secrets are taken out.")
                .foregroundStyle(palette.ink2).multilineTextAlignment(.center).frame(width: 430)
            HStack(spacing: 10) {
                if !r.capture { Button("Save what I ask my agents") { Task { await store.set(capture: true) } }.buttonStyle(SoftButton(kind: .main, height: 40)) }
                addButton
            }
            .padding(.top, 4)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

/// What to look at first, then what is proven and what is not. The card says what was checked, never that the work is right.
private struct ReceiptCard: View {
    @Environment(\.palette) private var palette
    let receipt: Wire.Receipt

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Text("When \(receipt.agent.name) said it was done").font(.system(size: 14, weight: .semibold))
                Text(Moment.ago(receipt.createdAt)).font(.system(size: 12)).foregroundStyle(palette.ink2)
                Spacer(minLength: 0)
                if receipt.running {
                    ProgressView().controlSize(.small)
                    Text("Running your commands").font(.system(size: 12)).foregroundStyle(palette.ink2)
                } else if receipt.look.isEmpty {
                    Tag("Nothing stands out", .gray)
                } else {
                    Tag("\(things(receipt.look.count, "thing", "things")) to look at", .amber)
                }
            }
            ForEach(receipt.look, id: \.self) { l in
                line("exclamationmark", palette.amber, l.text, bold: true)
                if !l.lines.isEmpty {
                    Text(l.lines.joined(separator: "\n"))
                        .font(.system(size: 12, design: .monospaced)).foregroundStyle(palette.ink2).lineLimit(8).textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(10)
                        .background(palette.field, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                        .padding(.leading, 20)
                }
            }
            ForEach(receipt.proven, id: \.self) { line("checkmark", palette.green, $0) }
            Text("Not proven").font(.system(size: 12, weight: .semibold)).foregroundStyle(palette.ink2).padding(.top, 2)
            ForEach(receipt.notProven, id: \.self) { line("minus", palette.ink3, $0) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16)
        .card()
        .accessibilityElement(children: .contain)
    }

    private func line(_ symbol: String, _ color: Color, _ text: String, bold: Bool = false) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: symbol).font(.system(size: 10, weight: .bold)).foregroundStyle(color).frame(width: 12).accessibilityHidden(true)
            Text(said: text).font(.system(size: 13, weight: bold ? .semibold : .regular)).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
        }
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

/// A row in a list where one is chosen.
struct ChoiceRow<Label: View>: View {
    @Environment(\.palette) private var palette
    let on: Bool
    let choose: () -> Void
    @ViewBuilder let label: Label

    var body: some View {
        Button(action: choose) { label.multilineTextAlignment(.leading).padding(12) }
            .buttonStyle(RowButton(radius: 14))
            .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(on ? palette.brandText : .clear, lineWidth: 1.5))
            .accessibilityAddTraits(on ? .isSelected : [])
    }
}

/// The request, and a line to each thing the agent did for it. Work nobody asked for has no line.
private struct AskedMap: View {
    @Environment(\.palette) private var palette
    @Environment(\.accessibilityReduceMotion) private var still
    let store: Store
    let asked: Wire.Asked
    let receipt: Wire.Receipt?
    @State private var drawn = false

    var body: some View {
        GeometryReader { box in
            ScrollView {
                if let receipt { ReceiptCard(receipt: receipt).id(receipt.seq).padding(.bottom, 22) }
                HStack(alignment: .center, spacing: box.size.width < 560 ? 44 : 72) {
                    request.frame(width: min(230, box.size.width * 0.35)).anchorPreference(key: Spots.self, value: .bounds) { [-1: $0] }
                    VStack(spacing: 12) {
                        if asked.results.isEmpty { nothing }
                        ForEach(Array(asked.results.enumerated()), id: \.offset) { i, r in
                            result(r).rises(i + 1).anchorPreference(key: Spots.self, value: .bounds) { [i: $0] }
                        }
                    }
                    .frame(maxWidth: .infinity)
                }
                .backgroundPreferenceValue(Spots.self) { spots in GeometryReader { g in threads(spots, g) } }
                .frame(maxWidth: .infinity, minHeight: receipt == nil ? box.size.height : nil)
            }
            .scrollBounceBehavior(.basedOnSize)
        }
        .onAppear { drawn = true }
    }

    private func threads(_ spots: [Int: Anchor<CGRect>], _ g: GeometryProxy) -> some View {
        ForEach(Array(asked.results.enumerated()), id: \.offset) { i, r in
            if r.kind != .extra, let from = spots[-1].map({ g[$0] }), let to = spots[i].map({ g[$0] }) {
                let sure = r.kind == .said && !r.files.isEmpty && r.files.allSatisfy { $0.confirmed == true }
                Thread(from: CGPoint(x: from.maxX, y: from.midY), to: CGPoint(x: to.minX, y: to.midY))
                    .trim(from: 0, to: drawn || still ? 1 : 0)
                    .stroke(sure ? palette.green : palette.ink3, style: StrokeStyle(lineWidth: 2.5, lineCap: .round, dash: sure ? [] : [2, 7]))
                    .animation(still ? nil : .easeOut(duration: 0.55).delay(Double(min(i, 6)) * 0.13), value: drawn)
            }
        }
        .accessibilityHidden(true)
    }

    private var request: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                AgentMark(id: asked.agent.id, name: asked.agent.name, size: 24)
                Text("You asked \(asked.agent.name)").font(.system(size: 12)).opacity(0.92)
            }
            Text(asked.text).font(.system(size: asked.text.count > 160 ? 13 : 15.5, weight: .semibold)).lineSpacing(2).lineLimit(16).textSelection(.enabled)
            if asked.redacted { Text("A secret was taken out of this text.").font(.system(size: 12)).opacity(0.92) }
        }
        .fixedSize(horizontal: false, vertical: true)
        .foregroundStyle(.white)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(18)
        .background(palette.brand, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
        .accessibilityElement(children: .combine)
    }

    private var nothing: some View {
        VStack(alignment: .leading, spacing: 6) {
            Tag(asked.tag, .gray)
            Text(asked.state == .nothing ? "\(asked.agent.name) reported no work for this, and git shows no change after it." : "\(asked.agent.name) has not said what it did for this yet.").foregroundStyle(palette.ink2).fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(18)
        .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(palette.line, style: StrokeStyle(lineWidth: 1.5, dash: [5, 5])))
    }

    private func result(_ r: Wire.Asked.Result) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Tag(r.tag, r.kind != .said ? .amber : !r.files.isEmpty && r.files.allSatisfy { $0.confirmed == true } ? .green : .gray)
            Text(r.text).font(.system(size: 14, weight: .semibold)).fixedSize(horizontal: false, vertical: true)
            if !r.files.isEmpty {
                VStack(alignment: .leading, spacing: 3) {
                    ForEach(r.files.prefix(8), id: \.self) { f in
                        HStack(spacing: 6) {
                            if r.kind == .said {
                                Image(systemName: f.confirmed == true ? "checkmark" : f.confirmed == false ? "xmark" : "questionmark").font(.system(size: 9, weight: .bold)).foregroundStyle(f.confirmed == true ? palette.green : palette.ink3).frame(width: 12)
                                    .accessibilityLabel(f.confirmed == true ? "Changed:" : f.confirmed == false ? "Not changed:" : "Git cannot tell:")
                            }
                            Text(f.path).font(.system(size: 12, design: .monospaced)).foregroundStyle(palette.ink2).lineLimit(1).truncationMode(.middle).help(f.path)
                        }
                    }
                    if r.files.count > 8 { Text("and \(r.files.count - 8) more").font(.system(size: 12)).foregroundStyle(palette.ink2) }
                }
            }
            if r.change != nil || r.undo != nil {
                let buttons = Group {
                    if let id = r.change { Button("Open \(id)") { Task { await store.show(change: id) } }.buttonStyle(SoftButton(height: 28)) }
                    if let undo = r.undo {
                        Button("Copy undo message") {
                            NSPasteboard.general.clearContents()
                            NSPasteboard.general.setString(undo, forType: .string)
                            store.said = "Message copied. Paste it to \(asked.agent.name)."
                        }
                        .buttonStyle(SoftButton(height: 28))
                        .help(undo)
                    }
                }
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 8) { buttons }
                    VStack(alignment: .leading, spacing: 6) { buttons }
                }
                .padding(.top, 2)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16)
        .card()
        .overlay { if r.kind == .extra { RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(palette.amber.opacity(0.45)) } }
        .accessibilityElement(children: .contain)
    }
}

private struct Spots: PreferenceKey {
    static var defaultValue: [Int: Anchor<CGRect>] { [:] }
    static func reduce(value: inout [Int: Anchor<CGRect>], nextValue: () -> [Int: Anchor<CGRect>]) { value.merge(nextValue()) { $1 } }
}

private struct Thread: Shape {
    let from, to: CGPoint
    func path(in rect: CGRect) -> Path {
        Path { p in
            p.move(to: from)
            let mid = (from.x + to.x) / 2
            p.addCurve(to: to, control1: CGPoint(x: mid, y: from.y), control2: CGPoint(x: mid, y: to.y))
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
            Text("This only records it here. Ask the agent yourself, in its own app.").font(.system(size: 12)).foregroundStyle(palette.ink2).fixedSize(horizontal: false, vertical: true)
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
        .background(palette.sheet)
        .onAppear { agent = agents.first?.id ?? "" }
    }
}
