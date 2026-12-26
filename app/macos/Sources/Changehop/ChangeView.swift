import ChangehopKit
import SwiftUI

struct ChangesView: View {
    @Environment(\.palette) private var palette
    let store: Store

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            ScreenHead(title: "Changes")
            if store.isLocked {
                LockedView(store: store)
            } else {
                SplitPane {
                    VStack(alignment: .leading, spacing: 8) {
                        Segments(selection: store.list, options: [(.waiting, "Waiting"), (.history, "Decided")]) { choice in Task { await store.show(list: choice) } }.padding(EdgeInsets(top: 12, leading: 12, bottom: 0, trailing: 12))
                        ScrollView {
                            LazyVStack(spacing: 2) { ForEach(store.cards) { row($0) } }.padding(.horizontal, 8).padding(.bottom, 12)
                        }
                    }
                } detail: {
                    if let change = store.change {
                        ChangeView(store: store, change: change).id(change.id)
                    } else if store.changeId != nil {
                        ProgressView().controlSize(.small).accessibilityLabel("Reading the change")
                    } else {
                        Empty(title: store.list == .waiting ? "Nothing is waiting" : "Nothing decided yet", text: store.list == .waiting ? "Changes your agents want to share stop here." : "What you approve or reject is listed here.")
                    }
                }
            }
        }
    }

    private func row(_ card: Wire.Card) -> some View {
        ChoiceRow(on: card.id == store.changeId) { Task { await store.show(change: card.id) } } label: {
            VStack(alignment: .leading, spacing: 4) {
                Text(brief(card.summary)).fontWeight(.medium).lineLimit(2)
                HStack(spacing: 6) {
                    Text("\(card.from.name) · \(Moment.ago(card.createdAt))").font(.system(size: 12)).foregroundStyle(palette.ink2).lineLimit(1)
                    Spacer(minLength: 0)
                    if store.list == .history { Tag(card.status.capitalized, card.status == "approved" ? .green : .gray).help(card.statusText) } else if card.contradicts?.isEmpty == false { Tag("Conflict", .amber) } else if card.breaking { Tag("Breaking", .red) }
                }
            }
        }
    }
}

struct ChangeView: View {
    @Environment(\.palette) private var palette
    let store: Store
    let change: Wire.Change

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    head
                    if let problem = change.approvalProblem { TroubleNote(trouble: Trouble(problem: problem, next: "If you want this change, read it and approve it now.")) }
                    ForEach(Array(change.contradictions.enumerated()), id: \.offset) { _, c in contradiction(c) }
                    what
                    if change.waits, let breaks = change.breaks, !breaks.isEmpty { broken(breaks) }
                    checked
                    if change.status == "approved" { goesTo }
                    more
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(24)
            }
            if decides { DecideBar(store: store, change: change) }
        }
    }

    /// Also one that is marked approved without the person's passphrase.
    private var decides: Bool { change.waits || change.approvalProblem != nil }

    private var head: some View {
        VStack(alignment: .leading, spacing: 9) {
            HStack(spacing: 8) {
                AgentMark(id: change.from.id, name: change.from.name, size: 22)
                Text("\(change.from.name) · \(Moment.ago(change.createdAt)) · \(change.id)").foregroundStyle(palette.ink2)
                // The endpoint or item that breaks says it itself.
                if change.breaking, !change.endpoints.contains(where: \.breaking), !change.items.contains(where: \.breaking) { Tag("Breaking", .red) }
                if change.canUndo { Tag("Approved automatically", .amber) }
            }
            Text(brief(change.summary)).font(.system(size: 19, weight: .semibold)).tracking(-0.2).fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
            if !change.waits { Text("\(change.statusText)\(change.rejectReason.map { ". Your note: \($0)" } ?? "")").foregroundStyle(palette.ink2) }
            if change.canUndo { Button("Undo this approval\u{2026}") { Task { await store.askUndo(change.id) } }.buttonStyle(SoftButton(kind: .danger)).disabled(store.isAsking) }
        }
        .textSelection(.enabled)
    }

    private func contradiction(_ c: Wire.Change.Contradiction) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Goes against \(c.id) from \(c.from.name)").fontWeight(.medium)
            Text(c.plain).foregroundStyle(palette.ink2).fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 14) {
                if change.waits {
                    Toggle("Choose this one\(c.status == "pending" ? ", reject \(c.id)" : " over \(c.id)")", isOn: Binding { store.over.contains(c.id) } set: { _ in store.toggle(over: c.id) }).toggleStyle(.checkbox)
                }
                Button("Open \(c.id)") { Task { await store.show(change: c.id) } }.buttonStyle(SoftButton(height: 28))
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.amberTint, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    }

    private func bullets(_ title: String?, _ lines: [(String, Bool)]) -> some View {
        VStack(alignment: .leading, spacing: 7) {
            if let title { SectionLabel(title) }
            ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                HStack(alignment: .firstTextBaseline, spacing: 9) {
                    Circle().fill(line.1 ? palette.red : palette.ink3).frame(width: 5, height: 5).accessibilityHidden(true)
                    Text(line.0).fixedSize(horizontal: false, vertical: true)
                    if line.1 { Tag("Breaking", .red) }
                }
            }
        }
        .textSelection(.enabled)
    }

    // MARK: What changed

    @State private var showsAll = false
    private static let (endpoints, items) = (6, 4)

    /// Breaking ones first: they are what the person decides about.
    @ViewBuilder private var what: some View {
        let endpoints = change.endpoints.filter(\.breaking) + change.endpoints.filter { !$0.breaking }
        let items = change.items.filter(\.breaking) + change.items.filter { !$0.breaking }
        let hidden = max(0, endpoints.count - Self.endpoints) + max(0, items.count - Self.items)
        if !endpoints.isEmpty || !items.isEmpty {
            VStack(alignment: .leading, spacing: 12) {
                if !endpoints.isEmpty {
                    VStack(spacing: 0) {
                        ForEach(Array(endpoints.prefix(showsAll ? endpoints.count : Self.endpoints).enumerated()), id: \.offset) { i, e in
                            if i > 0 { Line() }
                            EndpointDiff(endpoint: e, waits: change.waits)
                        }
                    }
                    .well()
                }
                if !items.isEmpty { bullets(nil, items.prefix(showsAll ? items.count : Self.items).map { ($0.text, $0.breaking) }) }
                if hidden > 0, !showsAll { Button("Show \(hidden) more") { showsAll = true }.buttonStyle(MoreButton()) }
            }
        }
    }

    // MARK: What breaks

    @State private var showsBreaks = false
    private static let breaks = 3

    private func broken(_ all: [Wire.Change.Break]) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("Breaks \(things(all.count, "place", "places"))").fontWeight(.medium).foregroundStyle(palette.red)
            ForEach(Array(all.prefix(showsBreaks ? all.count : Self.breaks).enumerated()), id: \.offset) { _, b in
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: "\(b.file):\(b.line)").font(.system(size: 12.5, design: .monospaced))
                    if showsBreaks { Text(sentence(b.message)).font(.system(size: 12)).foregroundStyle(palette.ink2) }
                }
                .fixedSize(horizontal: false, vertical: true)
                .help(sentence(b.message))
                .accessibilityElement(children: .combine)
            }
            Button(showsBreaks ? "Show less" : all.count > Self.breaks ? "Show all \(all.count)" : "Why") { showsBreaks.toggle() }.buttonStyle(MoreButton()).font(.system(size: 12))
        }
        .textSelection(.enabled)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .background(palette.redTint, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    }

    // MARK: Checks

    private var checked: some View {
        let v = change.verdict
        return VStack(alignment: .leading, spacing: 7) {
            ForEach(v.open, id: \.self) { Checked($0.ok, $0.text).help($0.why.map(sentence) ?? "") }
            if !v.fine.isEmpty { Checked(true, sentence(v.fine.map { $0.lowercased() }.joined(separator: ", "))) }
        }
    }

    // MARK: Who gets it

    private var goesTo: some View {
        VStack(alignment: .leading, spacing: 9) {
            SectionLabel("Sent to")
            if change.targets.isEmpty { Text("No agent").foregroundStyle(palette.ink2) } else {
                ForEach(change.targets, id: \.id) { t in
                    HStack(spacing: 10) {
                        target(t, !t.sent ? "Not sent" : change.applied.contains { $0.id == t.id } ? "Applied" : "Not applied yet", t.sent)
                        Spacer(minLength: 0)
                        if !t.sent { Button("Send\u{2026}") { Task { await store.askSend(to: t) } }.buttonStyle(SoftButton(height: 26)).accessibilityLabel("Send \(change.id) to \(t.name)") }
                    }
                    .help(t.sent ? t.how ?? "" : t.why)
                }
            }
        }
    }

    private func target(_ t: Wire.Change.Target, _ note: String?, _ on: Bool) -> some View {
        HStack(spacing: 9) {
            AgentMark(id: t.id, name: t.name, size: 24).opacity(on ? 1 : 0.5)
            Text(t.name).fontWeight(.medium)
            if let note { Text(note).font(.system(size: 12)).foregroundStyle(palette.ink2).fixedSize(horizontal: false, vertical: true) }
        }
    }

    // MARK: Code and details

    /// What waits behind Details, so that nobody has to open it to know.
    private var summed: String {
        [change.decisions.isEmpty ? nil : things(change.decisions.count, "decision", "decisions"), change.files.isEmpty ? nil : things(change.files.count, "file", "files")].compactMap { $0 }.joined(separator: ", ")
    }

    private func part(_ title: String, _ text: String) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            SectionLabel(title)
            Text(text).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
        }
    }

    private var more: some View {
        VStack(alignment: .leading, spacing: 10) {
            Button { Task { await store.toggleCode() } } label: {
                HStack(spacing: 6) {
                    Image(systemName: "chevron.right").font(.system(size: 10, weight: .bold)).rotationEffect(.degrees(store.code == nil ? 0 : 90)).accessibilityHidden(true)
                    Text("Code").fontWeight(.medium)
                }
                .foregroundStyle(palette.ink2).padding(.vertical, 4).contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityValue(store.code == nil ? "Closed" : "Open")
            if let code = store.code {
                if let note = code.note { Text(note).foregroundStyle(palette.ink2) }
                ForEach(code.files, id: \.path) { DiffCard(file: $0) }
            }
            Details(more: summed) {
                VStack(alignment: .leading, spacing: 14) {
                    if brief(change.summary) != change.summary { part("In full", change.summary) }
                    if let reason = change.reason { part("Why", reason) }
                    if !change.decisions.isEmpty { bullets("Decisions", change.decisions.map { d in (d.why.map { "\(d.decision). \($0)" } ?? d.decision, false) }) }
                    if !change.drafts.isEmpty { bullets("Includes", change.drafts.map { ("\($0.id): \($0.summary)", false) }) }
                    if !change.replaces.isEmpty { bullets("Replaces", change.replaces.map { ("\($0.id): \($0.summary)", false) }) }
                    let unknown = change.verdict.open.filter { $0.why != nil }
                    if !unknown.isEmpty { bullets("Not checked", unknown.map { ("\($0.text): \($0.why!)", false) }) }
                    bullets("Files", change.files.map { ($0, false) })
                    if let branch = change.branch { bullets("Branch", [("\(branch), \(change.commit.map { "commit \($0.prefix(7))" } ?? "no commit yet")\(change.uncommitted == true ? ", with uncommitted changes" : "")", false)]) }
                    if let from = store.code?.from { Text("The code is compared with \(from).").foregroundStyle(palette.ink2) }
                }
            }
        }
    }
}

/// One endpoint: its line, and the fields that changed. A press shows every field.
struct EndpointDiff: View {
    @Environment(\.palette) private var palette
    let endpoint: Wire.Endpoint
    let waits: Bool
    @State private var open = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button { open.toggle() } label: {
                HStack(spacing: 10) {
                    Image(systemName: "chevron.right").font(.system(size: 9, weight: .bold)).foregroundStyle(palette.ink3).rotationEffect(.degrees(open ? 90 : 0)).accessibilityHidden(true)
                    Text(verbatim: "\(endpoint.method) \(endpoint.path)").font(.system(size: 12.5, weight: .medium, design: .monospaced)).lineLimit(open ? nil : 1).truncationMode(.middle).multilineTextAlignment(.leading)
                    Spacer(minLength: 8)
                    if endpoint.breaking { Tag("Breaking", .red) } else if !endpoint.changed.isEmpty { Tag("Changed", .blue) }
                }
                .padding(.horizontal, 14)
                .frame(minHeight: 38)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .help(endpoint.standing(waits: waits) ?? "")
            .accessibilityValue(open ? "Open" : "Closed")
            if open {
                VStack(alignment: .leading, spacing: 10) {
                    if endpoint.request.fields?.isEmpty != true { shape("Request", endpoint.request) }
                    shape("Response", endpoint.response)
                    // Field by field it says itself what is different.
                    if endpoint.request.fields == nil || endpoint.response.fields == nil, let note = endpoint.note { Text(note).font(.system(size: 12)).foregroundStyle(palette.ink2).fixedSize(horizontal: false, vertical: true).padding(.horizontal, 14) }
                }
                .padding(.bottom, 12)
            } else if !endpoint.changed.isEmpty {
                VStack(spacing: 0) { ForEach(Array(endpoint.changed.enumerated()), id: \.offset) { _, f in field(f) } }.padding(.bottom, 10)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func shape(_ title: String, _ shape: Wire.Shape) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            SectionLabel(title).padding(EdgeInsets(top: 0, leading: 14, bottom: 4, trailing: 14))
            if let fields = shape.fields {
                if fields.isEmpty { Text("Nothing").foregroundStyle(palette.ink2).padding(.horizontal, 14) }
                ForEach(Array(fields.enumerated()), id: \.offset) { _, f in field(f) }
            } else {
                Text(shape.text).font(.system(size: 12.5, design: .monospaced)).foregroundStyle(palette.ink2).textSelection(.enabled).fixedSize(horizontal: false, vertical: true).padding(.horizontal, 14)
            }
        }
    }

    @ViewBuilder private func field(_ f: Wire.Field) -> some View {
        // Without an earlier version there is nothing to mark.
        switch endpoint.comparedWith == nil ? .same : f.state {
        case .same: row(" ", f.name, f.type, "")
        case .added: row("+", f.name, f.type, "added")
        case .removed: row("-", f.name, f.type, "removed")
        case .changed:
            row("-", f.name, f.was ?? f.type, "was")
            row("+", f.name, f.type, "is now")
        }
    }

    private func row(_ sign: String, _ name: String, _ type: String, _ say: String) -> some View {
        let color = sign == "+" ? palette.green : sign == "-" ? palette.red : palette.ink2
        return HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text(verbatim: sign).frame(width: 9)
            // Opened, it is the place to read all of it.
            Text(verbatim: "\(name): \(type)").lineLimit(open ? nil : 1).truncationMode(.tail).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .font(.system(size: 12.5, design: .monospaced))
        .foregroundStyle(color)
        .padding(.horizontal, 14)
        .padding(.vertical, 3)
        .background(sign == "+" ? palette.greenTint : sign == "-" ? palette.redTint : .clear)
        .help("\(name): \(type)")
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(name), \(type)\(say.isEmpty ? "" : ", \(say)")")
    }
}

struct DiffCard: View {
    @Environment(\.palette) private var palette
    let file: Wire.Code.File

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(file.path).font(.system(size: 12, weight: .semibold, design: .monospaced))
            if let note = file.note { Text(note).font(.system(size: 12)).foregroundStyle(palette.ink2) }
            if let lines {
                ScrollView(.horizontal) {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                            Text(line.isEmpty ? " " : line)
                                .font(.system(size: 12, design: .monospaced))
                                .foregroundStyle(line.hasPrefix("+") ? palette.green : line.hasPrefix("-") ? palette.red : line.hasPrefix("@@") ? palette.brandText : palette.ink2)
                                .padding(.vertical, 1.5)
                                .fixedSize()
                        }
                    }
                    .textSelection(.enabled)
                }
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .well()
    }

    /// Without git's own header lines: the path is above.
    private var lines: [Substring]? {
        guard let diff = file.diff else { return nil }
        let all = diff.split(separator: "\n", omittingEmptySubsequences: false)
        return Array(all[(all.firstIndex { $0.hasPrefix("@@") } ?? 0)...])
    }
}

/// Who gets it, and the two answers. The note for a rejection comes after the first press on Reject.
struct DecideBar: View {
    @Environment(\.palette) private var palette
    @Bindable var store: Store
    let change: Wire.Change
    @FocusState private var writing: Bool

    var body: some View {
        VStack(spacing: 0) {
            Line()
            Group {
                if change.waits, store.isRejecting {
                    HStack(spacing: 9) {
                        TextField("Why? (optional)", text: $store.rejectNote).modifier(Field.Box()).focused($writing).onSubmit { Task { await store.reject() } }.accessibilityLabel("Note for \(change.from.name)")
                        Button("Cancel") { store.isRejecting = false }.buttonStyle(SoftButton(height: 34)).keyboardShortcut(.cancelAction)
                        reject
                    }
                    .onAppear { writing = true }
                } else {
                    // In a small window the agents go above the buttons.
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 9) { receivers(true); Spacer(minLength: 12); answers }
                        VStack(alignment: .leading, spacing: 11) { receivers(true); HStack(spacing: 9) { Spacer(minLength: 0); answers } }
                        VStack(alignment: .leading, spacing: 11) { receivers(false); HStack(spacing: 9) { Spacer(minLength: 0); answers } }
                    }
                }
            }
            .disabled(store.isAsking || store.ask != nil)
            .padding(EdgeInsets(top: 12, leading: 24, bottom: 14, trailing: 24))
        }
    }

    @ViewBuilder private func receivers(_ named: Bool) -> some View {
        if change.waits {
            if change.targets.isEmpty {
                Text("No other agent here").foregroundStyle(palette.ink2)
            } else {
                HStack(spacing: 14) {
                    Text("Send to").foregroundStyle(palette.ink2)
                    ForEach(change.targets, id: \.id) { t in
                        let on = store.receivers?.contains(t.id) ?? t.sent
                        Toggle(isOn: Binding { on } set: { _ in store.toggle(receiver: t.id) }) {
                            HStack(spacing: 6) {
                                AgentMark(id: t.id, name: t.name, size: 22)
                                if named { Text(t.name).fontWeight(.medium) }
                            }
                            .opacity(on ? 1 : 0.5)
                        }
                            .toggleStyle(.checkbox).help("\(t.name). \(sentence(t.sent ? t.how ?? t.why : t.why))").accessibilityLabel(t.name)
                    }
                }
                .fixedSize()
            }
        }
    }

    @ViewBuilder private var answers: some View {
        if change.waits { reject }
        approve
    }

    private var reject: some View {
        Button("Reject") { Task { await store.reject() } }.buttonStyle(SoftButton(kind: .danger, height: 34)).help("Reject (\u{2318}\u{232B})")
    }

    private var approve: some View {
        Button { Task { await store.askApprove() } } label: { Label("Approve", systemImage: "touchid") }.buttonStyle(SoftButton(kind: .main, height: 34)).help("\(sends ? "Approve and send" : "Approve, and send it to nobody") (\u{2318}\u{21A9})")
    }

    private var sends: Bool { store.receivers.map { !$0.isEmpty } ?? change.targets.contains(where: \.sent) }
}
