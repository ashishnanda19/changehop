import ChangehopKit
import SwiftUI

/// What `changehop doctor` says, and the commands changehop may run.
struct SetupScreen: View {
    @Environment(\.palette) private var palette
    @Environment(\.accessibilityReduceMotion) private var still
    let store: Store
    @State private var open: Set<String> = []
    @State private var command = ""

    private var sections: [Wire.Setup.Section] { store.setup?.sections ?? [] }
    /// Sections that only inform have nothing to be ready about.
    private var checked: [Wire.Setup.Section] { sections.filter { $0.mark != .info } }
    private func count(_ mark: Wire.Setup.Mark) -> Int { checked.filter { $0.mark == mark }.count }

    var body: some View {
        HStack(alignment: .top, spacing: 28) {
            health.frame(width: 240).padding(.top, 22)
            ScrollView {
                VStack(alignment: .leading, spacing: 22) {
                    if !sections.isEmpty {
                        VStack(spacing: 0) {
                            ForEach(Array(sections.enumerated()), id: \.element.id) { i, s in
                                if i > 0 { Rectangle().fill(palette.line).frame(height: 1) }
                                row(s).rises(i)
                            }
                        }
                        .card()
                    }
                    commands
                }
                .padding(.trailing, 28)
                .padding(.bottom, 28)
            }
        }
        .padding(.leading, 28)
    }

    // MARK: The ring

    private var headline: String {
        if store.isChecking { return "Checking your setup" }
        if store.setup == nil { return "Not checked" }
        if count(.problem) > 0 { return things(count(.problem), "part needs fixing", "parts need fixing") }
        return count(.unknown) > 0 ? "Nothing is broken" : "Everything is ready"
    }

    private var health: some View {
        VStack(spacing: 15) {
            ZStack {
                Circle().stroke(palette.track, lineWidth: 13)
                Circle().trim(from: 0, to: checked.isEmpty ? 0 : Double(count(.ok)) / Double(checked.count))
                    .stroke(count(.problem) > 0 ? Color(hex: 0xFFB547) : Palette.mint, style: StrokeStyle(lineWidth: 13, lineCap: .round))
                    .rotationEffect(.degrees(-90))
                    .animation(still ? nil : .easeOut(duration: 0.7), value: count(.ok))
                if store.isChecking {
                    ProgressView().controlSize(.small)
                } else {
                    VStack(spacing: 2) {
                        Text(store.setup == nil ? "–" : "\(count(.ok))").font(.system(size: 46, weight: .bold)).tracking(-1.5)
                        Text("of \(checked.count) checked and fine").font(.system(size: 12)).foregroundStyle(palette.ink2)
                    }
                }
            }
            .frame(width: 176, height: 176)
            .accessibilityElement(children: .combine)
            Text(headline).font(.system(size: 19, weight: .bold)).accessibilityAddTraits(.isHeader)
            if !store.isChecking, count(.problem) == 0, count(.unknown) > 0 { Text(things(count(.unknown), "part waits for its first use in an agent.", "parts wait for their first use in an agent.")).foregroundStyle(palette.ink2).multilineTextAlignment(.center) }
            HStack(spacing: 8) {
                Button("Check again") { Task { await store.check() } }.buttonStyle(SoftButton(kind: sections.contains(where: \.canRepair) ? .plain : .main))
                Button("Repair setup") { Task { await store.repair() } }.buttonStyle(SoftButton(kind: sections.contains(where: \.canRepair) ? .main : .plain)).help("Writes changehop's own entries in your agents' settings again")
            }
            .disabled(store.isChecking)
            Text(said: "The same checks as `changehop doctor`").font(.system(size: 12)).foregroundStyle(palette.ink3)
        }
    }

    // MARK: The checks

    private func icon(_ mark: Wire.Setup.Mark) -> some View {
        let (name, color, say) = switch mark {
        case .ok: ("checkmark.circle.fill", palette.green, "Fine")
        case .problem: ("exclamationmark.triangle.fill", palette.red, "Needs fixing")
        case .unknown: ("clock", palette.amber, "Not known yet")
        case .info: ("info.circle", palette.ink3, "Good to know")
        }
        return Image(systemName: name).font(.system(size: 15, weight: .medium)).foregroundStyle(color).frame(width: 20).accessibilityLabel(say)
    }

    private func row(_ s: Wire.Setup.Section) -> some View {
        let isOpen = open.contains(s.id)
        return VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 12) {
                Button { if !open.insert(s.id).inserted { open.remove(s.id) } } label: {
                    HStack(spacing: 12) {
                        icon(s.mark)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(s.title).fontWeight(.semibold)
                            if !isOpen, let line = s.headline { Text(said: s.mark == .ok ? "\(things(s.lines.filter { $0.mark == .ok }.count, "check is", "checks are")) fine" : sentence(line.text)).font(.system(size: 12)).foregroundStyle(palette.ink2).lineLimit(2) }
                        }
                        Spacer(minLength: 0)
                        Image(systemName: "chevron.right").font(.system(size: 11, weight: .bold)).foregroundStyle(palette.ink3).rotationEffect(.degrees(isOpen ? 90 : 0)).accessibilityHidden(true)
                    }
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityHint(isOpen ? "Hides the details" : "Shows the details")
                if s.canRepair { Button("Fix") { Task { await store.repair() } }.buttonStyle(SoftButton(kind: .main, height: 28)).disabled(store.isChecking).accessibilityLabel("Fix \(s.title)") }
            }
            .padding(EdgeInsets(top: 13, leading: 16, bottom: 13, trailing: 16))
            if isOpen {
                VStack(alignment: .leading, spacing: 10) {
                    ForEach(Array(s.lines.enumerated()), id: \.offset) { _, line in
                        HStack(alignment: .top, spacing: 10) {
                            icon(line.mark).scaleEffect(0.82)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(said: sentence(line.text))
                                if line.repair == true { Text("Fix does this for you.").foregroundStyle(palette.ink2) } else if let fix = line.fix { Text(said: "To fix it: \(fix)").foregroundStyle(palette.ink2) }
                            }
                            .font(.system(size: 12.5))
                            .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
                .textSelection(.enabled)
                .padding(EdgeInsets(top: 0, leading: 48, bottom: 15, trailing: 16))
            } else if s.mark == .problem, !s.canRepair, let fix = s.headline?.fix {
                Text(said: "To fix it: \(fix)").font(.system(size: 12.5)).fixedSize(horizontal: false, vertical: true).textSelection(.enabled).padding(EdgeInsets(top: 0, leading: 48, bottom: 14, trailing: 16))
            }
        }
    }

    // MARK: Test commands

    private var commands: some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionLabel("Your commands")
            VStack(alignment: .leading, spacing: 14) {
                let set = store.commands?.commands ?? []
                Text(set.isEmpty ? "Give changehop your test command, and it checks an agent’s work when the agent says it is done. Automatic mode needs one." : "changehop runs these to check an agent’s work, when the agent says it is done and when you press Run now.").foregroundStyle(palette.ink2)
                ForEach(set, id: \.self) { c in
                    HStack(spacing: 10) {
                        Tag(c.label, .gray)
                        Text(c.command).font(.system(size: 12.5, design: .monospaced)).lineLimit(2).textSelection(.enabled)
                        if c.afterAgent == false {
                            Spacer(minLength: 0)
                            Text("Only when you press Run now").font(.system(size: 12)).foregroundStyle(palette.ink2)
                            Button("Allow after an agent\u{2026}") { Task { await store.askUse(command: c.command, kind: c.kind, folder: c.folder) } }.buttonStyle(SoftButton(height: 28)).disabled(store.isAsking || store.isLocked)
                        }
                    }
                }
                if !set.isEmpty {
                    HStack(spacing: 12) {
                        Button(store.isTesting ? "Running\u{2026}" : "Run now") { Task { await store.runTests() } }.buttonStyle(SoftButton()).disabled(store.isTesting)
                        if store.isTesting { ProgressView().controlSize(.small) }
                        if let t = store.tested {
                            Text(t.text).fontWeight(.semibold).foregroundStyle(t.exitCode == 0 ? palette.green : t.exitCode == 1 ? palette.red : palette.amber)
                            if t.exitCode != 0 { Text(said: "`changehop verify` in a terminal shows what they print.").foregroundStyle(palette.ink2) }
                        } else if let last = store.commands?.lastRun {
                            Text("Last run on this code: \(last.ok ? "passed" : "failed"), \(Moment.ago(last.finishedAt)).").foregroundStyle(palette.ink2)
                        }
                    }
                }
                if store.isLocked {
                    Text("Unlock the app to change them.").foregroundStyle(palette.ink2)
                } else {
                    ForEach((store.commands?.suggestions ?? []).filter { s in !set.contains { $0.kind == s.kind && $0.folder == s.folder } }, id: \.self) { s in
                        HStack(spacing: 10) {
                            Text(s.command).font(.system(size: 12.5, design: .monospaced)).lineLimit(1)
                            Text("\(s.kind)\(s.folder.isEmpty ? "" : " in \(s.folder)/"), found in \(s.from)").font(.system(size: 12)).foregroundStyle(palette.ink2).lineLimit(1)
                            Spacer(minLength: 0)
                            Button("Use\u{2026}") { Task { await store.askUse(command: s.command, kind: s.kind, folder: s.folder) } }.buttonStyle(SoftButton(height: 28)).disabled(store.isAsking).accessibilityLabel("Use \(s.command)")
                        }
                    }
                    HStack(spacing: 10) {
                        TextField(set.contains { $0.kind == "test" && $0.folder.isEmpty } ? "Another test command for the whole project" : "A test command, for example npm test", text: $command)
                            .textFieldStyle(.plain).font(.system(size: 12.5, design: .monospaced)).padding(.horizontal, 12).frame(height: 34)
                            .background(palette.field, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: 11, style: .continuous).strokeBorder(palette.line))
                            .accessibilityLabel("Test command")
                            .onSubmit(use)
                        Button("Use\u{2026}", action: use).buttonStyle(SoftButton()).disabled(store.isAsking || command.trimmingCharacters(in: .whitespaces).isEmpty)
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(16)
            .card()
        }
    }

    private func use() { Task { await store.askUse(command: command) } }
}
