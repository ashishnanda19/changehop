import ChangehopKit
import SwiftUI

struct HomeView: View {
    @Environment(\.palette) private var palette
    let store: Store

    private var waiting: Int { store.summary?.waiting ?? 0 }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                VStack(alignment: .leading, spacing: 6) {
                    Text(headline).font(.system(size: 36, weight: .bold)).tracking(-0.7)
                    Text(subline).font(.system(size: 14.5)).foregroundStyle(palette.ink2)
                }
                .padding(.horizontal, 28)
                LiveMap(store: store).frame(height: 372)
                Group {
                    if store.isLocked {
                        UnlockCard(store: store)
                    } else {
                        HStack(alignment: .top, spacing: 22) {
                            needsYou.frame(maxWidth: .infinity)
                            loose.frame(width: 372)
                        }
                    }
                }
                .padding(EdgeInsets(top: 8, leading: 28, bottom: 28, trailing: 28))
            }
        }
        .scrollBounceBehavior(.basedOnSize)
    }

    private var headline: String {
        if waiting > 0 { return things(waiting, "change is waiting", "changes are waiting") }
        if !other.isEmpty { return "Nothing to approve" }
        return "All clear"
    }

    private var subline: String {
        if store.isLocked, waiting > 0 { return "Unlock changehop to read \(waiting == 1 ? "it" : "them"). No agent gets \(waiting == 1 ? "it" : "them") before your yes." }
        if waiting > 0 { return "No other agent gets \(waiting == 1 ? "it" : "them") before your yes." }
        if store.summary?.mode == .automatic { return "Automatic mode: changehop approves ordinary changes and asks you about the risky ones." }
        return "When an agent publishes a change, it stops here first."
    }

    // MARK: Needs you

    private static let rows = 3

    private var needsYou: some View {
        let cards = store.summary?.changes ?? []
        return VStack(alignment: .leading, spacing: 10) {
            SectionLabel("Needs you")
            ForEach(Array(cards.prefix(Self.rows).enumerated()), id: \.element.id) { i, card in
                ChangeRow(card: card) { Task { await store.show(change: card.id) } }.rises(i)
            }
            if cards.count > Self.rows {
                Button("Show all \(cards.count)") { Task { await store.show(.changes) } }.buttonStyle(SoftButton(height: 28))
            }
            if cards.isEmpty {
                HStack(spacing: 14) {
                    Tag("All clear", .green)
                    Text(store.summary?.latest?.first.map { "Last: \($0.text) \(Moment.ago($0.at))" } ?? "New changes land here, ready for you to read.")
                        .foregroundStyle(palette.ink2)
                        .lineLimit(2)
                    Spacer(minLength: 0)
                }
                .padding(18)
                .card()
            }
        }
    }

    // MARK: Unfinished and blocked

    private struct Loose: Hashable {
        let color: Tag.Kind
        let text: String
        let more: String?
        var run: String?
    }

    /// What needs a look besides the waiting changes, in the core's words.
    private var other: [Loose] {
        // Waiting changes are on the left; the rest of the kinds come with their agent below.
        let needs = (store.summary?.needs ?? []).filter { ["run", "approval", "hook", "unpublished"].contains($0.kind) }.map { Loose(color: ["run", "approval", "hook"].contains($0.kind) ? .red : .amber, text: $0.text, more: $0.more, run: $0.kind == "run" ? $0.ids.first { $0.hasPrefix("r") } : nil) }
        let unfinished = (store.summary?.agents ?? []).flatMap { a in a.unfinished.map { Loose(color: .gray, text: "\(a.name): \($0)", more: nil) } }
        let shown = Set((store.summary?.changes ?? []).map(\.id))
        let blocked = (store.summary?.agents ?? []).flatMap { a in
            a.blocked.filter { line in
                let first = line.prefix { $0 != " " && $0 != ":" }
                return !shown.contains(String(first)) && first.wholeMatch(of: /r\d+/) == nil
            }.map { Loose(color: .amber, text: "\(a.name): \($0)", more: nil) }
        }
        return needs + blocked + unfinished
    }

    private var loose: some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionLabel("Unfinished and blocked")
            VStack(alignment: .leading, spacing: 0) {
                if other.isEmpty { Text("Nothing that changehop knows about.").foregroundStyle(palette.ink2).padding(16) }
                ForEach(Array(other.enumerated()), id: \.element) { i, item in
                    if i > 0 { Rectangle().fill(palette.line).frame(height: 1) }
                    HStack(alignment: .firstTextBaseline, spacing: 11) {
                        Circle().fill(item.color == .red ? palette.red : item.color == .amber ? Color(hex: 0xFFB547) : palette.ink3).frame(width: 8, height: 8).accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(item.text)
                            if let more = item.more { Text(more).font(.system(size: 12)).foregroundStyle(palette.ink2) }
                        }
                        .fixedSize(horizontal: false, vertical: true)
                        Spacer(minLength: 0)
                        if let run = item.run { Button("Open") { Task { await store.show(run: run) } }.buttonStyle(SoftButton(height: 26)).accessibilityLabel("Open run \(run)") }
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 12)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .card()
        }
    }
}

struct ChangeRow: View {
    @Environment(\.palette) private var palette
    let card: Wire.Card
    var showsStatus = false
    let open: () -> Void

    var body: some View {
        Button(action: open) {
            HStack(spacing: 14) {
                Tag(card.id, card.breaking ? .red : .blue).frame(minWidth: 34, alignment: .leading)
                VStack(alignment: .leading, spacing: 2) {
                    Text(card.summary).font(.system(size: 14.5, weight: .semibold)).lineLimit(2).multilineTextAlignment(.leading)
                    Text(line).foregroundStyle(palette.ink2).lineLimit(1)
                }
                Spacer(minLength: 0)
                if showsStatus { Tag(card.statusText, card.status == "approved" ? .green : card.status == "rejected" ? .amber : .gray) }
                Image(systemName: "chevron.right").font(.system(size: 12, weight: .bold)).foregroundStyle(palette.ink3).accessibilityHidden(true)
            }
            .padding(.horizontal, 18)
            .padding(.vertical, 14)
        }
        .buttonStyle(RowButton())
    }

    private var line: String {
        var parts = [card.breaking ? "Breaking" : nil, "from \(card.from.name)", card.about, Moment.ago(card.createdAt)].compactMap { $0 }
        if let against = card.contradicts, !against.isEmpty { parts.insert("contradicts \(against.joined(separator: ", "))", at: 0) }
        return parts.joined(separator: " · ")
    }
}
