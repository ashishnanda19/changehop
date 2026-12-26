import ChangehopKit
import SwiftUI

/// What the person is about to confirm. macOS's own prompt comes over it.
struct AskSheet: View {
    @Environment(\.palette) private var palette
    let store: Store
    @State private var passphrase = ""
    @State private var new = ""
    @State private var again = ""
    /// As the core asks for.
    private static let shortest = 12

    private var canConfirm: Bool {
        guard let ask = store.ask, !store.isProving else { return false }
        return !(ask.needsPassphrase && passphrase.isEmpty) && !(ask.wantsNew && (new.count < Self.shortest || new != again))
    }

    private func secret(_ name: String, _ text: Binding<String>) -> some View {
        SecureField(name, text: text)
            .modifier(Field.Box())
    }

    var body: some View {
        if let ask = store.ask {
            VStack(spacing: 14) {
                let color = ask.isHard ? palette.red : palette.brandText
                Image(systemName: "touchid")
                    .font(.system(size: 40, weight: .light))
                    .foregroundStyle(color)
                    .symbolEffect(.pulse, isActive: store.isProving)
                    .accessibilityHidden(true)
                Text(ask.title).font(.system(size: 18, weight: .semibold)).accessibilityAddTraits(.isHeader)
                Text(said: ask.say).foregroundStyle(palette.ink2).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                if ask.kind == .approve, let n = store.change?.breaks?.count, n > 0 {
                    note("changehop found \(things(n, "line of code", "lines of code")) that would break.", palette.red, palette.redTint)
                }
                if !ask.reveals.isEmpty {
                    note("It also names \(ask.reveals.map(\.id).joined(separator: ", ")), which you have not approved.", palette.amber, palette.amberTint)
                }
                if let plan = ask.plan { PlanDetails(plan: plan) }
                if let job = ask.job { JobPlanDetails(plan: job) }
                if ask.needsPassphrase {
                    secret(ask.wantsNew ? "The passphrase you have now" : "Approval passphrase", $passphrase)
                }
                if ask.wantsNew {
                    secret("New passphrase", $new)
                    secret("New passphrase again", $again)
                    Text(!again.isEmpty && new != again ? "The two are not the same yet." : "At least \(Self.shortest) characters. changehop cannot recover it, so keep it somewhere safe.").font(.system(size: 12)).foregroundStyle(palette.ink2).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                }
                if let trouble = ask.trouble { TroubleNote(trouble: trouble) }
                HStack(spacing: 10) {
                    Button { store.cancelAsk() } label: { Text(ask.kind == .job ? "Back" : "Cancel").frame(maxWidth: .infinity) }
                        .buttonStyle(SoftButton(height: 34))
                        .keyboardShortcut(.cancelAction)
                        .disabled(store.isProving)
                    Button(action: go) { Text(store.isProving ? "Waiting for you\u{2026}" : ask.kind == .job ? "Start" : "Confirm").frame(maxWidth: .infinity) }
                        .buttonStyle(SoftButton(kind: ask.isHard ? .danger : .main, height: 34))
                        .keyboardShortcut(.defaultAction)
                        .disabled(!canConfirm)
                }
                .padding(.top, 4)
                Text("Touch ID or your Mac password comes next.").font(.system(size: 12)).foregroundStyle(palette.ink3)
            }
            .padding(24)
            .frame(width: ask.job != nil ? 600 : ask.plan == nil ? 400 : 520)
            .background(palette.paper)
        }
    }

    private func note(_ text: String, _ color: Color, _ back: Color) -> some View {
        Text(text).fontWeight(.medium).foregroundStyle(color).frame(maxWidth: .infinity, alignment: .leading).fixedSize(horizontal: false, vertical: true).padding(12).background(back, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
    }

    private func go() {
        let given = passphrase, chosen = new
        (passphrase, new, again) = ("", "", "")
        Task { await store.confirm(passphrase: given, new: chosen) }
    }
}

/// What automatic mode costs and does, before it is turned on.
private struct PlanDetails: View {
    @Environment(\.palette) private var palette
    let plan: Wire.ModePlan

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 13) {
                ForEach(plan.agents) { a in
                    HStack(alignment: .top, spacing: 11) {
                        AgentMark(id: a.id, name: a.name, size: 30)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(a.canStart ? a.name : "\(a.name): changehop cannot start it").fontWeight(.medium)
                            Text(said: a.note ?? a.why ?? "").font(.system(size: 12)).foregroundStyle(palette.ink2)
                        }
                    }
                }
                Line()
                VStack(alignment: .leading, spacing: 5) {
                    SectionLabel("Checks each agent's work")
                    ForEach(plan.tests, id: \.self) { Text($0.command).font(.system(size: 12.5, design: .monospaced)) }
                }
                VStack(alignment: .leading, spacing: 5) {
                    SectionLabel("Limits")
                    ForEach(plan.limits, id: \.self) { Text($0).font(.system(size: 12)).foregroundStyle(palette.ink2) }
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .textSelection(.enabled)
            .padding(15)
        }
        .scrollBounceBehavior(.basedOnSize)
        .frame(maxHeight: 330)
        .well()
    }
}
