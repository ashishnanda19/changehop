import AppKit
import SwiftUI

/// An agent's logo on a white tile, as on the website. build.sh puts the logos into the app; without one it is a letter.
struct AgentMark: View {
    let id: String
    let name: String
    let size: CGFloat

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: size * 0.26, style: .continuous)
        shape.fill(.white)
            .overlay {
                if let logo = Self.logo(for: id) {
                    Image(nsImage: logo).resizable().interpolation(.high).scaledToFit().frame(width: size * Self.width(of: id), height: size * Self.width(of: id))
                } else {
                    Text(name.prefix(1).uppercased()).font(.system(size: size * 0.44, weight: .medium)).foregroundStyle(Palette.light.ink)
                }
            }
            .overlay(shape.strokeBorder(Color(hex: 0x0E1120, 0.10)))
            .frame(width: size, height: size)
            .accessibilityHidden(true)
    }

    /// How large each logo stands on its tile, so that they look equally large (site/src/marks.tsx).
    private static func width(of id: String) -> CGFloat { ["claude-code": 0.675, "antigravity": 0.75, "cursor": 0.625, "codex": 0.95][id] ?? 0.575 }

    @MainActor private static var logos: [String: NSImage?] = [:]

    @MainActor private static func logo(for id: String) -> NSImage? {
        if let known = logos[id] { return known }
        let logo = ["claude-code", "antigravity", "cursor", "codex"].contains(id) ? Bundle.main.url(forResource: "agent-\(id)", withExtension: "svg").flatMap(NSImage.init(contentsOf:)) : nil
        logos[id] = logo
        return logo
    }
}
