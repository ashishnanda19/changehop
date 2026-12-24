import AppKit
import ChangehopKit
import SwiftUI

struct ModeScreen: View {
    @Environment(\.palette) private var palette
    @Environment(\.accessibilityReduceMotion) private var still
    @Environment(\.windowIsSeen) private var seen
    let store: Store

    private var automatic: Bool { store.summary?.mode == .automatic }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                HStack(alignment: .top) {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(automatic ? "Ordinary changes go straight through" : "Every change stops for you").font(.system(size: 30, weight: .bold)).tracking(-0.5)
                        Text(automatic ? "Risky ones still come to you first." : "Nothing is sent or started without your approval.").font(.system(size: 14.5)).foregroundStyle(palette.ink2)
                    }
                    Spacer()
                    if store.isAsking { ProgressView().controlSize(.small).padding(.top, 8).accessibilityLabel("Asking which agents changehop can start") }
                    Segments(selection: store.summary?.mode ?? .manual, options: [(.manual, "Manual"), (.automatic, "Automatic")]) { choice in
                        guard choice != store.summary?.mode else { return }
                        Task { if choice == .manual { await store.turnManual() } else { await store.askAutomatic() } }
                    }
                    .disabled(store.isAsking || store.isLocked && !automatic)
                }
                belt
                if store.isLocked { UnlockCard(store: store) }
                HStack(alignment: .top, spacing: 22) {
                    VStack(alignment: .leading, spacing: 22) {
                        list("In automatic mode, a change still waits for you if", (store.mode?.rules ?? []).map { $0.prefix(1).uppercased() + $0.dropFirst() + "." })
                        list("Limits on what changehop starts by itself", store.mode?.limits ?? [])
                    }
                    .frame(maxWidth: .infinity)
                    VStack(alignment: .leading, spacing: 22) {
                        did
                        runs
                    }
                    .frame(maxWidth: .infinity)
                }
            }
            .padding(EdgeInsets(top: 0, leading: 28, bottom: 28, trailing: 28))
        }
    }

    private var belt: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("Example: what \(automatic ? "automatic" : "manual") mode does with a change").font(.system(size: 12, weight: .semibold)).foregroundStyle(palette.ink3).padding(EdgeInsets(top: 14, leading: 18, bottom: 0, trailing: 18))
            ZStack {
                Belt(automatic: automatic, moving: seen && !still, ordinary: palette.brand, risky: Color(hex: 0xC93B2B), track: palette.arc)
                GeometryReader { box in
                    LogoTile(size: 46).position(x: box.size.width / 2, y: Belt.line)
                    Text("You").fontWeight(.semibold).position(x: box.size.width / 2 + 62, y: 14)
                    Text("From an agent").font(.system(size: 12)).foregroundStyle(palette.ink2).position(x: 62, y: Belt.line + 34)
                    Text(automatic ? "To the other agents" : "Goes on after your yes").font(.system(size: 12)).foregroundStyle(palette.ink2).position(x: box.size.width - 78, y: Belt.line + 34)
                }
            }
            .frame(height: 164)
        }
        .card()
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(automatic ? "Example: a new field goes straight to the other agents. A change that deletes data, or a new dependency, goes to you first." : "Example: every change goes to you first.")
    }

    private func list(_ title: String, _ lines: [String]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionLabel(title)
            VStack(alignment: .leading, spacing: 10) {
                ForEach(lines, id: \.self) { line in
                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        Circle().fill(palette.ink3).frame(width: 5, height: 5).accessibilityHidden(true)
                        Text(said: line).fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .card()
        }
    }

    private static let names: [String: (String, Tag.Kind)] = [
        "approved": ("Approved", .green), "asked": ("Left for you", .blue), "ran": ("Started an agent", .blue), "could-not-run": ("Could not start", .amber),
        "stopped": ("Stopped", .amber), "undone": ("Undone", .gray), "mode": ("Mode", .gray),
    ]

    private var did: some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionLabel("What changehop did by itself")
            VStack(alignment: .leading, spacing: 0) {
                let all = (store.mode?.decisions ?? []).prefix(12)
                if all.isEmpty { Text("Nothing yet.").foregroundStyle(palette.ink2).padding(16) }
                ForEach(Array(all.enumerated()), id: \.offset) { i, d in
                    if i > 0 { Rectangle().fill(palette.line).frame(height: 1) }
                    HStack(alignment: .top, spacing: 12) {
                        VStack(alignment: .leading, spacing: 4) {
                            HStack(spacing: 8) {
                                let (name, kind) = Self.names[d.action] ?? (d.action, .gray)
                                Tag(name, kind)
                                Text([d.change, Moment.ago(d.at)].compactMap { $0 }.joined(separator: " · ")).font(.system(size: 12)).foregroundStyle(palette.ink2)
                            }
                            if let reason = d.reason { Text(said: sentence(reason)).fixedSize(horizontal: false, vertical: true) }
                        }
                        Spacer(minLength: 0)
                        if let id = d.change, !store.isLocked {
                            Button("Open") { Task { await store.show(change: id) } }.buttonStyle(SoftButton(height: 26)).accessibilityLabel("Open \(id)")
                            if d.canUndo { Button("Undo") { Task { await store.askUndo(id) } }.buttonStyle(SoftButton(height: 26)).accessibilityLabel("Undo \(id)") }
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 12)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .card()
        }
    }

    private var runs: some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionLabel("Runs")
            if store.runs.isEmpty { Text("changehop has not started an agent here.").foregroundStyle(palette.ink2).padding(16).frame(maxWidth: .infinity, alignment: .leading).card() }
            ForEach(store.runs.prefix(6)) { r in
                Button { Task { await store.show(run: r.id) } } label: {
                    HStack(spacing: 12) {
                        AgentMark(id: r.agent.id, name: r.agent.name, size: 28)
                        VStack(alignment: .leading, spacing: 1) {
                            Text("\(r.agent.name) on \(r.change)").fontWeight(.semibold)
                            Text("\(r.id) · \(Moment.ago(r.startedAt))").font(.system(size: 12)).foregroundStyle(palette.ink2)
                        }
                        Spacer(minLength: 0)
                        RunTag(running: r.isRunning, problem: r.problem)
                    }
                    .padding(13)
                }
                .buttonStyle(RowButton(radius: 15))
                .disabled(store.isLocked)
            }
        }
    }
}

struct RunTag: View {
    let running: Bool
    let problem: String?

    var body: some View {
        if running { Tag("Running", .green) } else if let problem { Tag(problem.prefix(1).uppercased() + problem.dropFirst(), .red) } else { Tag("Finished", .gray) }
    }
}

/// Labels that move along a belt: risky ones turn up to the person. An example, never real changes.
private struct Belt: NSViewRepresentable {
    static let line: CGFloat = 104
    let automatic: Bool
    let moving: Bool
    let ordinary, risky, track: Color

    func makeNSView(context: Context) -> Track { Track() }
    func updateNSView(_ view: Track, context: Context) { view.show(self) }

    final class Track: NSView {
        private static let examples: [(String, Bool)] = [("New field", false), ("Deletes data", true), ("Clearer label", false), ("New dependency", true), ("Extra filter", false)]
        private var now: Belt?
        private var drawn: CGFloat = 0
        override var isFlipped: Bool { true }
        override init(frame: NSRect) {
            super.init(frame: frame)
            wantsLayer = true
            layer?.masksToBounds = true
        }
        required init?(coder: NSCoder) { nil }
        override func hitTest(_ point: NSPoint) -> NSView? { nil }

        func show(_ belt: Belt) {
            let same = now.map { $0.automatic == belt.automatic && $0.moving == belt.moving && $0.ordinary == belt.ordinary } ?? false
            now = belt
            if !same { draw() }
        }

        override func layout() {
            super.layout()
            if bounds.width != drawn { draw() }
        }

        private func draw() {
            guard let belt = now, let layer, bounds.width > 0 else { return }
            drawn = bounds.width
            layer.sublayers?.forEach { $0.removeFromSuperlayer() }
            let y = Belt.line, mid = bounds.width / 2
            let through = CGMutablePath(), up = CGMutablePath()
            through.move(to: CGPoint(x: -70, y: y)); through.addLine(to: CGPoint(x: bounds.width + 70, y: y))
            up.move(to: CGPoint(x: -70, y: y)); up.addLine(to: CGPoint(x: mid - 50, y: y))
            up.addCurve(to: CGPoint(x: mid, y: 6), control1: CGPoint(x: mid - 6, y: y), control2: CGPoint(x: mid, y: y - 26))
            for path in belt.automatic ? [through, up] : [up] {
                let line = CAShapeLayer()
                line.path = path
                line.fillColor = nil
                line.strokeColor = NSColor(belt.track).withAlphaComponent(0.14).cgColor
                line.lineWidth = 12
                line.lineCap = .round
                layer.addSublayer(line)
            }
            let scale = window?.backingScaleFactor ?? 2, font = NSFont.systemFont(ofSize: 12, weight: .semibold)
            for (i, (text, risky)) in Self.examples.enumerated() {
                let path = belt.automatic && !risky ? through : up
                let width = (text as NSString).size(withAttributes: [.font: font]).width + 26
                let pill = CALayer()
                pill.bounds = CGRect(x: 0, y: 0, width: width, height: 28)
                pill.cornerRadius = 14
                pill.backgroundColor = NSColor(risky ? belt.risky : belt.ordinary).cgColor
                let label = CATextLayer()
                label.string = NSAttributedString(string: text, attributes: [.font: font, .foregroundColor: NSColor.white])
                label.alignmentMode = .center
                label.contentsScale = scale
                label.frame = CGRect(x: 0, y: 6, width: width, height: 18)
                pill.addSublayer(label)
                layer.addSublayer(pill)
                guard belt.moving else {
                    // Standing still: the first ones on the belt, one at its end.
                    pill.isHidden = i > 2
                    pill.position = i == 0 ? (belt.automatic ? CGPoint(x: bounds.width * 0.8, y: y) : CGPoint(x: mid, y: 40)) : i == 1 ? (belt.automatic ? CGPoint(x: mid, y: 40) : CGPoint(x: bounds.width * 0.3, y: y)) : CGPoint(x: bounds.width * 0.12, y: y)
                    continue
                }
                let move = CAKeyframeAnimation(keyPath: "position")
                move.path = path
                move.calculationMode = .paced
                let fade = CAKeyframeAnimation(keyPath: "opacity")
                fade.values = [1, 1, 0]
                fade.keyTimes = [0, 0.92, 1]
                let both = CAAnimationGroup()
                both.animations = [move, fade]
                both.duration = 10
                both.repeatCount = .infinity
                both.timeOffset = Double(i) * 2
                pill.add(both, forKey: "belt")
            }
        }
    }
}
