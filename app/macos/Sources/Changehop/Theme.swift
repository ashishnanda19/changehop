import SwiftUI

/// The colours of the white windows, one set for light and one for dark. The sky behind them is `Sky`.
struct Palette: Equatable {
    let ink, ink2, ink3: Color
    /// The window itself, a quiet field on it, a row under the pointer, and a thin line.
    let paper, field, over, line: Color
    let brand, brandText, brandTint: Color
    let red, redTint: Color
    let green, greenTint: Color
    let amber, amberTint: Color

    static let brandBlue = Color(hex: 0x2F46D8)

    static let light = Palette(
        ink: Color(hex: 0x0E1120), ink2: Color(hex: 0x474C61), ink3: Color(hex: 0x62677F),
        paper: .white, field: Color(hex: 0xF4F6FC), over: Color(hex: 0xEEF1FB), line: Color(hex: 0x0E1120, 0.09),
        brand: brandBlue, brandText: Color(hex: 0x2A3EC2), brandTint: Color(hex: 0x2F46D8, 0.09),
        red: Color(hex: 0xA3211A), redTint: Color(hex: 0xFDEFEE),
        green: Color(hex: 0x12693F), greenTint: Color(hex: 0xE9F7F0),
        amber: Color(hex: 0x7A4A00), amberTint: Color(hex: 0xFFF4DF)
    )

    static let dark = Palette(
        ink: Color(hex: 0xF5F6FC), ink2: Color(hex: 0xBCC1D6), ink3: Color(hex: 0x9CA2BB),
        paper: Color(hex: 0x15182A), field: Color(hex: 0x1D2136), over: Color(hex: 0x262B45), line: Color(hex: 0xFFFFFF, 0.10),
        brand: Color(hex: 0x4960F2), brandText: Color(hex: 0xA9B4FF), brandTint: Color(hex: 0x6278FF, 0.20),
        red: Color(hex: 0xFF9387), redTint: Color(hex: 0xFF6B5E, 0.14),
        green: Color(hex: 0x62E6AD), greenTint: Color(hex: 0x3DDC97, 0.13),
        amber: Color(hex: 0xFFC56E), amberTint: Color(hex: 0xFFB547, 0.13)
    )
}

extension Color {
    init(hex: UInt32, _ opacity: Double = 1) {
        self.init(.sRGB, red: Double(hex >> 16 & 0xFF) / 255, green: Double(hex >> 8 & 0xFF) / 255, blue: Double(hex & 0xFF) / 255, opacity: opacity)
    }
}

private struct PaletteKey: EnvironmentKey { static let defaultValue = Palette.light }
private struct OnSkyKey: EnvironmentKey { static let defaultValue = false }

extension EnvironmentValues {
    var palette: Palette {
        get { self[PaletteKey.self] }
        set { self[PaletteKey.self] = newValue }
    }
    /// Whether a view stands on the sky, where everything is white, or in a window.
    var onSky: Bool {
        get { self[OnSkyKey.self] }
        set { self[OnSkyKey.self] = newValue }
    }
}

/// Dark on first launch, whatever the Mac is set to; the person's choice is remembered.
enum Appearance {
    static let key = "dark"
    static let first = true
}

struct Themed: ViewModifier {
    @AppStorage(Appearance.key) private var dark = Appearance.first

    func body(content: Content) -> some View {
        let palette = dark ? Palette.dark : .light
        content
            .environment(\.palette, palette)
            .foregroundStyle(palette.ink)
            .tint(palette.brand)
            .font(.system(size: 13))
            .preferredColorScheme(dark ? .dark : .light)
    }
}

extension View {
    func themed() -> some View { modifier(Themed()) }
}

/// The website's sky, standing still: night above, blue light, a few stars and two hills.
struct Sky: View {
    /// Text on it.
    static let ink = Color.white, ink2 = Color.white.opacity(0.80), veil = Color.white.opacity(0.13), veilOver = Color.white.opacity(0.20)

    @AppStorage(Appearance.key) private var dark = Appearance.first

    /// Always the same places: across, down, size, light.
    private static let stars: [(Double, Double, Double, Double)] = (0..<46).map { i in
        func dice(_ salt: Double) -> Double { let x = sin(Double(i + 1) * 12.9898 + salt * 78.233) * 43758.5453; return x - x.rounded(.down) }
        return (0.2 + dice(1) * 0.8, dice(2) * 0.72, 0.8 + dice(3) * 1.3, 0.14 + dice(4) * 0.4)
    }

    var body: some View {
        let night = Color(hex: dark ? 0x0B0E22 : 0x182577), blue = Color(hex: dark ? 0x16205E : 0x2F46D8), deep = Color(hex: dark ? 0x10163F : 0x1F30B2)
        Canvas { g, size in
            let all = CGRect(origin: .zero, size: size)
            g.fill(Path(all), with: .linearGradient(Gradient(stops: [.init(color: night, location: 0), .init(color: blue, location: 0.42), .init(color: deep, location: 1)]), startPoint: .zero, endPoint: CGPoint(x: size.width * 0.18, y: size.height)))
            g.fill(Path(all), with: .radialGradient(Gradient(colors: [Color(hex: 0x3E6BFF, dark ? 0.22 : 0.55), .clear]), center: CGPoint(x: size.width * 0.72, y: size.height * 0.12), startRadius: 0, endRadius: size.width * 0.5))
            // None behind the sidebar's or a title's words.
            for (x, y, r, light) in Self.stars where x * size.width > (y * size.height < 100 ? 640 : 212) {
                g.fill(Path(ellipseIn: CGRect(x: x * size.width, y: y * size.height, width: r * 1.6, height: r * 1.6)), with: .color(.white.opacity(light)))
            }
            for (from, to, color) in [(0.80, 0.70, deep.opacity(0.55)), (0.88, 0.93, night.opacity(0.45))] {
                g.fill(Path { p in
                    p.move(to: CGPoint(x: 0, y: size.height * from))
                    p.addCurve(to: CGPoint(x: size.width, y: size.height * to), control1: CGPoint(x: size.width * 0.3, y: size.height * (from - 0.12)), control2: CGPoint(x: size.width * 0.62, y: size.height * (to + 0.13)))
                    p.addLine(to: CGPoint(x: size.width, y: size.height)); p.addLine(to: CGPoint(x: 0, y: size.height)); p.closeSubpath()
                }, with: .color(color))
            }
        }
        .accessibilityHidden(true)
    }
}
