import ChangehopKit
import SwiftUI

/// Proving that a person is there: pairing the first time in a project, unlocking once per launch after that.
struct Unlocker: View {
    @Environment(\.palette) private var palette
    let store: Store
    var large = false
    @State private var passphrase = ""

    private var wantsPassphrase: Bool { store.needsPairing && store.project?.passphrase == true }

    var body: some View {
        if store.project?.pairing == .mismatch {
            TroubleNote(trouble: Trouble(problem: "This project knows another app key than this Mac's.", next: "If you did not expect that, something wrote to changehop's files. Run `\(store.command("app unpair"))` in the project, then turn on Touch ID again.")).frame(maxWidth: 560)
        } else {
            VStack(alignment: large ? .center : .leading, spacing: 10) {
                if wantsPassphrase {
                    SecureField("Approval passphrase", text: $passphrase)
                        .modifier(Field.Box())
                        .frame(width: 260)
                        .onSubmit(go)
                }
                Button(action: go) {
                    Label(store.isProving ? "Waiting for you\u{2026}" : store.needsPairing ? "Turn on" : "Unlock", systemImage: "touchid")
                }
                .buttonStyle(SoftButton(kind: .main, height: large ? 36 : 32))
                .fixedSize()
                .keyboardShortcut(.defaultAction)
                .disabled(store.isProving || (wantsPassphrase && passphrase.isEmpty))
            }
        }
    }

    private func go() {
        let given = passphrase
        passphrase = ""
        Task { await store.unlock(passphrase: given) }
    }
}

enum LockText {
    @MainActor static func why(_ store: Store) -> String {
        if store.project?.pairing == .mismatch { return "The app cannot show or approve anything in this project now." }
        return store.needsPairing
            ? "Needed once in each project, so that only you can approve."
            : "Unlock once, so that no agent reads along through the app."
    }
}

struct UnlockCard: View {
    @Environment(\.palette) private var palette
    let store: Store

    var body: some View {
        HStack(spacing: 14) {
            Image(systemName: "touchid").font(.system(size: 26, weight: .light)).foregroundStyle(palette.brandText).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(store.needsPairing ? "Turn on Touch ID" : "Locked").font(.system(size: 15, weight: .semibold))
                Text(LockText.why(store)).foregroundStyle(palette.ink2).fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
            Unlocker(store: store)
        }
        .padding(18)
        .pane()
    }
}

/// In place of a screen's window until the person has shown that they are there.
struct LockedView: View {
    @Environment(\.palette) private var palette
    let store: Store

    var body: some View {
        VStack(spacing: 12) {
            Image(systemName: "touchid").font(.system(size: 46, weight: .light)).foregroundStyle(palette.brandText).accessibilityHidden(true)
            Text(store.needsPairing ? "Turn on Touch ID" : "Locked").font(.system(size: 19, weight: .semibold))
            Text(LockText.why(store)).foregroundStyle(palette.ink2).multilineTextAlignment(.center).frame(width: 360)
            Unlocker(store: store, large: true).padding(.top, 4)
        }
        .padding(28)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .pane()
    }
}
