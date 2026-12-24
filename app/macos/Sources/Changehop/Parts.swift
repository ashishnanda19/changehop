import ChangehopKit
import SwiftUI

struct Card: ViewModifier {
    @Environment(\.palette) private var palette
    var radius: CGFloat = 18
    var over = false

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        content
            .background(over ? palette.cardOver : palette.card, in: shape)
            .overlay(shape.strokeBorder(palette.line))
    }
}

extension View {
    func card(radius: CGFloat = 18, over: Bool = false) -> some View { modifier(Card(radius: radius, over: over)) }
}

struct Tag: View {
    enum Kind { case red, blue, green, amber, gray }
    @Environment(\.palette) private var palette
    let text: String
    let kind: Kind

    init(_ text: String, _ kind: Kind) {
        self.text = text
        self.kind = kind
    }

    var body: some View {
        let (back, front) = switch kind {
        case .red: (palette.redTint, palette.red)
        case .blue: (palette.brandTint, palette.brandText)
        case .green: (palette.greenTint, palette.green)
        case .amber: (palette.amberTint, palette.amber)
        case .gray: (palette.track, palette.ink2)
        }
        Text(text)
            .font(.system(size: 11.5, weight: .semibold))
            .lineLimit(1)
            .fixedSize()
            .foregroundStyle(front)
            .padding(.horizontal, 9)
            .frame(height: 22)
            .background(back, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
    }
}

struct SectionLabel: View {
    @Environment(\.palette) private var palette
    let text: String
    init(_ text: String) { self.text = text }

    var body: some View {
        Text(text).font(.system(size: 12, weight: .semibold)).foregroundStyle(palette.ink3).accessibilityAddTraits(.isHeader)
    }
}

struct SoftButton: ButtonStyle {
    enum Kind { case plain, main, danger }
    var kind = Kind.plain
    var height: CGFloat = 34

    func makeBody(configuration: Configuration) -> some View { Face(configuration: configuration, kind: kind, height: height) }

    private struct Face: View {
        @Environment(\.palette) private var palette
        @Environment(\.isEnabled) private var enabled
        @Environment(\.accessibilityReduceMotion) private var still
        @State private var over = false
        let configuration: Configuration
        let kind: Kind
        let height: CGFloat

        var body: some View {
            let shape = RoundedRectangle(cornerRadius: height * 0.32, style: .continuous)
            configuration.label
                .font(.system(size: height < 32 ? 12 : height > 40 ? 14 : 13, weight: .semibold))
                .lineLimit(1)
                .fixedSize()
                .foregroundStyle(kind == .main ? .white : kind == .danger ? palette.red : palette.ink)
                .padding(.horizontal, height * 0.42)
                .frame(minWidth: height, minHeight: height)
                .background(kind == .main ? palette.brand : palette.cardOver, in: shape)
                .background(kind == .danger ? palette.redTint : .clear, in: shape)
                .overlay(shape.strokeBorder(kind == .main ? .white.opacity(0.18) : kind == .danger ? palette.redLine : palette.line))
                .brightness(over && enabled ? (kind == .main ? 0.05 : -0.02) : 0)
                .opacity(enabled ? 1 : 0.45)
                .scaleEffect(configuration.isPressed && !still ? 0.96 : 1)
                .animation(still ? nil : .spring(duration: 0.25, bounce: 0.3), value: configuration.isPressed)
                .contentShape(shape)
                .onHover { over = $0 }
        }
    }
}

/// A row that opens something: it gives a little under the pointer.
struct RowButton: ButtonStyle {
    var radius: CGFloat = 18

    func makeBody(configuration: Configuration) -> some View { Face(configuration: configuration, radius: radius) }

    private struct Face: View {
        @Environment(\.accessibilityReduceMotion) private var still
        @State private var over = false
        let configuration: Configuration
        let radius: CGFloat

        var body: some View {
            configuration.label
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(RoundedRectangle(cornerRadius: radius, style: .continuous))
                .card(radius: radius, over: over || configuration.isPressed)
                .offset(x: over && !still ? 3 : 0)
                .animation(still ? nil : .spring(duration: 0.3, bounce: 0.3), value: over)
                .onHover { over = $0 }
        }
    }
}

struct TroubleNote: View {
    @Environment(\.palette) private var palette
    let trouble: Trouble
    var close: (() -> Void)?

    var body: some View {
        HStack(alignment: .top, spacing: 11) {
            Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(palette.amber).padding(.top, 1).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                // A long refusal lists its reasons on lines of their own: only the first line is the headline.
                let lines = trouble.problem.split(separator: "\n", maxSplits: 1)
                Text(said: String(lines.first ?? "")).fontWeight(.semibold)
                if lines.count > 1 { Text(said: String(lines[1])) }
                Text(said: trouble.next).foregroundStyle(palette.ink2)
            }
            .textSelection(.enabled)
            .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            if let close {
                Button(action: close) { Image(systemName: "xmark").font(.system(size: 11, weight: .bold)).frame(width: 22, height: 22).contentShape(.rect) }
                    .buttonStyle(.plain).foregroundStyle(palette.ink2).accessibilityLabel("Close this message")
            }
        }
        .padding(14)
        .background(palette.amberTint, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .accessibilityElement(children: .contain)
    }
}

func things(_ n: Int, _ one: String, _ many: String) -> String { n == 1 ? "1 \(one)" : "\(n) \(many)" }

/// Starts with a capital, except changehop's own name.
func sentence(_ text: String) -> String { text.hasPrefix("changehop") ? text : text.prefix(1).uppercased() + text.dropFirst() }

extension Text {
    /// The core marks commands with backticks: show those as code instead.
    init(said: String) {
        self = said.split(separator: "`", omittingEmptySubsequences: false).enumerated().reduce(Text(verbatim: "")) { all, part in
            let piece = Text(verbatim: String(part.element))
            return Text("\(all)\(part.offset % 2 == 1 ? piece.monospaced() : piece)")
        }
    }
}
