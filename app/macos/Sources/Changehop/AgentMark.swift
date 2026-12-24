import AppKit
import SwiftUI

/// An agent: its own app's icon when that is on this Mac, else a simple mark drawn for changehop.
struct AgentMark: View {
    let id: String
    let name: String
    let size: CGFloat

    var body: some View {
        Group {
            if let icon = Self.icon(for: id) {
                // App icons bring their own margin.
                Image(nsImage: icon).resizable().interpolation(.high).scaleEffect(1.14)
            } else {
                let look = Self.look(for: id)
                RoundedRectangle(cornerRadius: size * 0.31, style: .continuous)
                    .fill(look.back.gradient)
                    .overlay {
                        if let path = look.path {
                            path.applying(CGAffineTransform(scaleX: size * 0.58 / 24, y: size * 0.58 / 24))
                                .stroke(look.front, style: StrokeStyle(lineWidth: size * 0.058, lineCap: .round, lineJoin: .round))
                                .frame(width: size * 0.58, height: size * 0.58)
                        } else {
                            Text(name.prefix(1).uppercased()).font(.system(size: size * 0.44, weight: .semibold)).foregroundStyle(look.front)
                        }
                    }
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }

    private struct Look {
        let back, front: Color
        let path: Path?
    }

    private static func look(for id: String) -> Look {
        switch id {
        case "claude-code":
            Look(back: Color(hex: 0xFFB98D), front: Color(hex: 0x3B1B0B), path: Path { p in
                p.move(to: CGPoint(x: 5.5, y: 7.5)); p.addLine(to: CGPoint(x: 10, y: 12)); p.addLine(to: CGPoint(x: 5.5, y: 16.5))
                p.move(to: CGPoint(x: 13, y: 16.5)); p.addLine(to: CGPoint(x: 18.5, y: 16.5))
            })
        case "cursor":
            Look(back: Color(hex: 0xE9EBF6), front: Color(hex: 0x1B1E2E), path: Path { p in
                p.move(to: CGPoint(x: 8.5, y: 4.5)); p.addCurve(to: CGPoint(x: 12, y: 7.3), control1: CGPoint(x: 10.5, y: 4.5), control2: CGPoint(x: 12, y: 5.5))
                p.addCurve(to: CGPoint(x: 15.5, y: 4.5), control1: CGPoint(x: 12, y: 5.5), control2: CGPoint(x: 13.5, y: 4.5))
                p.move(to: CGPoint(x: 12, y: 7.3)); p.addLine(to: CGPoint(x: 12, y: 16.7))
                p.move(to: CGPoint(x: 8.5, y: 19.5)); p.addCurve(to: CGPoint(x: 12, y: 16.7), control1: CGPoint(x: 10.5, y: 19.5), control2: CGPoint(x: 12, y: 18.5))
                p.addCurve(to: CGPoint(x: 15.5, y: 19.5), control1: CGPoint(x: 12, y: 18.5), control2: CGPoint(x: 13.5, y: 19.5))
            })
        case "antigravity":
            Look(back: Color(hex: 0x86E8C8), front: Color(hex: 0x0B3527), path: Path { p in
                p.addEllipse(in: CGRect(x: 8.3, y: 4.5, width: 7.4, height: 7.4))
                p.move(to: CGPoint(x: 6.5, y: 18.5)); p.addLine(to: CGPoint(x: 17.5, y: 18.5))
                p.move(to: CGPoint(x: 9.5, y: 15.2)); p.addLine(to: CGPoint(x: 14.5, y: 15.2))
            })
        case "codex":
            Look(back: Color(hex: 0xC9D2FF), front: Color(hex: 0x16205E), path: Path { p in
                p.move(to: CGPoint(x: 9, y: 6.5)); p.addLine(to: CGPoint(x: 4, y: 12)); p.addLine(to: CGPoint(x: 9, y: 17.5))
                p.move(to: CGPoint(x: 15, y: 6.5)); p.addLine(to: CGPoint(x: 20, y: 12)); p.addLine(to: CGPoint(x: 15, y: 17.5))
            })
        default:
            Look(back: Color(hex: 0xDDE1F2), front: Color(hex: 0x2A3050), path: nil)
        }
    }

    @MainActor private static var icons: [String: NSImage?] = [:]

    /// Claude Code has no app of its own (the Claude app is another product), so it keeps the drawn mark.
    @MainActor private static func icon(for id: String) -> NSImage? {
        if let known = icons[id] { return known }
        let bundle = ["cursor": "com.todesktop.230313mzl4w4u92", "antigravity": "com.google.antigravity"][id]
        let icon = bundle.flatMap { NSWorkspace.shared.urlForApplication(withBundleIdentifier: $0) }.map { NSWorkspace.shared.icon(forFile: $0.path) }
        icons[id] = icon
        return icon
    }
}
