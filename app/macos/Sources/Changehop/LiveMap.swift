import ChangehopKit
import SwiftUI

/// The agents and you. Each agent keeps its place; light moves only where something is on its way.
struct LiveMap: View {
    @Environment(\.palette) private var palette
    @Environment(\.accessibilityReduceMotion) private var still
    @Environment(\.windowIsSeen) private var seen
    let store: Store

    private struct Spot: Identifiable {
        let agent: Wire.Agent
        let center: CGPoint
        let left: Bool
        let size: CGFloat
        /// From the agent to you on the left, from you to the agent on the right.
        let arc: Curve
        var id: String { agent.id }
    }

    struct Curve {
        let a, b, c, d: CGPoint
        var path: Path { Path { $0.move(to: a); $0.addCurve(to: d, control1: b, control2: c) } }
        var reversed: Curve { Curve(a: d, b: c, c: b, d: a) }
        func at(_ t: CGFloat) -> CGPoint {
            func mix(_ p: KeyPath<CGPoint, CGFloat>) -> CGFloat {
                let u = 1 - t
                return u * u * u * a[keyPath: p] + 3 * u * u * t * b[keyPath: p] + 3 * u * t * t * c[keyPath: p] + t * t * t * d[keyPath: p]
            }
            return CGPoint(x: mix(\.x), y: mix(\.y))
        }
    }

    static let shown = 6
    /// How wide the words under and beside an icon are.
    private static let under: CGFloat = 190, beside: CGFloat = 134

    var body: some View {
        GeometryReader { box in
            let gate = CGPoint(x: box.size.width * 0.482, y: box.size.height * 0.62)
            let spots = spots(in: box.size, gate: gate)
            ZStack(alignment: .topLeading) {
                dots
                Canvas { g, _ in
                    for s in spots {
                        g.stroke(s.arc.path, with: .color(palette.arc.opacity(0.10)), style: StrokeStyle(lineWidth: 14, lineCap: .round))
                        g.stroke(s.arc.path, with: .color(palette.arc.opacity(0.55)), style: StrokeStyle(lineWidth: 2.5, lineCap: .round, dash: [1, 9]))
                    }
                }
                .allowsHitTesting(false)
                .accessibilityHidden(true)
                Lights(lights: lights(spots), moving: seen && !still).allowsHitTesting(false).accessibilityHidden(true)
                ForEach(spots) { node($0) }
                orbs(spots)
                gateButton.position(gate)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Map of your agents")
    }

    private var dots: some View {
        Canvas { g, size in
            for x in stride(from: 11, to: size.width, by: 22) {
                for y in stride(from: 11, to: size.height, by: 22) {
                    g.fill(Path(ellipseIn: CGRect(x: x, y: y, width: 2.4, height: 2.4)), with: .color(palette.dots))
                }
            }
        }
        .mask(EllipticalGradient(stops: [.init(color: .black, location: 0), .init(color: .clear, location: 1)], center: UnitPoint(x: 0.5, y: 0.6), endRadiusFraction: 0.6))
        .accessibilityHidden(true)
    }

    private var agents: [Wire.Agent] { store.project?.agents ?? [] }
    private func status(_ id: String) -> Wire.AgentStatus? { store.summary?.agents?.first { $0.agentId == id } }
    private func isRunning(_ id: String) -> Bool { store.summary?.runs?.contains { $0.agent.id == id && $0.status == "running" } ?? false }

    private func lastRun(_ id: String) -> String? { store.isLocked ? nil : store.runs.first { $0.agent.id == id }?.id }

    /// The first on the left, the others on the right; from four on, half and half.
    private func spots(in size: CGSize, gate: CGPoint) -> [Spot] {
        let all = Array(agents.prefix(Self.shown))
        let onLeft = all.count < 4 ? min(1, all.count) : all.count / 2
        let icon: CGFloat = all.count > 4 ? 50 : 64
        return all.enumerated().map { i, agent in
            let left = i < onLeft
            let row = left ? i : i - onLeft, rows = left ? onLeft : all.count - onLeft
            let y = rows == 1 ? size.height * (left ? 0.62 : 0.45) : size.height * (0.24 + 0.5 * CGFloat(row) / CGFloat(rows - 1))
            // On the right, the words beside the icon need their room in a narrow window too.
            let center = CGPoint(x: left ? max(size.width * 0.16, Self.under / 2 + 12) : min(size.width * 0.79, size.width - 16 - Self.beside - 13 - icon / 2), y: y)
            let side: CGFloat = left ? -1 : 1
            let from = CGPoint(x: center.x - side * icon * 0.1, y: center.y - icon * 0.62)
            let to = CGPoint(x: gate.x + side * 34, y: gate.y - 62)
            let dx = to.x - from.x
            // High enough to hop over, and never out of the picture.
            let top = max(min(from.y, to.y) - 40 - abs(dx) * 0.13, 6)
            let curve = Curve(a: from, b: CGPoint(x: from.x + dx * 0.14, y: top), c: CGPoint(x: to.x - dx * 0.2, y: top), d: to)
            return Spot(agent: agent, center: center, left: left, size: icon, arc: left ? curve : curve.reversed)
        }
    }

    private func lights(_ spots: [Spot]) -> [Lights.Light] {
        guard !store.isLocked else { return [] }
        let publishing = Set(store.summary?.changes?.map(\.from.id) ?? [])
        let getting = Set(store.changes?.notApplied.map(\.id) ?? [])
        return spots.flatMap { s -> [Lights.Light] in
            let toYou = s.left ? s.arc : s.arc.reversed
            var out: [Lights.Light] = []
            if publishing.contains(s.id) { out.append(.init(path: toYou.path, color: palette.arc)) }
            if getting.contains(s.id) || isRunning(s.id) { out.append(.init(path: toYou.reversed.path, color: Palette.mint)) }
            return out
        }
    }

    // MARK: Parts

    private func node(_ s: Spot) -> some View {
        let label = VStack(alignment: s.left ? .center : .leading, spacing: 1) {
            Text(s.agent.name).font(.system(size: 14, weight: .semibold))
            if let status = status(s.id) {
                Text(status.now)
                    .font(.system(size: 12))
                    .foregroundStyle(isRunning(s.id) ? palette.green : palette.ink2)
                    .multilineTextAlignment(s.left ? .center : .leading)
                    .lineLimit(3)
                    .fixedSize(horizontal: false, vertical: true)
            }
            let held = (store.summary?.changes ?? []).filter { $0.from.id == s.id }.map(\.id)
            if !held.isEmpty {
                Text(held.count > 3 ? "\(held.count) changes wait for you" : "\(held.joined(separator: ", ")) \(held.count == 1 ? "waits" : "wait") for you").font(.system(size: 12, weight: .medium)).foregroundStyle(palette.amber)
            }
        }
        let mark = AgentMark(id: s.id, name: s.agent.name, size: s.size)
            .shadow(color: palette.shadow, radius: 9, y: 6)
            .background {
                if isRunning(s.id) { TurningRing(color: Palette.mint, radius: s.size * 0.38, moving: seen && !still).padding(-8) }
            }
        return Group {
            if s.left {
                mark.overlay(alignment: .top) { label.frame(width: Self.under).offset(y: s.size + 9) }
            } else {
                mark.overlay(alignment: .leading) { label.frame(width: Self.beside, alignment: .leading).offset(x: s.size + 13) }
            }
        }
        .onTapGesture { if let run = lastRun(s.id) { Task { await store.show(run: run) } } }
        .help(lastRun(s.id).map { "Open its last run, \($0)" } ?? "")
        .position(s.center)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(s.agent.name). \(status(s.id)?.now ?? "")")
        .accessibilityAddTraits(lastRun(s.id) == nil ? [] : .isButton)
        .accessibilityAction { if let run = lastRun(s.id) { Task { await store.show(run: run) } } }
    }

    /// The waiting changes, on their way to you.
    private func orbs(_ spots: [Spot]) -> some View {
        let changes = store.summary?.changes ?? []
        let placed: [(card: Wire.Card, at: CGPoint, index: Int)] = spots.flatMap { s -> [(Wire.Card, CGPoint, Int)] in
            let toYou = s.left ? s.arc : s.arc.reversed
            return changes.filter { $0.from.id == s.id }.prefix(3).enumerated().map { i, c in (c, toYou.at(0.78 - 0.24 * CGFloat(i)), i) }
        }
        return ForEach(placed, id: \.card.id) { item in
            Afloat(moving: seen && !still, delay: Double(item.index) * 0.7) {
                Button { Task { await store.show(change: item.card.id) } } label: {
                    Text(item.card.id)
                        .font(.system(size: 13, weight: .bold))
                        .foregroundStyle(.white)
                        .padding(.horizontal, 15)
                        .frame(height: 32)
                        .background((item.card.breaking ? Color(hex: 0xD8402F) : Color(hex: 0x4960F2)).gradient, in: .capsule)
                        .contentShape(.capsule)
                }
                .buttonStyle(.plain)
                .help(item.card.summary)
                .accessibilityLabel("Open \(item.card.id): \(item.card.summary)")
                .padding(6)
            }
            .shadow(color: (item.card.breaking ? Color(hex: 0xD8402F) : Color(hex: 0x4960F2)).opacity(0.4), radius: 9, y: 6)
            .fixedSize()
            .position(item.at)
        }
    }

    private var gateButton: some View {
        let waiting = store.summary?.waiting ?? 0
        return Button { Task { await store.show(.changes) } } label: {
            ZStack {
                if waiting > 0 {
                    Text("\(waiting)").font(.system(size: waiting > 99 ? 34 : 50, weight: .semibold)).tracking(-2).contentTransition(.numericText())
                } else {
                    Image(systemName: "checkmark").font(.system(size: 42, weight: .bold))
                }
            }
            .foregroundStyle(.white)
            .frame(width: 104, height: 104)
            .background((waiting > 0 ? palette.brand : Color(hex: 0x178A57)).gradient, in: RoundedRectangle(cornerRadius: 30, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 30, style: .continuous).strokeBorder(.white.opacity(0.25)))
            .background(RoundedRectangle(cornerRadius: 39, style: .continuous).fill((waiting > 0 ? palette.arc : Palette.mint).opacity(0.13)).padding(-9))
            .shadow(color: (waiting > 0 ? palette.brand : Color(hex: 0x178A57)).opacity(0.4), radius: 22, y: 14)
            .overlay(alignment: .bottom) { Text("You").font(.system(size: 13, weight: .semibold)).foregroundStyle(palette.ink).offset(y: 34) }
        }
        .buttonStyle(.plain)
        .animation(still ? nil : .spring(duration: 0.4), value: waiting)
        .accessibilityLabel(waiting > 0 ? "\(things(waiting, "change waits", "changes wait")) for you. Review." : "Nothing waits for you.")
    }
}
