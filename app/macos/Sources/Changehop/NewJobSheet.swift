import ChangehopKit
import SwiftUI

/// The task, who does what, and the limits. The plan and the yes come after it (AskSheet).
struct NewJobSheet: View {
    @Environment(\.palette) private var palette
    @Bindable var store: Store

    var body: some View {
        if let now = store.drafting {
            VStack(alignment: .leading, spacing: 0) {
                Text("New job").font(.system(size: 19, weight: .semibold)).accessibilityAddTraits(.isHeader).padding(EdgeInsets(top: 24, leading: 24, bottom: 14, trailing: 24))
                if let form = now.form {
                    ScrollView { fields(now, form).padding(EdgeInsets(top: 2, leading: 24, bottom: 18, trailing: 24)) }.scrollBounceBehavior(.basedOnSize).frame(maxHeight: 470).fixedSize(horizontal: false, vertical: true)
                } else if now.trouble == nil {
                    ProgressView().controlSize(.small).frame(maxWidth: .infinity).padding(40).accessibilityLabel("Looking at your agents")
                }
                if let trouble = now.trouble { TroubleNote(trouble: trouble).padding(EdgeInsets(top: 0, leading: 24, bottom: 14, trailing: 24)) }
                Line()
                HStack(spacing: 10) {
                    Spacer()
                    Button("Cancel") { store.stopDrafting() }.buttonStyle(SoftButton(height: 36)).keyboardShortcut(.cancelAction).disabled(now.isWorking)
                    Button(now.isWorking ? "Checking\u{2026}" : "Review") { Task { await store.reviewDraft() } }.buttonStyle(SoftButton(kind: .main, height: 36)).keyboardShortcut(.defaultAction).disabled(!now.draft.isReady || now.isWorking || now.able.isEmpty)
                }
                .padding(EdgeInsets(top: 14, leading: 24, bottom: 18, trailing: 24))
            }
            .frame(width: 600)
            .background(palette.paper)
        }
    }

    private var draft: Binding<JobDraft> {
        Binding { store.drafting?.draft ?? JobDraft() } set: { store.drafting?.draft = $0 }
    }

    @ViewBuilder private func fields(_ now: Drafting, _ form: Wire.JobForm) -> some View {
        VStack(alignment: .leading, spacing: 20) {
            VStack(alignment: .leading, spacing: 7) {
                SectionLabel("Task")
                Field("For example: customers can cancel an order", text: draft.task, lines: 2...6)
            }
            if now.able.isEmpty {
                TroubleNote(trouble: Trouble(problem: "None of your agents can take part now", next: form.agents.map { "\($0.name): \($0.why ?? "")." }.joined(separator: "\n")))
            } else {
                VStack(alignment: .leading, spacing: 8) {
                    SectionLabel("Steps")
                    ForEach(Array(now.draft.steps.enumerated()), id: \.element.id) { i, step in row(i, step, form) }
                    if now.draft.steps.count < form.maxSteps {
                        Button { store.drafting?.draft.add(now.able.map(\.id)) } label: { Label("Add a step", systemImage: "plus") }.buttonStyle(SoftButton(height: 28))
                    }
                }
                Details(title: "Limits") { limits(form) }
            }
        }
        .disabled(now.isWorking)
    }

    /// Steps come and go while their fields still answer: never by index alone.
    private func field<T>(_ id: UUID, _ key: WritableKeyPath<JobDraft.Step, T>, _ none: T) -> Binding<T> {
        Binding {
            store.drafting?.draft.steps.first { $0.id == id }?[keyPath: key] ?? none
        } set: { value in
            if let i = store.drafting?.draft.steps.firstIndex(where: { $0.id == id }) { store.drafting?.draft.steps[i][keyPath: key] = value }
        }
    }

    private func row(_ i: Int, _ step: JobDraft.Step, _ form: Wire.JobForm) -> some View {
        let name = form.agents.first { $0.id == step.agent }?.name ?? step.agent
        let only = store.drafting?.draft.steps.count == 1
        return VStack(alignment: .leading, spacing: 9) {
            HStack(spacing: 7) {
                Text("\(i + 1)").font(.system(size: 12.5, weight: .semibold)).monospacedDigit().foregroundStyle(palette.ink3).frame(width: 16, alignment: .leading)
                Menu {
                    ForEach(form.agents) { a in
                        Button(a.why.map { "\(a.name) (\($0))" } ?? a.name) { field(step.id, \.agent, "").wrappedValue = a.id }.disabled(a.why != nil)
                    }
                } label: {
                    HStack(spacing: 7) {
                        AgentMark(id: step.agent, name: name, size: 20)
                        Text(name)
                        arrow
                    }
                }
                .menuStyle(.button).buttonStyle(SoftButton(height: 28)).menuIndicator(.hidden).fixedSize().accessibilityLabel("Agent of step \(i + 1): \(name)")
                Spacer(minLength: 0)
                if i > 0 {
                    choice(Self.after(step.after), "When step \(i + 1) starts") {
                        ForEach(1...i, id: \.self) { n in Toggle("After step \(n)", isOn: member(field(step.id, \.after, []), n)) }
                    }
                }
                if !form.folders.isEmpty {
                    choice(step.folders.isEmpty ? "Any folder" : step.folders.count == 1 ? step.folders.first! : "\(step.folders.count) folders", "Folders step \(i + 1) may change") {
                        ForEach(form.folders, id: \.self) { f in Toggle(f, isOn: member(field(step.id, \.folders, []), f)) }
                    }
                }
                if !only {
                    Button { store.drafting?.draft.remove(step.id) } label: { Image(systemName: "xmark").font(.system(size: 10, weight: .bold)).frame(width: 24, height: 24).contentShape(.rect) }
                        .buttonStyle(.plain).foregroundStyle(palette.ink3).help("Remove this step").accessibilityLabel("Remove step \(i + 1)")
                }
            }
            Field(only ? "What \(name) does (empty: the whole task)" : "What \(name) does", text: field(step.id, \.task, ""), lines: 1...5)
        }
        .padding(12)
        .well()
        .accessibilityElement(children: .contain)
    }

    private static func after(_ steps: Set<Int>) -> String {
        steps.isEmpty ? "Starts at once" : "After \(steps.count == 1 ? "step" : "steps") \(ListFormatter.localizedString(byJoining: steps.sorted().map(String.init)))"
    }

    private var arrow: some View { Image(systemName: "chevron.down").font(.system(size: 8, weight: .bold)).foregroundStyle(palette.ink3).accessibilityHidden(true) }

    private func choice(_ now: String, _ what: String, @ViewBuilder _ options: () -> some View) -> some View {
        Menu(content: options) { HStack(spacing: 6) { Text(now); arrow } }
            .menuStyle(.button).buttonStyle(SoftButton(height: 28)).menuIndicator(.hidden).fixedSize().help(what).accessibilityLabel("\(what): \(now)")
    }

    private func member<T: Hashable>(_ all: Binding<Set<T>>, _ one: T) -> Binding<Bool> {
        Binding { all.wrappedValue.contains(one) } set: { on in if on { all.wrappedValue.insert(one) } else { all.wrappedValue.remove(one) } }
    }

    private func limits(_ form: Wire.JobForm) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 22) {
                Picker("Whole job", selection: draft.minutes) { ForEach([30, 60, 120, 240, 360], id: \.self) { Text($0 < 60 ? "\($0) minutes" : things($0 / 60, "hour", "hours")).tag($0) } }.fixedSize()
                Picker("Each step", selection: draft.tries) { ForEach(1...10, id: \.self) { Text(things($0, "try", "tries")).tag($0) } }.fixedSize()
            }
            VStack(alignment: .leading, spacing: 8) {
                SectionLabel("The job may also touch")
                LazyVGrid(columns: [GridItem(.flexible(), alignment: .leading), GridItem(.flexible(), alignment: .leading)], alignment: .leading, spacing: 7) {
                    ForEach(form.allowable) { a in Toggle(sentence(a.text), isOn: member(draft.allow, a.id)).toggleStyle(.checkbox) }
                }
                Text("What is off comes back to you as a question.").font(.system(size: 12)).foregroundStyle(palette.ink2)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .well()
    }
}

/// Everything one yes to a job covers.
struct JobPlanDetails: View {
    @Environment(\.palette) private var palette
    let plan: Wire.JobPlan

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Text(plan.task).font(.system(size: 14.5, weight: .semibold))
                part("Steps") {
                    ForEach(plan.steps) { x in
                        HStack(alignment: .top, spacing: 11) {
                            AgentMark(id: x.agent.id, name: x.agent.name, size: 26)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(x.task).fontWeight(.medium)
                                small(["\(x.n). \(x.agent.name)", x.when, x.where].compactMap { $0 }.joined(separator: ", "))
                            }
                        }
                    }
                }
                part("What it uses") { ForEach(plan.uses) { u in small("\(u.name): \(u.text)") } }
                if let checks = plan.checks { part("Checks") { small(checks) } } else { TroubleNote(trouble: Trouble(problem: "Nothing will show whether the work runs", next: "You have set no test command. Add one in Settings > Setup.")) }
                part("Limits") { ForEach(plan.limits, id: \.self) { small($0) } }
                Details { VStack(alignment: .leading, spacing: 7) { ForEach(plan.how + plan.uses.flatMap { u in u.more.map { "\(u.name): \($0)" } }, id: \.self) { small($0) } } }
            }
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .textSelection(.enabled)
            .padding(16)
        }
        .scrollBounceBehavior(.basedOnSize)
        .frame(height: 340)
        .well()
    }

    private func part(_ title: String, @ViewBuilder _ content: () -> some View) -> some View { VStack(alignment: .leading, spacing: 7) { SectionLabel(title); content() } }
    private func small(_ text: String) -> some View { Text(said: text).font(.system(size: 12.5)).foregroundStyle(palette.ink2).fixedSize(horizontal: false, vertical: true) }
}
