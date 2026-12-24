import SwiftUI

/// changehop's mark: a circle hops across an arc and lands as a square. Drawn on a 100 by 100 field.
enum Logo {
    static let arc: Path = {
        var p = Path()
        p.move(to: CGPoint(x: 26, y: 51))
        p.addCurve(to: CGPoint(x: 73, y: 36), control1: CGPoint(x: 28, y: 18), control2: CGPoint(x: 70, y: 10))
        return p
    }()

    static let solid: Path = {
        var p = Path()
        p.move(to: CGPoint(x: 74.6, y: 50))
        p.addLine(to: CGPoint(x: 62, y: 37.3))
        p.addLine(to: CGPoint(x: 84, y: 34.7))
        p.closeSubpath()
        p.addEllipse(in: CGRect(x: 16, y: 63, width: 20, height: 20))
        p.addRoundedRect(in: CGRect(x: 62, y: 56, width: 23, height: 23), cornerSize: CGSize(width: 5, height: 5))
        return p
    }()

    /// The menu bar's version: one colour, which macOS picks.
    static let menuBar: NSImage = {
        let image = NSImage(size: NSSize(width: 18, height: 18), flipped: true) { _ in
            guard let c = NSGraphicsContext.current?.cgContext else { return false }
            c.scaleBy(x: 18 / 78, y: 18 / 78)
            c.translateBy(x: -12, y: -9)
            c.addPath(arc.cgPath)
            c.setLineWidth(10)
            c.setLineCap(.round)
            c.strokePath()
            c.addPath(solid.cgPath)
            c.fillPath()
            return true
        }
        image.isTemplate = true
        image.accessibilityDescription = "changehop"
        return image
    }()
}

struct LogoMark: View {
    var color = Color.white

    var body: some View {
        Canvas { g, size in
            g.scaleBy(x: size.width / 100, y: size.height / 100)
            g.stroke(Logo.arc, with: .color(color), style: StrokeStyle(lineWidth: 9, lineCap: .round))
            g.fill(Logo.solid, with: .color(color))
        }
        .accessibilityHidden(true)
    }
}

/// White on blue, as the app's icon.
struct LogoTile: View {
    let size: CGFloat

    var body: some View {
        RoundedRectangle(cornerRadius: size * 0.22, style: .continuous)
            .fill(Palette.brandBlue)
            .overlay(LogoMark())
            .frame(width: size, height: size)
    }
}
