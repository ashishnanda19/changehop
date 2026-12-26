import ChangehopKit
import SwiftUI

/// What every agent knows about the project: what is built, decisions and why, what did not work, what is left.
struct MemoryScreen: View {
    @Environment(\.palette) private var palette
    let store: Store
    @State private var query = ""
    @State private var adding = false
    @FocusState private var searching: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            ScreenHead(title: "Memory", more: "What your agents know when they start.") {
                if !store.isLocked, store.memory != nil { Button { adding = true } label: { Label("Add a decision", systemImage: "plus") }.buttonStyle(SoftButton()) }
            }
            if store.isLocked {
                LockedView(store: store)
            } else if store.memory == nil {
                ProgressView().controlSize(.small).environment(\.colorScheme, .dark).accessibilityLabel("Reading the memory").frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                SplitPane { list } detail: {
                    if adding {
                        AddDecision(store: store) { adding = false }
                    } else if let item = store.memoryItem {
                        MemoryDetail(store: store, item: item).id("\(item.id) \(item.text) \(item.why ?? "")")
                    } else if store.memoryQuery.isEmpty {
                        Empty(title: "Nothing here yet", text: "Agents write here what they build and decide. Add what every agent should know, such as \u{201C}Money is whole cents\u{201D}. `\(store.command("learn"))` finds what was built before.") {
                            Button("Add a decision") { adding = true }.buttonStyle(SoftButton(kind: .main, height: 34))
                        }
                    }
                }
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
    }

    private var list: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").foregroundStyle(palette.ink3).accessibilityHidden(true)
                TextField("Search", text: $query).textFieldStyle(.plain).focused($searching).accessibilityLabel("Search the memory")
                if !query.isEmpty {
                    Button { query = "" } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(palette.ink3) }.buttonStyle(.plain).accessibilityLabel("Clear the search")
                }
            }
            .modifier(Field.Box())
            .padding(EdgeInsets(top: 12, leading: 12, bottom: 0, trailing: 12))
            ScrollView {
                LazyVStack(spacing: 2) {
                    ForEach(Array(store.memories.enumerated()), id: \.element.id) { i, m in
                        if let title = heading(i) { SectionLabel(title).frame(maxWidth: .infinity, alignment: .leading).padding(EdgeInsets(top: i == 0 ? 4 : 16, leading: 12, bottom: 4, trailing: 0)) }
                        ChoiceRow(on: !adding && m.id == store.memoryItem?.id) {
                            adding = false
                            store.show(memory: m.id)
                        } label: {
                            HStack(spacing: 6) {
                                Text(m.text).lineLimit(2)
                                Spacer(minLength: 0)
                                if m.unsure != nil { Tag("Unsure", .amber) } else if m.mark != nil { Tag("Outdated?", .amber) }
                            }
                        }
                    }
                    if store.memories.isEmpty, !store.memoryQuery.isEmpty { Text("Nothing matches.").foregroundStyle(palette.ink2).padding(12) }
                    if store.waitingLines > 0 { note("\(things(store.waitingLines, "line", "lines")) about the past \(store.waitingLines == 1 ? "waits" : "wait") for you: `\(store.command("learn approve"))`") }
                    if let more = store.memory?.more, more > 0 { note("\(more) more. Search to find them.") }
                    if store.memoryQuery.isEmpty {
                        Toggle("Show what is done", isOn: Binding { store.showsClosed } set: { on in Task { await store.show(closed: on) } }).toggleStyle(.checkbox).font(.system(size: 12)).foregroundStyle(palette.ink2).frame(maxWidth: .infinity, alignment: .leading).padding(12)
                    }
                }
                .padding(.horizontal, 8)
            }
        }
    }

    private func note(_ text: String) -> some View {
        Text(said: text).font(.system(size: 12)).foregroundStyle(palette.ink2).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 12).padding(.vertical, 6)
    }

    /// Where a new part begins in the list.
    private func heading(_ i: Int) -> String? {
        let all = store.memories, m = all[i]
        if i > 0, all[i - 1].isClosed == m.isClosed, m.isClosed || all[i - 1].part == m.part { return nil }
        return m.isClosed ? "Done or answered" : m.part.title
    }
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
            VStack(alignment: .leading, spacing: 16) {
                HStack(spacing: 8) {
                    Tag(item.kind, .blue)
                    if item.isPinned { Tag("Pinned", .gray) }
                    Spacer(minLength: 0)
                    if editing {
                        Button("Cancel") { editing = false }.buttonStyle(SoftButton(height: 28)).keyboardShortcut(.cancelAction)
                        Button("Save\u{2026}") { Task { await store.askCorrect(item, text: text, why: why) } }.buttonStyle(SoftButton(kind: .main, height: 28)).keyboardShortcut("s").disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || store.isAsking)
                    } else {
                        if let id = item.change { Button("Open \(id)") { Task { await store.show(change: id) } }.buttonStyle(SoftButton(height: 28)) }
                        if item.canCorrect {
                            Button("Edit") { (text, why, editing) = (item.text, item.why ?? "", true) }.buttonStyle(SoftButton(height: 28))
                            Button("Delete\u{2026}") { Task { await store.askDelete(item) } }.buttonStyle(SoftButton(kind: .danger, height: 28)).disabled(store.isAsking)
                        }
                    }
                }
                if editing {
                    VStack(alignment: .leading, spacing: 7) { SectionLabel("What it should say"); Field("What it should say", text: $text, lines: 2...10) }
                    VStack(alignment: .leading, spacing: 7) { SectionLabel("Why"); Field("Why (you can leave this empty)", text: $why, lines: 2...8) }
                } else {
                    Text(said: item.text).font(.system(size: item.text.count > 140 ? 15 : 19, weight: .semibold)).lineSpacing(2).accessibilityAddTraits(.isHeader)
                    if let why = item.why { Text(said: why).font(.system(size: 14)).foregroundStyle(palette.ink2) }
                }
                if let doubt = item.unsure.map({ "Unsure: \($0)" }) ?? item.mark, !editing {
                    HStack(spacing: 12) {
                        Text(item.sentence(doubt)).fixedSize(horizontal: false, vertical: true)
                        Spacer(minLength: 0)
                        Button("Still right") { Task { await store.keep(item) } }.buttonStyle(SoftButton(height: 28))
                    }
                    .padding(12)
                    .background(palette.amberTint, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                }
                if !item.files.isEmpty { Text(item.files.joined(separator: "\n")).font(.system(size: 12.5, design: .monospaced)).foregroundStyle(palette.ink2) }
                Text("From \(item.source)\(item.agent != nil && !item.isClosed ? ". Only \(item.agent!.name) gets it, and in solo mode the others too." : "")").font(.system(size: 12)).foregroundStyle(palette.ink3)
            }
            .textSelection(.enabled)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(24)
        }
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
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Text("Add a decision").font(.system(size: 19, weight: .semibold)).accessibilityAddTraits(.isHeader)
                VStack(alignment: .leading, spacing: 7) { SectionLabel("What did you decide?"); Field("For example: money is whole cents", text: $text, lines: 2...8) }
                VStack(alignment: .leading, spacing: 7) { SectionLabel("Why (optional)"); Field("Why", text: $why, lines: 2...6) }
                VStack(alignment: .leading, spacing: 7) { SectionLabel("Files, one on each line (optional)"); Field("backend/orders.js", text: $files, lines: 1...5).font(.system(size: 12.5, design: .monospaced)) }
                HStack {
                    Text("Every agent here can get it.").font(.system(size: 12)).foregroundStyle(palette.ink2)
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
            .padding(24)
        }
    }
}
