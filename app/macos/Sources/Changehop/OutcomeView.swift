import AppKit
import ChangehopKit
import SwiftUI

/// Shown only after the core has done it: the change on its way to each agent it named.
struct OutcomeView: View {
    @Environment(\.palette) private var palette
    @Environment(\.accessibilityReduceMotion) private var still
    let store: Store
    let outcome: Outcome
    @State private var copied = false

    private var back: Bool { outcome.kind == .reject }

    var body: some View {
        ScrollView {
            VStack(spacing: 0) {
                VStack(spacing: 8) {
                    Text(outcome.title).font(.system(size: 34, weight: .bold)).tracking(-0.6).multilineTextAlignment(.center).accessibilityAddTraits(.isHeader)
                    if !outcome.text.isEmpty { Text(said: outcome.text).font(.system(size: 14.5)).foregroundStyle(palette.ink2).multilineTextAlignment(.center) }
                }
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: 620)
                .padding(.top, 14)
                if outcome.landings.isEmpty {
                    LogoMark(color: palette.arc).frame(width: 120, height: 120).padding(.vertical, 44)
                } else {
                    way.frame(height: max(300, CGFloat(outcome.landings.count) * 130 + 80))
                }
                if let line = outcome.copy {
                    VStack(spacing: 10) {
                        Text("Start a new session with it and say:").foregroundStyle(palette.ink2)
                        HStack(spacing: 12) {
                            Text(line).fontWeight(.semibold).textSelection(.enabled)
                            Button(copied ? "Copied" : "Copy") {
                                NSPasteboard.general.clearContents()
                                NSPasteboard.general.setString(line, forType: .string)
                                copied = true
                            }
                            .buttonStyle(SoftButton(height: 28))
                        }
                        .padding(14)
                        .card(radius: 14)
                    }
                    .padding(.bottom, 24)
                }
                HStack(spacing: 10) {
                    Button("Back to Home") { Task { await store.show(.home) } }.buttonStyle(SoftButton(height: 40))
                    if let next = store.summary?.changes?.first, outcome.kind != .handoff {
                        Button("Review \(next.id)") { Task { await store.show(change: next.id) } }.buttonStyle(SoftButton(kind: .main, height: 40)).keyboardShortcut(.defaultAction)
                    }
                }
            }
            .frame(maxWidth: .infinity)
            .padding(EdgeInsets(top: 0, leading: 28, bottom: 28, trailing: 28))
        }
        .scrollBounceBehavior(.basedOnSize)
        .id(outcome.id)
    }

    private var way: some View {
        GeometryReader { box in
            let from = CGPoint(x: box.size.width * 0.2, y: box.size.height * 0.56)
            let n = outcome.landings.count
            let spots = outcome.landings.enumerated().map { i, l in (l, CGPoint(x: box.size.width * 0.6, y: box.size.height * (n == 1 ? 0.56 : 0.26 + 0.56 * CGFloat(i) / CGFloat(n - 1)))) }
            let paths = spots.map { _, to in
                let a = CGPoint(x: from.x + 44, y: from.y - 34), d = CGPoint(x: to.x - 48, y: to.y - 8)
                let top = min(a.y, d.y) - 74
                return Path { $0.move(to: a); $0.addCurve(to: d, control1: CGPoint(x: a.x + (d.x - a.x) * 0.2, y: top), control2: CGPoint(x: a.x + (d.x - a.x) * 0.76, y: top)) }
            }
            ZStack(alignment: .topLeading) {
                ForEach(Array(paths.enumerated()), id: \.offset) { _, path in
                    path.stroke(palette.arc.opacity(0.10), style: StrokeStyle(lineWidth: 14, lineCap: .round))
                    path.stroke(palette.arc.opacity(0.5), style: StrokeStyle(lineWidth: 2.5, lineCap: .round, dash: [1, 9]))
                }
                if !still { Flight(paths: paths, color: back ? palette.red : palette.brand).allowsHitTesting(false) }
                VStack(spacing: 8) {
                    LogoTile(size: 82)
                    Text("You").fontWeight(.semibold)
                }
                .position(x: from.x, y: from.y + 12)
                ForEach(Array(spots.enumerated()), id: \.offset) { i, spot in
                    Landed(landing: spot.0, color: back ? palette.red : Palette.mint, delay: Flight.travel + Double(i) * Flight.gap, still: still).position(spot.1)
                }
            }
        }
        .accessibilityElement(children: .combine)
    }

    /// The agent, which gives a little when the change lands on it.
    private struct Landed: View {
        @Environment(\.palette) private var palette
        let landing: Outcome.Landing
        let color: Color
        let delay: Double
        let still: Bool
        @State private var hit = false

        var body: some View {
            AgentMark(id: landing.id, name: landing.name, size: 64)
                .keyframeAnimator(initialValue: CGSize(width: 1, height: 1), trigger: hit) { view, size in
                    view.scaleEffect(x: size.width, y: size.height, anchor: .bottom)
                } keyframes: { _ in
                    KeyframeTrack(\.width) { CubicKeyframe(1.14, duration: 0.1); SpringKeyframe(1, duration: 0.45, spring: .bouncy) }
                    KeyframeTrack(\.height) { CubicKeyframe(0.8, duration: 0.1); SpringKeyframe(1, duration: 0.45, spring: .bouncy) }
                }
                .background {
                    RoundedRectangle(cornerRadius: 22, style: .continuous).stroke(color, lineWidth: 3).scaleEffect(hit ? 1.7 : 0.9).opacity(hit || still ? 0 : 0.8).animation(.easeOut(duration: 0.7), value: hit)
                }
                .overlay(alignment: .leading) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(landing.name).font(.system(size: 14, weight: .semibold))
                        Text(said: sentence(landing.line)).font(.system(size: 12)).foregroundStyle(palette.ink2).fixedSize(horizontal: false, vertical: true)
                    }
                    .frame(width: 230, alignment: .leading)
                    .offset(x: 80)
                }
                .task {
                    guard !still else { return }
                    try? await Task.sleep(for: .seconds(delay))
                    if !Task.isCancelled { hit = true }
                }
        }
    }
}

/// A change and its tail fly each path once. Core Animation, so nothing waits for it.
private struct Flight: NSViewRepresentable {
    static let travel = 1.15, gap = 0.12
    let paths: [Path]
    let color: Color

    func makeNSView(context: Context) -> Sky { Sky() }
    func updateNSView(_ view: Sky, context: Context) { view.fly(paths, NSColor(color).cgColor) }

    final class Sky: NSView {
        private var flown = false
        override var isFlipped: Bool { true }
        override init(frame: NSRect) {
            super.init(frame: frame)
            wantsLayer = true
        }
        required init?(coder: NSCoder) { nil }
        override func hitTest(_ point: NSPoint) -> NSView? { nil }

        func fly(_ paths: [Path], _ color: CGColor) {
            // Once: a window that changes size does not send it again.
            guard !flown, let layer else { return }
            flown = true
            let start = CACurrentMediaTime()
            for (i, path) in paths.enumerated() {
                for tail in 0..<9 {
                    let dot = CALayer(), size = CGFloat(30 - tail * 3)
                    dot.bounds = CGRect(x: 0, y: 0, width: size, height: size)
                    dot.cornerRadius = size / 2
                    dot.backgroundColor = color
                    dot.opacity = 0
                    let move = CAKeyframeAnimation(keyPath: "position")
                    move.path = path.cgPath
                    move.calculationMode = .paced
                    let show = CAKeyframeAnimation(keyPath: "opacity")
                    let full = tail == 0 ? 1 : 0.55 - Double(tail) * 0.05
                    show.values = [0, full, full, 0]
                    show.keyTimes = [0, 0.08, 0.94, 1]
                    let both = CAAnimationGroup()
                    both.animations = [move, show]
                    both.duration = Flight.travel - 0.25
                    both.beginTime = start + 0.25 + Double(i) * Flight.gap + Double(tail) * 0.03
                    both.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
                    dot.add(both, forKey: "fly")
                    layer.addSublayer(dot)
                }
            }
        }
    }
}
