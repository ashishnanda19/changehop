import AppKit
import SwiftUI

/// Whether this window can be seen now. Nothing moves when it cannot.
private struct SeenKey: EnvironmentKey { static let defaultValue = true }
extension EnvironmentValues {
    var windowIsSeen: Bool {
        get { self[SeenKey.self] }
        set { self[SeenKey.self] = newValue }
    }
}

struct WatchesWindow: ViewModifier {
    @State private var seen = true

    func body(content: Content) -> some View {
        content.environment(\.windowIsSeen, seen).background(Watcher { seen = $0 })
    }

    private struct Watcher: NSViewRepresentable {
        let tell: (Bool) -> Void
        func makeNSView(context: Context) -> Spy { Spy(tell) }
        func updateNSView(_ view: Spy, context: Context) {}
    }

    private final class Spy: NSView {
        let tell: (Bool) -> Void
        init(_ tell: @escaping (Bool) -> Void) {
            self.tell = tell
            super.init(frame: .zero)
        }
        required init?(coder: NSCoder) { nil }
        override func viewWillMove(toWindow new: NSWindow?) {
            NotificationCenter.default.removeObserver(self)
            guard let new else { return }
            // An empty toolbar gives the window's buttons their place inside the sidebar.
            if new.toolbar == nil, new.styleMask.contains(.titled) {
                new.toolbar = NSToolbar()
                new.toolbarStyle = .unified
                new.titlebarSeparatorStyle = .none
            }
            NotificationCenter.default.addObserver(self, selector: #selector(changed), name: NSWindow.didChangeOcclusionStateNotification, object: new)
        }
        @objc private func changed() { if let window { tell(window.occlusionState.contains(.visible)) } }
    }
}

/// Lights that travel along paths. Core Animation moves them outside the app's
/// process, so they cost it nothing (SPEC.md, 13b).
struct Lights: NSViewRepresentable {
    struct Light: Equatable {
        let path: Path
        let color: Color
    }
    let lights: [Light]
    let moving: Bool

    func makeNSView(context: Context) -> Canvas { Canvas() }
    func updateNSView(_ view: Canvas, context: Context) { view.show(moving ? lights : []) }

    final class Canvas: NSView {
        private var shown: [Light] = []
        override var isFlipped: Bool { true }
        override init(frame: NSRect) {
            super.init(frame: frame)
            wantsLayer = true
        }
        required init?(coder: NSCoder) { nil }
        override func hitTest(_ point: NSPoint) -> NSView? { nil }

        func show(_ lights: [Light]) {
            guard lights != shown else { return }
            shown = lights
            layer?.sublayers?.forEach { $0.removeFromSuperlayer() }
            for (i, light) in lights.enumerated() {
                let line = CAShapeLayer()
                line.path = light.path.cgPath
                line.fillColor = nil
                line.strokeColor = NSColor(light.color).cgColor
                line.lineWidth = 3
                line.lineCap = .round
                line.lineDashPattern = [44, 900]
                let flow = CABasicAnimation(keyPath: "lineDashPhase")
                flow.fromValue = 44
                flow.toValue = -420
                flow.duration = 3.4
                flow.repeatCount = .infinity
                flow.timeOffset = Double(i) * 1.1
                line.add(flow, forKey: "flow")
                layer?.addSublayer(line)
            }
        }
    }
}

/// Lets its content float a little, or grow a ring around it. Moves the layer only.
struct Afloat<Content: View>: NSViewRepresentable {
    let moving: Bool
    let delay: Double
    let content: Content

    init(moving: Bool, delay: Double = 0, @ViewBuilder content: () -> Content) {
        self.moving = moving
        self.delay = delay
        self.content = content()
    }

    func makeNSView(context: Context) -> NSHostingView<Content> {
        let view = NSHostingView(rootView: content)
        view.wantsLayer = true
        return view
    }

    func updateNSView(_ view: NSHostingView<Content>, context: Context) {
        view.rootView = content
        guard let layer = view.layer else { return }
        if !moving { return layer.removeAnimation(forKey: "float") }
        guard layer.animation(forKey: "float") == nil else { return }
        let float = CABasicAnimation(keyPath: "transform.translation.y")
        float.fromValue = 4
        float.toValue = -4
        float.duration = 1.6
        float.autoreverses = true
        float.repeatCount = .infinity
        float.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
        float.timeOffset = delay
        layer.add(float, forKey: "float")
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView: NSHostingView<Content>, context: Context) -> CGSize? { nsView.fittingSize }
}

/// A part of a ring that turns around an agent while its run is in progress.
struct TurningRing: NSViewRepresentable {
    let color: Color
    let radius: CGFloat
    let moving: Bool

    func makeNSView(context: Context) -> Ring { Ring() }
    func updateNSView(_ view: Ring, context: Context) { view.show(NSColor(color).cgColor, radius, moving) }

    final class Ring: NSView {
        private let line = CAShapeLayer()
        private var radius: CGFloat = 0
        override init(frame: NSRect) {
            super.init(frame: frame)
            wantsLayer = true
            line.fillColor = nil
            line.lineWidth = 3
            line.lineCap = .round
            line.lineDashPattern = [60, 1000]
            layer?.addSublayer(line)
        }
        required init?(coder: NSCoder) { nil }
        override func hitTest(_ point: NSPoint) -> NSView? { nil }
        override func layout() {
            super.layout()
            line.frame = bounds
            line.path = CGPath(roundedRect: bounds.insetBy(dx: 2, dy: 2), cornerWidth: radius, cornerHeight: radius, transform: nil)
        }
        func show(_ color: CGColor, _ radius: CGFloat, _ moving: Bool) {
            line.strokeColor = color
            self.radius = radius
            needsLayout = true
            if !moving { return line.removeAnimation(forKey: "turn") }
            guard line.animation(forKey: "turn") == nil else { return }
            let around = 2 * (bounds.width + bounds.height)
            let turn = CABasicAnimation(keyPath: "lineDashPhase")
            turn.fromValue = 0
            turn.toValue = -1060
            turn.duration = max(2.6, 1060 / max(around, 1) * 2.6)
            turn.repeatCount = .infinity
            line.add(turn, forKey: "turn")
        }
    }
}

/// Content rises in when it first appears. Skipped with Reduce Motion.
struct Rises: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var still
    @State private var here = false
    let step: Int

    func body(content: Content) -> some View {
        content
            .opacity(here || still ? 1 : 0)
            .offset(y: here || still ? 0 : 14)
            .onAppear {
                guard !still else { return }
                withAnimation(.spring(duration: 0.5, bounce: 0.12).delay(Double(min(step, 6)) * 0.045)) { here = true }
            }
    }
}

extension View {
    func rises(_ step: Int = 0) -> some View { modifier(Rises(step: step)) }
}
