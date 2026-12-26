import AppKit
import SwiftUI

/// An empty toolbar gives the window's own buttons their place inside the sidebar.
struct RoomForWindowButtons: NSViewRepresentable {
    func makeNSView(context: Context) -> NSView { Spy() }
    func updateNSView(_ view: NSView, context: Context) {}

    private final class Spy: NSView {
        override func viewWillMove(toWindow new: NSWindow?) {
            guard let new, new.toolbar == nil, new.styleMask.contains(.titled) else { return }
            new.toolbar = NSToolbar()
            new.toolbarStyle = .unified
            new.titlebarSeparatorStyle = .none
        }
    }
}

/// A screen fades in once when it opens. Nothing else in the app moves by itself. Skipped with Reduce Motion.
private struct Appears: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var still
    @State private var here = false

    func body(content: Content) -> some View {
        content
            .opacity(here || still ? 1 : 0)
            .offset(y: here || still ? 0 : 6)
            .onAppear { withAnimation(still ? nil : .easeOut(duration: 0.2)) { here = true } }
    }
}

extension View {
    func appears() -> some View { modifier(Appears()) }
}
