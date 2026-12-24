import SwiftUI

/// The prototype's colours, one set for light and one for dark. Every colour in the app comes from here.
struct Palette: Equatable {
    let ink, ink2, ink3: Color
    let window, side, card, cardOver, line, sheet, solid, field: Color
    let brand, brandText, brandTint: Color
    let red, redTint, redLine: Color
    let green, greenTint: Color
    let amber, amberTint: Color
    let track, arc, dots, shadow: Color

    static let brandBlue = Color(hex: 0x2F46D8)
    /// The light that travels to an agent.
    static let mint = Color(hex: 0x3DDC97)

    static let light = Palette(
        ink: Color(hex: 0x11131E), ink2: Color(hex: 0x474C61), ink3: Color(hex: 0x62677F),
        window: Color(hex: 0xF8F9FE, 0.86), side: Color(hex: 0xFFFFFF, 0.62), card: Color(hex: 0xFFFFFF, 0.82), cardOver: .white, line: Color(hex: 0x181E5A, 0.13), sheet: Color(hex: 0xFFFFFF, 0.97), solid: .white, field: Color(hex: 0x141A46, 0.05),
        brand: brandBlue, brandText: Color(hex: 0x2A3EC2), brandTint: Color(hex: 0x2F46D8, 0.10),
        red: Color(hex: 0xB3261E), redTint: Color(hex: 0xD63026, 0.08), redLine: Color(hex: 0xC83228, 0.30),
        green: Color(hex: 0x12693F), greenTint: Color(hex: 0x14965A, 0.12),
        amber: Color(hex: 0x835000), amberTint: Color(hex: 0xEBA01E, 0.14),
        track: Color(hex: 0x1C2878, 0.13), arc: brandBlue, dots: Color(hex: 0x2F46D8, 0.20), shadow: Color(hex: 0x283896, 0.20)
    )

    static let dark = Palette(
        ink: Color(hex: 0xF5F6FC), ink2: Color(hex: 0xBCC1D6), ink3: Color(hex: 0x9CA2BB),
        window: Color(hex: 0x0C0E1C, 0.80), side: Color(hex: 0xFFFFFF, 0.06), card: Color(hex: 0xFFFFFF, 0.055), cardOver: Color(hex: 0xFFFFFF, 0.10), line: Color(hex: 0xFFFFFF, 0.10), sheet: Color(hex: 0x1B1E2E, 0.96), solid: Color(hex: 0x1F2233), field: Color(hex: 0x000000, 0.30),
        brand: Color(hex: 0x4960F2), brandText: Color(hex: 0xA9B4FF), brandTint: Color(hex: 0x6278FF, 0.18),
        red: Color(hex: 0xFF9387), redTint: Color(hex: 0xFF6B5E, 0.15), redLine: Color(hex: 0xFF786B, 0.38),
        green: Color(hex: 0x62E6AD), greenTint: Color(hex: 0x3DDC97, 0.14),
        amber: Color(hex: 0xFFC56E), amberTint: Color(hex: 0xFFB547, 0.13),
        track: Color(hex: 0xFFFFFF, 0.12), arc: Color(hex: 0x7487FF), dots: Color(hex: 0xA0AEFF, 0.20), shadow: Color(hex: 0x000000, 0.30)
    )
}

extension Color {
    init(hex: UInt32, _ opacity: Double = 1) {
        self.init(.sRGB, red: Double(hex >> 16 & 0xFF) / 255, green: Double(hex >> 8 & 0xFF) / 255, blue: Double(hex & 0xFF) / 255, opacity: opacity)
    }
}

private struct PaletteKey: EnvironmentKey {
    static let defaultValue = Palette.light
}

extension EnvironmentValues {
    var palette: Palette {
        get { self[PaletteKey.self] }
        set { self[PaletteKey.self] = newValue }
    }
}

/// Light on first launch, whatever the Mac is set to; the person's choice is remembered.
enum Appearance {
    static let key = "dark"
}

struct Themed: ViewModifier {
    @AppStorage(Appearance.key) private var dark = false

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

/// Behind a window: the desktop, blurred; plain when the person asked for less transparency.
struct Glass: View {
    @Environment(\.palette) private var palette
    @Environment(\.accessibilityReduceTransparency) private var solid
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        if solid {
            scheme == .dark ? Color(hex: 0x12141F) : Color(hex: 0xF4F5FB)
        } else {
            Blur().overlay(palette.window)
        }
    }

    private struct Blur: NSViewRepresentable {
        func makeNSView(context: Context) -> NSVisualEffectView {
            let view = NSVisualEffectView()
            view.material = .underWindowBackground
            view.blendingMode = .behindWindow
            view.state = .active
            return view
        }
        func updateNSView(_ view: NSVisualEffectView, context: Context) {}
    }
}
