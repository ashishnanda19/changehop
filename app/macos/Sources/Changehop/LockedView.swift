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
            TroubleNote(trouble: Trouble(problem: "The app key stored in this project is not the one paired on this Mac.", next: "If you did not expect this, something wrote to changehop's files. Run `changehop app unpair` in this project in your terminal, then pair the app again.")).frame(maxWidth: 560)
        } else {
            VStack(alignment: large ? .center : .leading, spacing: 10) {
                if wantsPassphrase {
                    SecureField("Approval passphrase", text: $passphrase)
                        .textFieldStyle(.plain)
                        .padding(.horizontal, 14)
                        .frame(width: 280, height: 38)
                        .background(palette.field, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(palette.line))
                        .onSubmit(go)
                }
                Button(action: go) {
                    Label(store.isProving ? "Waiting for you\u{2026}" : store.needsPairing ? "Turn on Touch ID here" : "Unlock with Touch ID", systemImage: "touchid")
                }
                .buttonStyle(SoftButton(kind: .main, height: large ? 44 : 36))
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
    @MainActor static func title(_ store: Store) -> String {
        let n = store.summary?.waiting ?? 0
        return n == 0 ? "Nothing is waiting" : things(n, "change is waiting", "changes are waiting")
    }

    @MainActor static func why(_ store: Store) -> String {
        if store.project?.pairing == .mismatch { return "The app cannot show or approve anything in this project now." }
        return store.needsPairing
            ? "The first time in a project, the app needs your fingerprint or Mac password. It then keeps a key in this Mac's Secure Enclave, and only you can use it."
            : "Unlock once to read them. This keeps agents from reading changes through the app."
    }
}

struct UnlockCard: View {
    @Environment(\.palette) private var palette
    let store: Store

    var body: some View {
        HStack(spacing: 18) {
            Image(systemName: "lock.fill").font(.system(size: 20)).foregroundStyle(palette.brandText).frame(width: 46, height: 46).background(palette.brandTint, in: .circle).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                Text("Contents are hidden").font(.system(size: 14.5, weight: .semibold))
                Text(LockText.why(store)).foregroundStyle(palette.ink2).fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
            Unlocker(store: store)
        }
        .padding(18)
        .card()
    }
}

struct LockedView: View {
    @Environment(\.palette) private var palette
    let store: Store

    var body: some View {
        VStack(spacing: 14) {
            Image(systemName: "touchid").font(.system(size: 54, weight: .light)).foregroundStyle(palette.red).frame(width: 112, height: 112).background(palette.redTint, in: .circle).accessibilityHidden(true)
            Text(LockText.title(store)).font(.system(size: 28, weight: .bold)).tracking(-0.5)
            Text(LockText.why(store)).foregroundStyle(palette.ink2).multilineTextAlignment(.center).frame(width: 380)
            Unlocker(store: store, large: true).padding(.top, 4)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .padding(28)
    }
}
