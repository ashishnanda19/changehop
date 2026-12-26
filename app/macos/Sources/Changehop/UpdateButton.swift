import AppKit
import ChangehopKit
import SwiftUI

/// Replaces the app, then quits: the new one opens by itself.
@MainActor func replaceApp(_ store: Store) async {
    if await store.installUpdate() { NSApp.terminate(nil) }
}

/// Only there when a newer version is. One press does everything.
struct UpdateButton: View {
    let store: Store
    var wide = false
    var kind = SoftButton.Kind.main

    var body: some View {
        switch store.update {
        case .none: EmptyView()
        case .available(let release):
            Button { Task { await replaceApp(store) } } label: {
                Label("Update to \(release.version)", systemImage: "arrow.down.circle.fill")
            }
            .buttonStyle(SoftButton(kind: kind, wide: wide))
            .help("Downloads \(release.version) and opens it again")
        case .working(_, let step):
            HStack(spacing: 8) {
                ProgressView().controlSize(.small)
                Text(step.words).fontWeight(.medium)
            }
            .frame(maxWidth: wide ? .infinity : nil, minHeight: 32)
            .accessibilityElement(children: .combine)
        }
    }
}

extension UpdateStep {
    var words: String {
        switch self {
        case .downloading: "Downloading\u{2026}"
        case .installing: "Installing\u{2026}"
        case .restarting: "Opening again\u{2026}"
        }
    }
}
