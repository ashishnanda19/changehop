import ChangehopKit
import SwiftUI

/// Shown only after the core has done it: what happened, and how each agent gets it.
struct OutcomeView: View {
    @Environment(\.palette) private var palette
    let store: Store
    let outcome: Outcome

    /// When it gets the change; how else it could be started is in the tooltip.
    private func plain(_ line: String) -> String { line.hasPrefix("changehop cannot start it") || line.contains("; otherwise ") ? (line.components(separatedBy: "; ").last ?? line).replacing("otherwise ", with: "") : line }

    var body: some View {
        VStack(spacing: 18) {
            VStack(alignment: .leading, spacing: 16) {
                HStack(spacing: 11) {
                    Image(systemName: outcome.kind == .reject || outcome.kind == .undo ? "arrow.uturn.backward.circle.fill" : "checkmark.circle.fill").font(.system(size: 22)).foregroundStyle(outcome.kind == .reject || outcome.kind == .undo ? palette.ink3 : palette.green).accessibilityHidden(true)
                    Text(outcome.title).font(.system(size: 20, weight: .semibold)).accessibilityAddTraits(.isHeader)
                }
                if !outcome.text.isEmpty { Text(said: outcome.text).foregroundStyle(palette.ink2).fixedSize(horizontal: false, vertical: true) }
                ForEach(outcome.landings) { l in
                    HStack(spacing: 11) {
                        AgentMark(id: l.id, name: l.name, size: 32)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(l.name).fontWeight(.medium)
                            Text(said: sentence(plain(l.line))).help(l.line).font(.system(size: 12)).foregroundStyle(palette.ink2).fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    .accessibilityElement(children: .combine)
                }
                if let line = outcome.copy {
                    VStack(alignment: .leading, spacing: 7) {
                        Text("Start a new session with it and say:").foregroundStyle(palette.ink2)
                        HStack(spacing: 10) {
                            Text(line).fontWeight(.medium).textSelection(.enabled)
                            Spacer(minLength: 0)
                            CopyButton(text: line)
                        }
                        .padding(EdgeInsets(top: 6, leading: 14, bottom: 6, trailing: 8))
                        .well()
                    }
                }
                HStack(spacing: 9) {
                    Spacer(minLength: 0)
                    Button("Home") { Task { await store.show(.home) } }.buttonStyle(SoftButton(height: 34))
                    if let next = store.summary?.changes?.first, outcome.kind != .handoff {
                        Button("Next: \(next.id)") { Task { await store.show(change: next.id) } }.buttonStyle(SoftButton(kind: .main, height: 34)).keyboardShortcut(.defaultAction)
                    }
                }
            }
            .padding(24)
            .frame(width: 480, alignment: .leading)
            .pane()
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}
