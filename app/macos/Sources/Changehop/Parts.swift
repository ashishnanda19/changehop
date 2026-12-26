import AppKit
import ChangehopKit
import SwiftUI

// MARK: Windows on the sky

/// A white window on the sky: no outline, one close shadow and one far.
private struct Pane: ViewModifier {
    @Environment(\.palette) private var palette

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: 14, style: .continuous)
        content
            .environment(\.onSky, false)
            .foregroundStyle(palette.ink)
            .clipShape(shape)
            .background {
                shape.fill(palette.paper)
                    .shadow(color: Color(hex: 0x0E1120, 0.16), radius: 1.5, y: 1)
                    .shadow(color: Color(hex: 0x0E1120, 0.30), radius: 18, y: 12)
            }
    }
}

/// A quiet field inside a window.
private struct Well: ViewModifier {
    @Environment(\.palette) private var palette
    func body(content: Content) -> some View { content.background(palette.field, in: RoundedRectangle(cornerRadius: 10, style: .continuous)) }
}

extension View {
    func pane() -> some View { modifier(Pane()) }
    func well() -> some View { modifier(Well()) }
}

struct Line: View {
    @Environment(\.palette) private var palette
    var body: some View { Rectangle().fill(palette.line).frame(height: 1) }
}

/// A screen's title on the sky, with at most one sentence, and what belongs to the whole screen on the right.
struct ScreenHead<End: View>: View {
    let title: String
    var more: String?
    @ViewBuilder var end: End

    var body: some View {
        HStack(alignment: .center, spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.system(size: 26, weight: .medium)).tracking(-0.5).foregroundStyle(Sky.ink).accessibilityAddTraits(.isHeader)
                if let more { Text(more).font(.system(size: 14)).foregroundStyle(Sky.ink2).fixedSize(horizontal: false, vertical: true) }
            }
            Spacer(minLength: 0)
            end
        }
        .frame(minHeight: 34)
    }
}

extension ScreenHead where End == EmptyView {
    init(title: String, more: String? = nil) { self.init(title: title, more: more) { EmptyView() } }
}

/// A list on the left and the chosen thing on the right, in one window.
struct SplitPane<List: View, Detail: View>: View {
    @Environment(\.palette) private var palette
    @ViewBuilder let list: List
    @ViewBuilder let detail: Detail

    var body: some View {
        HStack(spacing: 0) {
            list.frame(width: 276).frame(maxHeight: .infinity, alignment: .top).background(palette.field)
            Rectangle().fill(palette.line).frame(width: 1)
            detail.frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .pane()
    }
}

/// A row in a list where one is chosen.
struct ChoiceRow<Label: View>: View {
    @Environment(\.palette) private var palette
    let on: Bool
    let choose: () -> Void
    @ViewBuilder let label: Label

    var body: some View {
        Button(action: choose) { label.multilineTextAlignment(.leading).padding(.horizontal, 12).padding(.vertical, 10) }
            .buttonStyle(RowButton())
            .background { if on { RoundedRectangle(cornerRadius: 9, style: .continuous).fill(palette.paper).shadow(color: Color(hex: 0x0E1120, 0.12), radius: 2, y: 1) } }
            .accessibilityAddTraits(on ? .isSelected : [])
    }
}

/// Nothing to show yet, and what to do about it.
struct Empty<Action: View>: View {
    @Environment(\.palette) private var palette
    let title: String
    let text: String
    @ViewBuilder var action: Action

    var body: some View {
        VStack(spacing: 10) {
            LogoMark().frame(width: 72, height: 72)
            Text(title).font(.system(size: 19, weight: .semibold)).multilineTextAlignment(.center).accessibilityAddTraits(.isHeader)
            Text(said: text).foregroundStyle(palette.ink2).multilineTextAlignment(.center).frame(maxWidth: 380).fixedSize(horizontal: false, vertical: true)
            action.padding(.top, 6)
        }
        .padding(28)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

extension Empty where Action == EmptyView {
    init(title: String, text: String) { self.init(title: title, text: text) { EmptyView() } }
}

/// What most people do not need, one press away.
struct Details<Content: View>: View {
    @Environment(\.palette) private var palette
    @Environment(\.accessibilityReduceMotion) private var still
    var title = "Details"
    /// What is in it, in a few words.
    var more = ""
    @State private var open = false
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Button { open.toggle() } label: {
                HStack(spacing: 6) {
                    Image(systemName: "chevron.right").font(.system(size: 10, weight: .bold)).rotationEffect(.degrees(open ? 90 : 0)).accessibilityHidden(true)
                    Text(title).fontWeight(.medium)
                    if !more.isEmpty { Text(more).foregroundStyle(palette.ink3) }
                }
                .foregroundStyle(palette.ink2)
                .padding(.vertical, 4)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityValue(open ? "Open" : "Closed")
            if open { content }
        }
        .animation(still ? nil : .easeOut(duration: 0.18), value: open)
    }
}

/// A text whose length nobody knows: its beginning, and the rest after a press.
struct LongText: View {
    let text: String
    var size: CGFloat = 18
    var limit = 140
    @Environment(\.palette) private var palette
    @State private var open = false
    private var isLong: Bool { brief(text, atMost: limit) != text }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(said: isLong ? brief(text, atMost: limit) : text).font(.system(size: size, weight: .semibold)).tracking(-0.2).lineSpacing(2).fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
            if open, isLong { Text(said: text).lineSpacing(3).foregroundStyle(palette.ink2).fixedSize(horizontal: false, vertical: true).textSelection(.enabled) }
            if isLong { Button(open ? "Show less" : "Show all") { open.toggle() }.buttonStyle(MoreButton()).font(.system(size: 12)) }
        }
    }
}

// MARK: Small parts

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
        case .gray: (palette.over, palette.ink2)
        }
        Text(text)
            .font(.system(size: 11.5, weight: .medium))
            .lineLimit(1)
            .fixedSize()
            .foregroundStyle(front)
            .padding(.horizontal, 7)
            .frame(height: 20)
            .background(back, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
    }
}

struct SectionLabel: View {
    @Environment(\.palette) private var palette
    @Environment(\.onSky) private var onSky
    let text: String
    init(_ text: String) { self.text = text }

    var body: some View {
        Text(text).font(.system(size: 12.5, weight: .medium)).foregroundStyle(onSky ? Sky.ink2 : palette.ink3).accessibilityAddTraits(.isHeader)
    }
}

/// On the sky the main button is white, as on the website; in a window it is blue.
struct SoftButton: ButtonStyle {
    enum Kind { case plain, main, danger }
    var kind = Kind.plain
    var height: CGFloat = 32
    /// As wide as its place.
    var wide = false

    func makeBody(configuration: Configuration) -> some View { Face(configuration: configuration, kind: kind, height: height, wide: wide) }

    private struct Face: View {
        @Environment(\.palette) private var palette
        @Environment(\.onSky) private var onSky
        @Environment(\.isEnabled) private var enabled
        @Environment(\.accessibilityReduceMotion) private var still
        @State private var over = false
        let configuration: Configuration
        let kind: Kind
        let height: CGFloat
        let wide: Bool

        private var colors: (back: Color, front: Color) {
            switch (kind, onSky) {
            case (.plain, true): (over ? Sky.veilOver : Sky.veil, Sky.ink)
            case (.main, true): (.white, Palette.brandBlue)
            case (.danger, true): (.white, Palette.light.red)
            case (.plain, false): (palette.ink.opacity(over ? 0.12 : 0.07), palette.ink)
            case (.main, false): (palette.brand, .white)
            case (.danger, false): (palette.redTint, palette.red)
            }
        }

        var body: some View {
            let shape = RoundedRectangle(cornerRadius: 8, style: .continuous)
            configuration.label
                .font(.system(size: height < 30 ? 12 : 13, weight: .medium))
                .lineLimit(1)
                .fixedSize(horizontal: !wide, vertical: true)
                .frame(maxWidth: wide ? .infinity : nil)
                .foregroundStyle(colors.front)
                .padding(.horizontal, height < 30 ? 10 : 14)
                .frame(minWidth: height, minHeight: height)
                .background(colors.back, in: shape)
                .brightness(over && enabled && kind != .plain ? -0.03 : 0)
                .opacity(enabled ? 1 : 0.45)
                .scaleEffect(configuration.isPressed && !still ? 0.98 : 1)
                .animation(still ? nil : .easeOut(duration: 0.12), value: configuration.isPressed)
                .contentShape(shape)
                .onHover { over = $0 }
        }
    }
}

/// More of the same text, or of the same list.
struct MoreButton: ButtonStyle {
    @Environment(\.palette) private var palette
    func makeBody(configuration: Configuration) -> some View { configuration.label.fontWeight(.medium).foregroundStyle(palette.brandText).opacity(configuration.isPressed ? 0.6 : 1).contentShape(.rect) }
}

/// A row that opens something.
struct RowButton: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View { Face(configuration: configuration) }

    private struct Face: View {
        @Environment(\.palette) private var palette
        @State private var over = false
        let configuration: Configuration

        var body: some View {
            configuration.label
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(over || configuration.isPressed ? palette.over : .clear, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                .contentShape(.rect)
                .onHover { over = $0 }
        }
    }
}

/// Two or more choices, one of them on.
struct Segments<Choice: Hashable>: View {
    @Environment(\.palette) private var palette
    @Environment(\.onSky) private var onSky
    let selection: Choice
    let options: [(Choice, String)]
    let choose: (Choice) -> Void

    var body: some View {
        HStack(spacing: 2) {
            ForEach(options, id: \.0) { value, name in
                let on = value == selection
                Button { choose(value) } label: {
                    Text(name)
                        .fontWeight(.medium)
                        .lineLimit(1)
                        .fixedSize()
                        .foregroundStyle(onSky ? (on ? Palette.brandBlue : Sky.ink) : on ? palette.ink : palette.ink2)
                        .padding(.horizontal, 13)
                        .frame(minWidth: 62, minHeight: 26)
                        .background { if on { RoundedRectangle(cornerRadius: 7, style: .continuous).fill(onSky ? .white : palette.paper).shadow(color: Color(hex: 0x0E1120, 0.14), radius: 1.5, y: 1) } }
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(on ? .isSelected : [])
            }
        }
        .padding(2)
        .background(onSky ? Sky.veil : palette.over, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
    }
}

struct CopyButton: View {
    let text: String
    @State private var copied = false

    var body: some View {
        Button {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(text, forType: .string)
            copied = true
        } label: { Image(systemName: copied ? "checkmark" : "square.on.square").font(.system(size: 12, weight: .medium)).frame(width: 26, height: 26).contentShape(.rect) }
            .buttonStyle(.plain)
            .help("Copy")
            .accessibilityLabel(copied ? "Copied" : "Copy \(text)")
            .task(id: copied) {
                guard copied else { return }
                try? await Task.sleep(for: .seconds(2))
                if !Task.isCancelled { copied = false }
            }
    }
}

/// A command for the terminal, as on the website: dark, with a Copy button.
struct CommandLine: View {
    let command: String

    var body: some View {
        HStack(spacing: 9) {
            Text(verbatim: "$").foregroundStyle(Color(hex: 0xFFCF4D)).accessibilityHidden(true)
            Text(verbatim: command).foregroundStyle(.white).lineLimit(1).truncationMode(.middle).textSelection(.enabled).help(command)
            Spacer(minLength: 0)
            CopyButton(text: command).foregroundStyle(.white.opacity(0.8))
        }
        .font(.system(size: 12.5, design: .monospaced))
        .padding(EdgeInsets(top: 6, leading: 14, bottom: 6, trailing: 8))
        .background(Color(hex: 0x0E1120), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
    }
}

struct TroubleNote: View {
    @Environment(\.palette) private var palette
    @Environment(\.onSky) private var onSky
    let trouble: Trouble
    var close: (() -> Void)?

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(palette.amber).padding(.top, 1).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                // A long refusal lists its reasons on lines of their own: only the first line is the headline.
                let lines = trouble.problem.split(separator: "\n", maxSplits: 1)
                Text(said: String(lines.first ?? "")).fontWeight(.medium)
                if lines.count > 1 { Text(said: String(lines[1])) }
                Text(said: trouble.next).foregroundStyle(palette.ink2)
            }
            .textSelection(.enabled)
            .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            if let close { CloseButton(action: close) }
        }
        .foregroundStyle(palette.ink)
        .padding(14)
        .background(palette.amberTint, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .background { if onSky { RoundedRectangle(cornerRadius: 10, style: .continuous).fill(palette.paper) } }
        .accessibilityElement(children: .contain)
    }
}

struct CloseButton: View {
    @Environment(\.palette) private var palette
    let action: () -> Void
    var body: some View {
        Button(action: action) { Image(systemName: "xmark").font(.system(size: 11, weight: .bold)).frame(width: 22, height: 22).contentShape(.rect) }
            .buttonStyle(.plain).foregroundStyle(palette.ink2).accessibilityLabel("Close this message")
    }
}

/// A place to type several lines.
struct Field: View {
    @Environment(\.palette) private var palette
    let hint: String
    @Binding var text: String
    let lines: ClosedRange<Int>

    init(_ hint: String, text: Binding<String>, lines: ClosedRange<Int>) {
        (self.hint, self.lines) = (hint, lines)
        _text = text
    }

    var body: some View {
        TextField(hint, text: $text, axis: .vertical).lineLimit(lines).padding(.vertical, 9).modifier(Box()).accessibilityLabel(hint)
    }

    /// The box around anything that is typed in.
    struct Box: ViewModifier {
        @Environment(\.palette) private var palette
        func body(content: Content) -> some View {
            content
                .textFieldStyle(.plain)
                .padding(.horizontal, 12)
                .frame(minHeight: 34)
                .background(palette.paper, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(palette.ink3.opacity(0.35)))
        }
    }
}

// MARK: Words

func things(_ n: Int, _ one: String, _ many: String) -> String { n == 1 ? "1 \(one)" : "\(n) \(many)" }

/// Starts with a capital, except changehop's own name.
func sentence(_ text: String) -> String { text.hasPrefix("changehop") ? text : text.prefix(1).uppercased() + text.dropFirst() }

func short(path: String) -> String { (path as NSString).abbreviatingWithTildeInPath }

extension Text {
    /// The core marks commands with backticks: show those as code instead.
    init(said: String) {
        self = said.split(separator: "`", omittingEmptySubsequences: false).enumerated().reduce(Text(verbatim: "")) { all, part in
            let piece = Text(verbatim: String(part.element))
            return Text("\(all)\(part.offset % 2 == 1 ? piece.monospaced() : piece)")
        }
    }
}
