import ChangehopKit
import SwiftUI

/// What the project remembers: decisions and the agents' notes.
struct MemoryScreen: View {
    @Environment(\.palette) private var palette
    let store: Store
    @State private var query = ""
    @State private var adding = false
    @FocusState private var searching: Bool

    var body: some View {
        if store.isLocked {
            LockedView(store: store)
        } else if store.memory == nil {
            ProgressView().controlSize(.small).accessibilityLabel("Reading the memory")
        } else {
            HStack(alignment: .top, spacing: 26) {
                list.frame(width: 300)
                Group {
                    if adding {
                        AddDecision(store: store) { adding = false }
                    } else if let item = store.memoryItem {
                        MemoryDetail(store: store, item: item).id("\(item.id) \(item.text) \(item.why ?? "")")
                    } else {
                        empty
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            }
            .padding(EdgeInsets(top: 0, leading: 28, bottom: 18, trailing: 28))
            .onAppear {
                query = store.memoryQuery
                if store.wantsSearch { searching = true; store.wantsSearch = false }
            }
            .onChange(of: store.wantsSearch) { if store.wantsSearch { searching = true; store.wantsSearch = false } }
            // The query is emptied when something is added, or in another project.
            .onChange(of: store.memoryQuery) { if store.memoryQuery != query.trimmingCharacters(in: .whitespacesAndNewlines) { query = store.memoryQuery } }
            .task(id: query) {
                // Not on every letter typed.
                try? await Task.sleep(for: .milliseconds(200))
                if !Task.isCancelled, query.trimmingCharacters(in: .whitespacesAndNewlines) != store.memoryQuery { await store.search(query) }
            }
        }
    }

    private var list: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 9) {
                Image(systemName: "magnifyingglass").foregroundStyle(palette.ink3).accessibilityHidden(true)
                TextField("Search decisions and notes", text: $query).textFieldStyle(.plain).focused($searching).accessibilityLabel("Search memory")
                if !query.isEmpty {
                    Button { query = "" } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(palette.ink3) }.buttonStyle(.plain).accessibilityLabel("Clear the search")
                }
            }
            .padding(.horizontal, 13)
            .frame(height: 40)
            .background(palette.field, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(searching ? palette.brandText : palette.line))
            HStack {
                Button { adding = true } label: { Label("Add a decision", systemImage: "plus") }.buttonStyle(SoftButton(height: 30))
                Spacer()
                Toggle("Closed too", isOn: Binding { store.showsClosed } set: { on in Task { await store.show(closed: on) } }).toggleStyle(.checkbox).help("Also show notes that are done or answered").disabled(!store.memoryQuery.isEmpty)
            }
            ScrollView {
                LazyVStack(spacing: 8) {
                    ForEach(store.memories) { m in
                        ChoiceRow(on: !adding && m.id == store.memoryItem?.id) {
                            adding = false
                            store.show(memory: m.id)
                        } label: {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(m.text).fontWeight(.semibold).lineLimit(2)
                                HStack(spacing: 6) {
                                    Text("\(m.kind) · \(m.by)").font(.system(size: 12)).foregroundStyle(palette.ink2).lineLimit(1)
                                    Spacer(minLength: 0)
                                    if !m.outdated.isEmpty { Tag("Check it", .amber) } else if m.isClosed { Tag("Closed", .gray) }
                                }
                            }
                        }
                    }
                    if store.memories.isEmpty, !store.memoryQuery.isEmpty { Text("Nothing matches that.").foregroundStyle(palette.ink2).padding(12) }
                    if let more = store.memory?.more, more > 0 { Text("\(things(more, "more note", "more notes")). Search to find them.").font(.system(size: 12)).foregroundStyle(palette.ink2).padding(8) }
                }
                .padding(.trailing, 4)
            }
        }
    }

    @ViewBuilder private var empty: some View {
        if store.memoryQuery.isEmpty {
            VStack(spacing: 12) {
                LogoMark(color: palette.arc).frame(width: 110, height: 110)
                Text("No decisions yet").font(.system(size: 26, weight: .bold)).tracking(-0.5)
                Text("Write down what every agent should know, such as “Money is whole cents”. Agents also save notes here while they work.").foregroundStyle(palette.ink2).multilineTextAlignment(.center).frame(width: 380)
                Button("Add a decision") { adding = true }.buttonStyle(SoftButton(kind: .main, height: 40)).padding(.top, 4)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }
}

extension MemoryItem {
    var by: String { byYou ? "you" : agent?.name ?? change.map { "from \($0)" } ?? "an agent" }
}

private struct MemoryDetail: View {
    @Environment(\.palette) private var palette
    let store: Store
    let item: MemoryItem
    @State private var editing = false
    @State private var text = ""
    @State private var why = ""

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                HStack(spacing: 10) {
                    Tag(item.kind, .blue)
                    Text("\(item.byYou ? "By you" : item.agent.map { "By \($0.name)" } ?? "Came with \(item.change ?? "a change")") · \(Moment.ago(item.createdAt))").font(.system(size: 12)).foregroundStyle(palette.ink2).lineLimit(1).layoutPriority(1)
                    Spacer(minLength: 0)
                    if editing {
                        Button("Cancel") { editing = false }.buttonStyle(SoftButton(height: 30)).keyboardShortcut(.cancelAction)
                        Button("Save\u{2026}") { Task { await store.askCorrect(item, text: text, why: why) } }.buttonStyle(SoftButton(kind: .main, height: 30)).keyboardShortcut("s").disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || store.isAsking)
                    } else {
                        if let id = item.change { Button("Open \(id)") { Task { await store.show(change: id) } }.buttonStyle(SoftButton(height: 30)) }
                        Button("Correct") { (text, why, editing) = (item.text, item.why ?? "", true) }.buttonStyle(SoftButton(height: 30))
                        Button("Delete\u{2026}") { Task { await store.askDelete(item) } }.buttonStyle(SoftButton(kind: .danger, height: 30)).disabled(store.isAsking)
                    }
                }
                if editing {
                    VStack(alignment: .leading, spacing: 8) { SectionLabel("What it should say"); Field("What it should say", text: $text, lines: 2...10) }
                    VStack(alignment: .leading, spacing: 8) { SectionLabel("Why"); Field("Why (you can leave this empty)", text: $why, lines: 2...8) }
                } else {
                    Text(said: item.text).font(.system(size: item.text.count > 140 ? 17 : 23, weight: .bold)).tracking(-0.3).lineSpacing(2).accessibilityAddTraits(.isHeader)
                    if let why = item.why { Text(said: why).font(.system(size: 14.5)).foregroundStyle(palette.ink2) }
                }
                if !item.files.isEmpty {
                    VStack(alignment: .leading, spacing: 7) {
                        SectionLabel("Files it is about")
                        ForEach(item.files, id: \.self) { f in
                            HStack(spacing: 8) {
                                Text(f).font(.system(size: 12.5, design: .monospaced)).foregroundStyle(palette.ink2)
                                if item.outdated.contains(f) { Tag("Changed since", .amber) }
                            }
                        }
                    }
                }
                if !item.outdated.isEmpty, !editing {
                    HStack(spacing: 12) {
                        Text("Files it is about changed after it was saved. Agents are told that it may be out of date.").fixedSize(horizontal: false, vertical: true)
                        Spacer(minLength: 0)
                        Button("Still right") { Task { await store.keep(item) } }.buttonStyle(SoftButton(height: 30))
                    }
                    .padding(14)
                    .background(palette.amberTint, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                }
                Rectangle().fill(palette.line).frame(height: 1)
                Text(item.isClosed ? "Closed: it is done or answered." : item.isDecision ? "Every agent can get this, in a handoff brief or when it asks changehop." : "Agents can get this when a new session starts, in a handoff brief, or when they ask changehop.").foregroundStyle(palette.ink2)
            }
            .textSelection(.enabled)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(22)
            .card()
            .rises()
        }
        .scrollBounceBehavior(.basedOnSize)
    }
}

private struct AddDecision: View {
    @Environment(\.palette) private var palette
    let store: Store
    let close: () -> Void
    @State private var text = ""
    @State private var why = ""
    @State private var files = ""
    @State private var saving = false

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("Add a decision").font(.system(size: 21, weight: .bold)).accessibilityAddTraits(.isHeader)
            VStack(alignment: .leading, spacing: 8) { SectionLabel("What did you decide?"); Field("For example: money is whole cents", text: $text, lines: 2...8) }
            VStack(alignment: .leading, spacing: 8) { SectionLabel("Why"); Field("You can leave this empty", text: $why, lines: 2...6) }
            VStack(alignment: .leading, spacing: 8) { SectionLabel("Files it is about, one on each line"); Field("For example: backend/orders.js", text: $files, lines: 1...5) }
            HStack {
                Text("Every agent in this project can get it.").foregroundStyle(palette.ink2)
                Spacer()
                Button("Cancel", action: close).buttonStyle(SoftButton()).keyboardShortcut(.cancelAction)
                Button("Add") {
                    saving = true
                    Task {
                        if await store.add(decision: text, why: why, files: files.components(separatedBy: .newlines)) { close() }
                        saving = false
                    }
                }
                .buttonStyle(SoftButton(kind: .main))
                .keyboardShortcut("s")
                .disabled(saving || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        }
        .padding(26)
        .card()
    }
}

/// A place to type several lines.
struct Field: View {
    @Environment(\.palette) private var palette
    let hint: String
    @Binding var text: String
    let lines: ClosedRange<Int>

    init(_ hint: String, text: Binding<String>, lines: ClosedRange<Int>) {
        (self.hint, self.lines) = (hint, lines)
        _text = text
    }

    var body: some View {
        TextField(hint, text: $text, axis: .vertical)
            .textFieldStyle(.plain)
            .lineLimit(lines)
            .padding(12)
            .background(palette.field, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(palette.line))
            .accessibilityLabel(hint)
    }
}
