import ChangehopKit
import SwiftUI

/// The job, what needs the person, and the agents.
struct HomeView: View {
    @Environment(\.palette) private var palette
    let store: Store
    @State private var showsAll = false

    private var waiting: Int { store.summary?.waiting ?? 0 }
    private var asks: Int { (store.job?.asks ?? 0) + (store.job?.windows.count ?? 0) }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                ZStack(alignment: .bottomTrailing) {
                    hop
                    ScreenHead(title: headline) { if store.canStop { StopButton(store: store).padding(.trailing, 104) } }.padding(.bottom, 18)
                }
                VStack(alignment: .leading, spacing: 18) {
                    if store.isLocked {
                        UnlockCard(store: store)
                    } else {
                        // What needs the person comes first.
                        if let job = store.job, asks > 0 { JobPane(store: store, job: job) }
                        if !cards.isEmpty || !urgent.isEmpty { needsYou }
                        if let job = store.job { if asks == 0 { JobPane(store: store, job: job) } } else if store.cannotShowJobs { UpdatePane() } else { StartPane(store: store) }
                        if !other.isEmpty { alsoOpen }
                    }
                }
                .padding(.top, -22)
                agents
            }
            .padding(EdgeInsets(top: 0, leading: 0, bottom: 26, trailing: 0))
        }
        .scrollBounceBehavior(.basedOnSize)
        .scrollClipDisabled()
    }

    /// Hop looks over the edge of the first window.
    private var hop: some View {
        LogoMark().frame(width: 64, height: 64)
            .background(RadialGradient(colors: [Color(hex: 0xFFD2B0, 0.55), Color(hex: 0x8FA2FF, 0.35), .clear], center: .center, startRadius: 4, endRadius: 92).frame(width: 190, height: 190))
            .offset(x: -22, y: 15)
            .accessibilityHidden(true)
    }

    private var headline: String {
        let n = waiting + asks + urgent.count
        if n > 0 { return n == waiting ? things(n, "change waits for you", "changes wait for you") : things(n, "thing needs you", "things need you") }
        switch store.job?.status {
        case .running: return "Your agents are working"
        case .paused: return "The job is paused"
        default: return "Nothing needs you"
        }
    }

    // MARK: Needs you

    private var cards: [Wire.Card] { store.summary?.changes ?? [] }
    private var urgent: [Wire.Need] { (store.summary?.needs ?? []).filter { ["run", "approval", "hook"].contains($0.kind) } }
    private static let rows = 4

    private var needsYou: some View {
        VStack(spacing: 0) {
                ForEach(Array(urgent.enumerated()), id: \.offset) { i, need in
                    if i > 0 { Line().padding(.horizontal, 16) }
                    note(need.text, need.more, palette.red) {
                        if need.kind == "run", let run = need.ids.first(where: { $0.hasPrefix("r") }) { Button("Open") { Task { await store.show(run: run) } }.buttonStyle(SoftButton(height: 26)).accessibilityLabel("Open run \(run)") }
                    }
                }
                ForEach(Array(cards.prefix(Self.rows).enumerated()), id: \.element.id) { i, card in
                    if i > 0 || !urgent.isEmpty { Line().padding(.horizontal, 16) }
                    ChangeRow(card: card) { Task { await store.show(change: card.id) } }
                }
                if cards.count > Self.rows {
                    Line().padding(.horizontal, 16)
                    Button("Show all \(cards.count)") { Task { await store.show(.changes) } }.buttonStyle(MoreButton()).padding(12)
                }
        }
        .padding(4)
        .pane()
    }

    // MARK: Also open

    /// What the agents ask, and what changehop noticed. Not urgent, in the core's words.
    private var other: [(text: String, more: String?)] {
        let noticed = (store.summary?.needs ?? []).filter { $0.kind == "unpublished" }.map { (text: $0.text, more: $0.more) }
        let shown = Set(cards.map(\.id))
        let blocked = (store.summary?.agents ?? []).flatMap { a in
            a.blocked.filter { line in
                let first = line.prefix { $0 != " " && $0 != ":" }
                // A refusal reaches the agent by itself, so it is nothing to do.
                return !shown.contains(String(first)) && first.wholeMatch(of: /r\d+/) == nil && !line.hasPrefix("you refused ")
            }.map { (text: $0.hasPrefix("asks: ") ? "\(a.name) asks: \($0.dropFirst(6))" : "\(a.name): \($0)", more: String?.none) }
        }
        return blocked + noticed
    }

    private var alsoOpen: some View {
        VStack(alignment: .leading, spacing: 9) {
            SectionLabel("Also open")
            VStack(spacing: 0) {
                ForEach(Array(other.prefix(showsAll ? other.count : 3).enumerated()), id: \.offset) { i, item in
                    if i > 0 { Line().padding(.horizontal, 16) }
                    note(item.text, item.more, palette.ink3) { EmptyView() }
                }
                if other.count > 3, !showsAll {
                    Line().padding(.horizontal, 16)
                    Button("Show all \(other.count)") { showsAll = true }.buttonStyle(MoreButton()).padding(12)
                }
            }
            .padding(4)
            .pane()
        }
    }

    private func note(_ text: String, _ more: String?, _ color: Color, @ViewBuilder _ end: () -> some View) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 11) {
            Circle().fill(color).frame(width: 7, height: 7).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(brief(text, atMost: 110))
                if let more { Text(said: more).font(.system(size: 12)).foregroundStyle(palette.ink2).lineLimit(2) }
            }
            .fixedSize(horizontal: false, vertical: true)
            .help([text, more].compactMap { $0 }.joined(separator: "\n"))
            Spacer(minLength: 0)
            end()
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 11)
    }

    // MARK: Agents

    @ViewBuilder private var agents: some View {
        let all = store.project?.agents ?? []
        if !all.isEmpty {
            VStack(alignment: .leading, spacing: 12) {
                SectionLabel("Your agents")
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 210), spacing: 20, alignment: .top)], alignment: .leading, spacing: 16) {
                    ForEach(all) { agent in
                        let status = store.summary?.agents?.first { $0.agentId == agent.id }
                        let now = status.map { sentence($0.now.replacing(/\bq\d+ (?=")/, with: "")) }
                        let run = store.isLocked ? nil : store.runs.first { $0.agent.id == agent.id }
                        Button { if let run { Task { await store.show(run: run.id) } } } label: {
                            HStack(spacing: 11) {
                                AgentMark(id: agent.id, name: agent.name, size: 38)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(agent.name).font(.system(size: 13.5, weight: .medium)).foregroundStyle(Sky.ink)
                                    if let line = status?.short ?? now { Text(line).font(.system(size: 12)).foregroundStyle(Sky.ink2).lineLimit(1) }
                                }
                                .frame(minHeight: 38)
                                Spacer(minLength: 0)
                            }
                            .contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .allowsHitTesting(run != nil)
                        .help(now ?? "")
                    }
                }
            }
        }
    }
}

struct ChangeRow: View {
    @Environment(\.palette) private var palette
    let card: Wire.Card
    let open: () -> Void

    var body: some View {
        Button(action: open) {
            HStack(spacing: 11) {
                AgentMark(id: card.from.id, name: card.from.name, size: 28)
                VStack(alignment: .leading, spacing: 2) {
                    Text(brief(card.summary)).font(.system(size: 13.5, weight: .medium)).lineLimit(2).multilineTextAlignment(.leading)
                    Text("\(card.from.name) · \(Moment.ago(card.createdAt))").font(.system(size: 12)).foregroundStyle(palette.ink2).lineLimit(1)
                }
                Spacer(minLength: 0)
                if let against = card.contradicts, !against.isEmpty { Tag("Against \(against.joined(separator: ", "))", .amber) }
                if card.breaking { Tag("Breaking", .red) }
                Image(systemName: "chevron.right").font(.system(size: 11, weight: .bold)).foregroundStyle(palette.ink3).accessibilityHidden(true)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
        }
        .buttonStyle(RowButton())
    }
}
