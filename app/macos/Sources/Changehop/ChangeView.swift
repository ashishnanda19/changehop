import AppKit
import ChangehopKit
import SwiftUI

struct ChangesView: View {
    @Environment(\.palette) private var palette
    let store: Store

    var body: some View {
        if store.isLocked {
            LockedView(store: store)
        } else {
            VStack(spacing: 0) {
                HStack(spacing: 8) {
                    Segments(selection: store.list, options: [(.waiting, "Waiting"), (.history, "History")]) { choice in Task { await store.show(list: choice) } }
                    Spacer()
                    if store.list == .history, store.changeId != nil {
                        Button("Back to the list") { Task { await store.show(change: nil) } }.buttonStyle(SoftButton(height: 28))
                    }
                    if store.changeId != nil, store.cards.count > 1 {
                        step(-1, "chevron.left", "Previous change")
                        step(1, "chevron.right", "Next change")
                    }
                }
                .padding(.horizontal, 28)
                .padding(.bottom, 14)
                content.frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
    }

    private func step(_ by: Int, _ icon: String, _ name: String) -> some View {
        Button { Task { await store.step(by) } } label: { Image(systemName: icon) }
            .buttonStyle(SoftButton(height: 28))
            .disabled(!store.canStep(by))
            .help(name)
            .accessibilityLabel(name)
    }

    @ViewBuilder private var content: some View {
        if let change = store.change {
            ChangeView(store: store, change: change).id(change.id)
        } else if store.changeId != nil {
            ProgressView().controlSize(.small).accessibilityLabel("Reading the change")
        } else if store.list == .history, !store.cards.isEmpty {
            ScrollView {
                LazyVStack(spacing: 10) {
                    ForEach(store.cards) { card in ChangeRow(card: card, showsStatus: true) { Task { await store.show(change: card.id) } } }
                }
                .padding(EdgeInsets(top: 0, leading: 28, bottom: 28, trailing: 28))
            }
        } else {
            VStack(spacing: 12) {
                LogoMark(color: palette.arc).frame(width: 110, height: 110)
                Text(store.list == .waiting ? "Nothing is waiting" : "No change has been decided yet").font(.system(size: 26, weight: .bold)).tracking(-0.7)
                Text("When an agent publishes a change, it stops here first.").foregroundStyle(palette.ink2)
            }
        }
    }
}

struct Segments<Choice: Hashable>: View {
    @Environment(\.palette) private var palette
    @Environment(\.accessibilityReduceMotion) private var still
    @Namespace private var space
    let selection: Choice
    let options: [(Choice, String)]
    let choose: (Choice) -> Void

    var body: some View {
        HStack(spacing: 0) {
            ForEach(options, id: \.0) { value, name in
                Button { choose(value) } label: {
                    Text(name)
                        .fontWeight(.semibold)
                        .foregroundStyle(value == selection ? palette.ink : palette.ink2)
                        .frame(width: 92, height: 26)
                        .background {
                            if value == selection {
                                RoundedRectangle(cornerRadius: 9, style: .continuous).fill(palette.cardOver).overlay(RoundedRectangle(cornerRadius: 9, style: .continuous).strokeBorder(palette.line)).matchedGeometryEffect(id: "chosen", in: space)
                            }
                        }
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(value == selection ? .isSelected : [])
            }
        }
        .padding(3)
        .background(palette.field, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .animation(still ? nil : .spring(duration: 0.35, bounce: 0.2), value: selection)
    }
}

struct ChangeView: View {
    @Environment(\.palette) private var palette
    let store: Store
    let change: Wire.Change

    var body: some View {
        ScrollView {
            HStack(alignment: .top, spacing: 28) {
                VStack(alignment: .leading, spacing: 18) {
                    head
                    if let problem = change.approvalProblem { TroubleNote(trouble: Trouble(problem: problem, next: "If you did not approve it, something wrote to changehop's database directly. If you want it, read it and approve it now.")) }
                    ForEach(Array(change.contradictions.enumerated()), id: \.offset) { _, c in contradiction(c) }
                    ForEach(Array(change.endpoints.enumerated()), id: \.offset) { i, e in EndpointCard(endpoint: e).rises(i + 1) }
                    if !change.items.isEmpty { bullets("Beyond the API", change.items.map { ($0.text, $0.breaking) }) }
                    if change.waits { risks }
                    if !change.decisions.isEmpty { bullets("Decisions it records", change.decisions.map { d in (d.why.map { "\(d.decision). Why: \($0)" } ?? d.decision, false) }) }
                    if !change.drafts.isEmpty { bullets("Includes", change.drafts.map { ("\($0.id): \($0.summary)", false) }) }
                    if !change.replaces.isEmpty { bullets("Replaces", change.replaces.map { ("\($0.id): \($0.summary)", false) }) }
                    code
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                VStack(alignment: .leading, spacing: 14) {
                    goesTo
                    checked
                }
                .frame(width: 252)
            }
            .padding(EdgeInsets(top: 0, leading: 28, bottom: 28, trailing: 28))
        }
        // What scrolls down to the bar fades out, instead of showing at its corners.
        .mask { VStack(spacing: 0) { Rectangle(); LinearGradient(colors: [.black, .black.opacity(0)], startPoint: .top, endPoint: .bottom).frame(height: decides ? 24 : 0) } }
        .safeAreaInset(edge: .bottom, spacing: 0) { if decides { DecideBar(store: store, change: change) } }
    }

    /// Also one that is marked approved without the person's passphrase.
    private var decides: Bool { change.waits || change.approvalProblem != nil }

    private var head: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 10) {
                if change.canUndo { Tag("Approved automatically", .amber) }
                Tag(change.breaking ? "Breaking" : change.waits ? "Not breaking" : change.statusText, change.breaking ? .red : change.waits ? .blue : .gray)
                Text("\(change.id) · from \(change.from.name) · \(Moment.ago(change.createdAt))").foregroundStyle(palette.ink2)
            }
            Text(change.summary).font(.system(size: 29, weight: .bold)).tracking(-0.5).fixedSize(horizontal: false, vertical: true)
            if let reason = change.reason { Text("\(Text("Why:").foregroundStyle(palette.ink).bold()) \(reason)").font(.system(size: 15)).foregroundStyle(palette.ink2).fixedSize(horizontal: false, vertical: true) }
            if !change.waits { Text("\(change.statusText)\(change.rejectReason.map { ". Your note: \($0)" } ?? "")").foregroundStyle(palette.ink2) }
            if change.canUndo { Button("Undo this approval") { Task { await store.askUndo(change.id) } }.buttonStyle(SoftButton(kind: .danger)).disabled(store.isAsking) }
        }
        .textSelection(.enabled)
    }

    private func contradiction(_ c: Wire.Change.Contradiction) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack { Tag("Contradicts \(c.id)", .amber); Text("from \(c.from.name), about \(c.what)").foregroundStyle(palette.ink2) }
            Text(c.plain).fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 14) {
                Button("Open \(c.id)") { Task { await store.show(change: c.id) } }.buttonStyle(SoftButton(height: 28))
                if change.waits {
                    Toggle("Choose \(change.id) over \(c.id)\(c.status == "pending" ? ", and refuse \(c.id)" : "")", isOn: Binding { store.over.contains(c.id) } set: { _ in store.toggle(over: c.id) }).toggleStyle(.checkbox)
                }
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.amberTint, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
    }

    private func bullets(_ title: String, _ lines: [(String, Bool)]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            SectionLabel(title)
            ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                HStack(alignment: .firstTextBaseline, spacing: 9) {
                    Circle().fill(line.1 ? palette.red : palette.ink3).frame(width: 5, height: 5).accessibilityHidden(true)
                    Text(line.0).fixedSize(horizontal: false, vertical: true)
                    if line.1 { Tag("Breaking", .red) }
                }
            }
        }
    }

    // MARK: What could break

    private var risks: some View {
        VStack(alignment: .leading, spacing: 9) {
            SectionLabel("What could break if you approve")
            if let breaks = change.breaks {
                ForEach(Array(breaks.prefix(8).enumerated()), id: \.offset) { _, b in
                    risk(palette.redTint, palette.red, "\(b.file), line \(b.line)", "It \(b.message)")
                }
                if breaks.count > 8 { Text("And \(breaks.count - 8) more. See changehop check in a terminal.").foregroundStyle(palette.ink2) }
                if breaks.isEmpty, change.breaksNote == nil { risk(palette.track, palette.ink, "changehop found no frontend code that breaks. It checks paths, methods and field names, not behaviour.") }
            }
            if let note = change.breaksNote { risk(palette.track, palette.ink, change.breaks == nil ? "Not checked: \(note)" : note) }
            if !change.unreadFolders.isEmpty { risk(palette.amberTint, palette.amber, "changehop cannot read the code in \(change.unreadFolders.joined(separator: ", ")), so it did not check it.") }
        }
    }

    private func risk(_ back: Color, _ front: Color, _ title: String, _ more: String? = nil) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(title).fontWeight(more == nil ? .medium : .semibold).foregroundStyle(front)
            if let more { Text(more) }
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        .textSelection(.enabled)
        .padding(.horizontal, 15)
        .padding(.vertical, 12)
        .background(back, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .accessibilityElement(children: .combine)
    }

    // MARK: Code

    private var code: some View {
        VStack(alignment: .leading, spacing: 12) {
            Button(store.code == nil ? "Show code" : "Hide code") { Task { await store.toggleCode() } }.buttonStyle(SoftButton(height: 28))
            if let code = store.code {
                if let note = code.note { Text(note).foregroundStyle(palette.ink2) }
                if let from = code.from { Text("Compared with \(from).").font(.system(size: 12)).foregroundStyle(palette.ink2) }
                ForEach(code.files, id: \.path) { file in DiffCard(file: file) }
            }
        }
    }

    // MARK: Beside it

    private var goesTo: some View {
        VStack(alignment: .leading, spacing: 11) {
            SectionLabel(change.waits ? "Goes to, once approved" : "Went to")
            if change.waits {
                ForEach(change.targets, id: \.id) { t in
                    let on = store.receivers?.contains(t.id) ?? t.sent
                    Toggle(isOn: Binding { on } set: { _ in store.toggle(receiver: t.id) }) {
                        HStack(spacing: 10) {
                            AgentMark(id: t.id, name: t.name, size: 30).opacity(on ? 1 : 0.45)
                            VStack(alignment: .leading, spacing: 1) {
                                Text(t.name).fontWeight(.semibold)
                                if !t.sent { Text(t.why).font(.system(size: 12)).foregroundStyle(palette.ink2).fixedSize(horizontal: false, vertical: true) }
                            }
                        }
                    }
                    .toggleStyle(.checkbox)
                    .help(t.how ?? t.why)
                }
                if change.targets.isEmpty { Text("No other agent is set up here.").foregroundStyle(palette.ink2) }
            } else if change.status != "approved" {
                Text("No agent.").foregroundStyle(palette.ink2)
            } else {
                ForEach(change.targets, id: \.id) { t in
                    HStack(spacing: 11) {
                        AgentMark(id: t.id, name: t.name, size: 34).opacity(t.sent ? 1 : 0.45)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(t.name).fontWeight(.semibold)
                            Text(!t.sent ? "Not sent: \(t.why)" : change.applied.contains { $0.id == t.id } ? "Applied it" : "Has not applied it yet").font(.system(size: 12)).foregroundStyle(palette.ink2).fixedSize(horizontal: false, vertical: true)
                        }
                        Spacer(minLength: 0)
                        if !t.sent { Button("Send") { Task { await store.askSend(to: t) } }.buttonStyle(SoftButton(height: 26)).accessibilityLabel("Send \(change.id) to \(t.name)") }
                    }
                    .help(t.how ?? "")
                    .accessibilityElement(children: .contain)
                }
                if change.targets.isEmpty { Text("No agent.").foregroundStyle(palette.ink2) }
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .card()
    }

    private enum Verdict { case good, bad, unknown }

    private var checked: some View {
        VStack(alignment: .leading, spacing: 13) {
            SectionLabel("Checked")
            // Three answers, never two: "not checked" must not look like "fine".
            if change.gitNotes.contains(where: { $0.kind == "not-checked" }) {
                check(.unknown, "Files not compared", change.gitNotes.first { $0.kind == "not-checked" }!.text)
            } else if change.gitNotes.isEmpty {
                check(.good, "Files really changed", "git shows changes in \(change.files.count == 1 ? change.files[0] : "all \(change.files.count) files it lists").")
            } else {
                ForEach(change.gitNotes, id: \.self) { check(.bad, "git disagrees", $0.text) }
            }
            if let tests = change.tests {
                check(tests.ok ? .good : .bad, tests.ok ? "Your commands passed" : "Your commands failed", "\(tests.commands.filter { tests.ok || !$0.ok }.map(\.command).joined(separator: ", ")) · \(Moment.ago(tests.at))")
            } else {
                check(.unknown, "Tests not run", change.testsNote ?? "")
            }
            if let branch = change.branch {
                HStack(alignment: .top, spacing: 10) {
                    Image(systemName: "arrow.triangle.branch").frame(width: 18).foregroundStyle(palette.ink3).accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 1) {
                        Text("Branch \(branch)").fontWeight(.semibold)
                        Text("\(change.commit.map { "Commit \($0.prefix(7))" } ?? "No commit yet")\(change.uncommitted == true ? ", with changes not committed" : "")").font(.system(size: 12)).foregroundStyle(palette.ink2)
                    }
                }
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .card()
    }

    private func check(_ verdict: Verdict, _ title: String, _ more: String) -> some View {
        let (icon, color) = switch verdict {
        case .good: ("checkmark.circle.fill", palette.green)
        case .bad: ("exclamationmark.circle.fill", palette.red)
        case .unknown: ("questionmark.circle", palette.ink3)
        }
        return HStack(alignment: .top, spacing: 10) {
            Image(systemName: icon).font(.system(size: 15)).foregroundStyle(color).frame(width: 18).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text(title).fontWeight(.semibold)
                Text(more).font(.system(size: 12)).foregroundStyle(palette.ink2).fixedSize(horizontal: false, vertical: true)
            }
        }
        .textSelection(.enabled)
        .accessibilityElement(children: .combine)
    }
}

/// One endpoint: what you send and get back, and what is different from the version the other agents have.
struct EndpointCard: View {
    @Environment(\.palette) private var palette
    let endpoint: Wire.Endpoint

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .firstTextBaseline) {
                Text("\(endpoint.method) \(endpoint.path)").font(.system(size: 13, weight: .bold, design: .monospaced)).textSelection(.enabled)
                Spacer()
                Text(endpoint.comparedWith.map { "Compared with \($0)" } ?? "New to the other agents").font(.system(size: 12, weight: .semibold)).foregroundStyle(palette.ink3)
            }
            if endpoint.request.fields?.isEmpty != true { shape("You send", endpoint.request) }
            shape("You get back", endpoint.response)
        }
        .padding(EdgeInsets(top: 18, leading: 20, bottom: 18, trailing: 20))
        .frame(maxWidth: .infinity, alignment: .leading)
        .card()
    }

    @ViewBuilder private func shape(_ title: String, _ shape: Wire.Shape) -> some View {
        if let fields = shape.fields {
            if endpoint.comparedWith != nil, fields.contains(where: { $0.state != .same }) {
                let old = fields.filter { $0.state != .added }, new = fields.filter { $0.state != .removed }
                HStack(alignment: .top, spacing: 0) {
                    column("\(title), before", old, before: true)
                    HopArrow(from: Self.middle(of: old.firstIndex { $0.state != .same }), to: Self.middle(of: new.firstIndex { $0.state != .same })).frame(width: 84)
                    column("After", new, before: false)
                }
            } else {
                column(title, fields, before: false)
            }
        } else {
            VStack(alignment: .leading, spacing: 7) {
                SectionLabel(title)
                Text(shape.text).font(.system(size: 12.5, design: .monospaced)).foregroundStyle(palette.ink2).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    /// Where a row's middle is, from the top of its column.
    private static func middle(of row: Int?) -> CGFloat? { row.map { 22 + CGFloat($0) * 35 + 15 } }

    private func column(_ title: String, _ fields: [Wire.Field], before: Bool) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            SectionLabel(title).frame(height: 17, alignment: .top)
            if fields.isEmpty { Text("Nothing").foregroundStyle(palette.ink2).frame(height: 30) }
            ForEach(fields, id: \.name) { f in
                let marked = before ? f.state == .removed || f.state == .changed : f.state == .added || f.state == .changed
                let color = !marked ? palette.ink2 : before ? palette.red : palette.green
                HStack(spacing: 6) {
                    Text(f.name).strikethrough(before && f.state == .removed)
                    Text(before ? f.was ?? f.type : f.type).foregroundStyle(marked ? color : palette.ink3).opacity(0.85)
                }
                .font(.system(size: 12.5, design: .monospaced))
                .lineLimit(1)
                .foregroundStyle(color)
                .padding(.horizontal, 12)
                .frame(maxWidth: .infinity, minHeight: 30, alignment: .leading)
                .background(marked ? (before ? palette.redTint : palette.greenTint) : .clear, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                .help("\(f.name): \(f.type)")
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("\(f.name), \(f.type)\(!marked ? "" : f.state == .changed ? ", type changed" : before ? ", removed" : ", new")")
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// The logo's hop, from the first field that goes to the first that comes. Draws itself once.
struct HopArrow: View {
    @Environment(\.palette) private var palette
    @Environment(\.accessibilityReduceMotion) private var still
    @State private var drawn = false
    /// From the top; nil when there is no such field on that side.
    let from: CGFloat?
    let to: CGFloat?

    private struct Arc: Shape {
        let from, to: CGFloat
        func path(in r: CGRect) -> Path {
            let top = min(from, to) - 40
            return Path { $0.move(to: CGPoint(x: 10, y: from)); $0.addCurve(to: CGPoint(x: r.width - 14, y: to - 8), control1: CGPoint(x: r.width * 0.24, y: top), control2: CGPoint(x: r.width * 0.72, y: top)) }
        }
    }

    private struct Head: Shape {
        let to: CGFloat
        func path(in r: CGRect) -> Path {
            Path { $0.addLines([CGPoint(x: r.width - 9, y: to + 7), CGPoint(x: r.width - 22, y: to - 4), CGPoint(x: r.width - 4, y: to - 8)]); $0.closeSubpath() }
        }
    }

    var body: some View {
        ZStack {
            if let from, let to {
                Arc(from: from, to: to).trim(from: 0, to: drawn || still ? 1 : 0).stroke(palette.green, style: StrokeStyle(lineWidth: 3.5, lineCap: .round))
                Head(to: to).fill(palette.green).opacity(drawn || still ? 1 : 0)
            }
        }
        .onAppear { withAnimation(still ? nil : .easeOut(duration: 0.6).delay(0.2)) { drawn = true } }
        .accessibilityHidden(true)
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
                                .padding(.vertical, 2)
                                .fixedSize()
                        }
                    }
                    .textSelection(.enabled)
                }
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.field, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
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
        HStack(spacing: 10) {
            if change.waits {
                TextField("Note for \(change.from.name), if you reject", text: $store.rejectNote)
                    .textFieldStyle(.plain)
                    .padding(.horizontal, 14)
                    .frame(height: 40)
                    .background(palette.field, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(palette.line))
                    .accessibilityLabel("Note for \(change.from.name), if you reject")
                Button("Reject") { Task { await store.askReject(note: store.rejectNote) } }.buttonStyle(SoftButton(kind: .danger, height: 40)).help("Reject (\u{2318}\u{232B})")
            } else {
                Text("Approve it as it is now?").fontWeight(.semibold).padding(.leading, 8)
                Spacer(minLength: 0)
            }
            Button { Task { await store.askApprove() } } label: { Label(sends ? "Approve and send" : "Approve", systemImage: "touchid") }.buttonStyle(SoftButton(kind: .main, height: 40)).help("Approve (\u{2318}\u{21A9})")
        }
        .disabled(store.isAsking || store.ask != nil)
        .padding(11)
        .background(palette.solid, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 20, style: .continuous).strokeBorder(palette.line))
        .shadow(color: palette.shadow, radius: 18, y: 10)
        .padding(EdgeInsets(top: 0, leading: 28, bottom: 18, trailing: 28))
    }

    private var sends: Bool { store.receivers.map { !$0.isEmpty } ?? change.targets.contains(where: \.sent) }
}
