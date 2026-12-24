import SwiftUI

/// changehop's logo: Hop's face, one ear already on its way. The shapes are in LogoShapes.swift, written by brand/make.mjs.
enum Logo {
    static func cgColor(_ ink: Ink) -> CGColor {
        switch ink {
        case .skin: CGColor(srgbRed: 0xFF / 255, green: 0xCF / 255, blue: 0x4D / 255, alpha: 1)
        case .pink: CGColor(srgbRed: 0xFF / 255, green: 0x9E / 255, blue: 0x8A / 255, alpha: 1)
        case .ink: CGColor(srgbRed: 0x11 / 255, green: 0x13 / 255, blue: 0x1E / 255, alpha: 1)
        case .white: CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 1)
        }
    }

    /// Draws on a field of 100 by 100, with y going down.
    static func draw(_ pieces: [Piece], in c: CGContext) {
        c.setLineCap(.round)
        c.setLineJoin(.round)
        for piece in pieces {
            c.addPath(piece.path.cgPath)
            if piece.line > 0 {
                c.setStrokeColor(cgColor(piece.ink))
                c.setLineWidth(piece.line)
                c.strokePath()
            } else {
                c.setFillColor(cgColor(piece.ink))
                c.fillPath()
            }
        }
    }

    /// The menu bar's version: one colour, which macOS picks, with holes for the eyes.
    static let menuBar: NSImage = {
        let image = NSImage(size: NSSize(width: 18, height: 18), flipped: true) { _ in
            guard let c = NSGraphicsContext.current?.cgContext else { return false }
            c.scaleBy(x: 18 / 88, y: 18 / 88)
            c.translateBy(x: -6, y: -5)
            for ear in ears {
                c.addPath(ear.cgPath)
                c.fillPath()
            }
            c.addPath(head.cgPath)
            c.fillPath(using: .evenOdd)
            return true
        }
        image.isTemplate = true
        image.accessibilityDescription = "changehop"
        return image
    }()
}

/// Hop's face by itself.
struct LogoMark: View {
    var body: some View {
        Canvas { g, size in
            g.withCGContext { c in
                c.scaleBy(x: size.width / 100, y: size.height / 100)
                Logo.draw(Logo.face, in: c)
            }
        }
        .accessibilityHidden(true)
    }
}

/// The face on blue, as the app's icon.
struct LogoTile: View {
    let size: CGFloat

    var body: some View {
        RoundedRectangle(cornerRadius: size * 0.22, style: .continuous)
            .fill(Palette.brandBlue)
            .overlay(LogoMark().scaleEffect(Logo.onTile.scale, anchor: .topLeading).offset(x: size * Logo.onTile.x / 100, y: size * Logo.onTile.y / 100))
            .frame(width: size, height: size)
    }
}
