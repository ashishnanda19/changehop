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
                        Empty(title: store.list == .waiting ? "Nothing is waiting" : "Nothing decided yet", text: "When an agent changes something the others need to know, it stops here for your yes.")
                    }
                }
            }
        }
    }

    private func row(_ card: Wire.Card) -> some View {
        ChoiceRow(on: card.id == store.changeId) { Task { await store.show(change: card.id) } } label: {
            VStack(alignment: .leading, spacing: 4) {
                Text(card.summary).fontWeight(.medium).lineLimit(2)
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
                VStack(alignment: .leading, spacing: 20) {
                    head
                    if let problem = change.approvalProblem { TroubleNote(trouble: Trouble(problem: problem, next: "If you want this change, read it and approve it now.")) }
                    ForEach(Array(change.contradictions.enumerated()), id: \.offset) { _, c in contradiction(c) }
                    ForEach(Array(change.endpoints.enumerated()), id: \.offset) { _, e in EndpointDiff(endpoint: e, waits: change.waits) }
                    if !change.items.isEmpty { bullets(nil, change.items.map { ($0.text, $0.breaking) }) }
                    if change.waits { risks }
                    checked
                    goesTo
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
                if change.breaking { Tag("Breaking", .red) }
                if change.canUndo { Tag("Approved automatically", .amber) }
            }
            Text(change.summary).font(.system(size: 20, weight: .semibold)).tracking(-0.2).fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
            if let reason = change.reason { Text(reason).font(.system(size: 14)).foregroundStyle(palette.ink2).fixedSize(horizontal: false, vertical: true) }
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
                    Toggle("Choose this one\(c.status == "pending" ? ", and reject \(c.id)" : " over \(c.id)")", isOn: Binding { store.over.contains(c.id) } set: { _ in store.toggle(over: c.id) }).toggleStyle(.checkbox)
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

    // MARK: What breaks

    private var risks: some View {
        VStack(alignment: .leading, spacing: 9) {
            SectionLabel("What breaks")
            if let breaks = change.breaks {
                ForEach(Array(breaks.prefix(8).enumerated()), id: \.offset) { _, b in
                    VStack(alignment: .leading, spacing: 3) {
                        Text("\(b.file):\(b.line)").font(.system(size: 12.5, weight: .medium, design: .monospaced)).foregroundStyle(palette.red)
                        // The first sentence says what breaks; the rest is in the tooltip.
                        Text(sentence(b.message.components(separatedBy: ". ").first ?? b.message)).foregroundStyle(palette.ink2)
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 13)
                    .padding(.vertical, 9)
                    .background(palette.redTint, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                    .help(sentence(b.message))
                    .accessibilityElement(children: .combine)
                }
                if breaks.count > 8 { Text(said: "And \(breaks.count - 8) more: `\(store.command("check"))`").foregroundStyle(palette.ink2) }
                if breaks.isEmpty, change.breaksNote == nil { Checked(true, "No frontend code that breaks. Paths, methods and field names were checked, not behaviour.") }
            }
            if let note = change.breaksNote { Checked(nil, change.breaks == nil ? "Not checked: \(note)" : note) }
            if !change.unreadFolders.isEmpty { Checked(nil, "Not checked: \(change.unreadFolders.joined(separator: ", ")). changehop cannot read that code.") }
        }
        .textSelection(.enabled)
    }

    // MARK: Checks

    private var checked: some View {
        VStack(alignment: .leading, spacing: 7) {
            SectionLabel("Checks")
            if let note = change.gitNotes.first(where: { $0.kind == "not-checked" }) {
                Checked(nil, "Files not compared: \(note.text)")
            } else if change.gitNotes.isEmpty {
                Checked(true, "git shows the changed \(change.files.count == 1 ? "file" : "files")")
            } else {
                ForEach(change.gitNotes, id: \.self) { Checked(false, $0.text) }
            }
            if let tests = change.tests {
                Checked(tests.ok, "\(tests.ok ? "Passed" : "Failed"): \(tests.commands.filter { tests.ok || !$0.ok }.map { "`\($0.command)`" }.joined(separator: ", ")) \(Moment.ago(tests.at))")
            } else {
                Checked(nil, "Tests have not run on this code").help(change.testsNote ?? "")
            }
        }
    }

    // MARK: Who gets it

    private var goesTo: some View {
        VStack(alignment: .leading, spacing: 9) {
            SectionLabel(change.waits ? "Send to" : "Sent to")
            if change.targets.isEmpty { Text(change.waits ? "No other agent is set up here." : "No agent.").foregroundStyle(palette.ink2) }
            ForEach(change.targets, id: \.id) { t in
                if change.waits {
                    let on = store.receivers?.contains(t.id) ?? t.sent
                    Toggle(isOn: Binding { on } set: { _ in store.toggle(receiver: t.id) }) { target(t, t.sent ? nil : t.why, on) }.toggleStyle(.checkbox).help(t.how ?? t.why)
                } else if change.status == "approved" {
                    HStack(spacing: 10) {
                        target(t, !t.sent ? "Not sent: \(t.why)" : change.applied.contains { $0.id == t.id } ? "Applied" : "Not applied yet", t.sent)
                        Spacer(minLength: 0)
                        if !t.sent { Button("Send\u{2026}") { Task { await store.askSend(to: t) } }.buttonStyle(SoftButton(height: 26)).accessibilityLabel("Send \(change.id) to \(t.name)") }
                    }
                    .help(t.how ?? "")
                }
            }
            if !change.waits, change.status != "approved", !change.targets.isEmpty { Text("No agent.").foregroundStyle(palette.ink2) }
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
            Details {
                VStack(alignment: .leading, spacing: 14) {
                    if !change.decisions.isEmpty { bullets("Decisions", change.decisions.map { d in (d.why.map { "\(d.decision). \($0)" } ?? d.decision, false) }) }
                    if !change.drafts.isEmpty { bullets("Includes", change.drafts.map { ("\($0.id): \($0.summary)", false) }) }
                    if !change.replaces.isEmpty { bullets("Replaces", change.replaces.map { ("\($0.id): \($0.summary)", false) }) }
                    bullets("Files", change.files.map { ($0, false) })
                    if let branch = change.branch { bullets("Branch", [("\(branch), \(change.commit.map { "commit \($0.prefix(7))" } ?? "no commit yet")\(change.uncommitted == true ? ", with uncommitted changes" : "")", false)]) }
                    if let from = store.code?.from { Text("The code is compared with \(from).").foregroundStyle(palette.ink2) }
                }
            }
        }
    }
}

/// One endpoint as a diff: what is sent and what comes back.
struct EndpointDiff: View {
    @Environment(\.palette) private var palette
    let endpoint: Wire.Endpoint
    let waits: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .firstTextBaseline) {
                Text("\(endpoint.method) \(endpoint.path)").font(.system(size: 12.5, weight: .semibold, design: .monospaced)).textSelection(.enabled)
                Spacer(minLength: 12)
                if let standing = endpoint.standing(waits: waits) { Text(standing).font(.system(size: 12)).foregroundStyle(palette.ink3).lineLimit(1) }
            }
            .padding(EdgeInsets(top: 11, leading: 14, bottom: 9, trailing: 14))
            Line()
            VStack(alignment: .leading, spacing: 10) {
                if endpoint.request.fields?.isEmpty != true { shape("Request", endpoint.request) }
                shape("Response", endpoint.response)
            }
            .padding(.vertical, 10)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .well()
    }

    private func shape(_ title: String, _ shape: Wire.Shape) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            SectionLabel(title).padding(EdgeInsets(top: 0, leading: 14, bottom: 4, trailing: 14))
            if let fields = shape.fields {
                if fields.isEmpty { Text("Nothing").foregroundStyle(palette.ink2).padding(.horizontal, 14) }
                ForEach(Array(fields.enumerated()), id: \.offset) { _, f in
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
            } else {
                Text(shape.text).font(.system(size: 12.5, design: .monospaced)).foregroundStyle(palette.ink2).textSelection(.enabled).fixedSize(horizontal: false, vertical: true).padding(.horizontal, 14)
            }
        }
    }

    private func row(_ sign: String, _ name: String, _ type: String, _ say: String) -> some View {
        let color = sign == "+" ? palette.green : sign == "-" ? palette.red : palette.ink2
        return HStack(spacing: 10) {
            Text(verbatim: sign).frame(width: 9)
            Text(verbatim: "\(name): \(type)").lineLimit(1).truncationMode(.tail)
            Spacer(minLength: 0)
        }
        .font(.system(size: 12.5, design: .monospaced))
        .foregroundStyle(color)
        .padding(.horizontal, 14)
        .frame(minHeight: 23)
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

struct DecideBar: View {
    @Environment(\.palette) private var palette
    @Bindable var store: Store
    let change: Wire.Change

    var body: some View {
        VStack(spacing: 0) {
            Line()
            Group {
                if change.waits {
                    // In a small window the note goes above the buttons, so that both keep their whole names.
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 9) { note; reject; approve }
                        VStack(spacing: 9) { note; HStack(spacing: 9) { Spacer(minLength: 0); reject; approve } }
                    }
                } else {
                    HStack { Spacer(minLength: 0); approve }
                }
            }
            .disabled(store.isAsking || store.ask != nil)
            .padding(EdgeInsets(top: 12, leading: 24, bottom: 14, trailing: 24))
        }
    }

    private var note: some View {
        TextField("If you reject: why?", text: $store.rejectNote).modifier(Field.Box()).frame(minWidth: 150, idealWidth: 170, maxWidth: .infinity).accessibilityLabel("Note for \(change.from.name), if you reject")
    }

    private var reject: some View {
        Button("Reject\u{2026}") { Task { await store.askReject(note: store.rejectNote) } }.buttonStyle(SoftButton(kind: .danger, height: 34)).help("Reject (\u{2318}\u{232B})")
    }

    private var approve: some View {
        Button { Task { await store.askApprove() } } label: { Label(sends ? "Approve and send" : "Approve", systemImage: "touchid") }.buttonStyle(SoftButton(kind: .main, height: 34)).help("Approve (\u{2318}\u{21A9})")
    }

    private var sends: Bool { store.receivers.map { !$0.isEmpty } ?? change.targets.contains(where: \.sent) }
}
