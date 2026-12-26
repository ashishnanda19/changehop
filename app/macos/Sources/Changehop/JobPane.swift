import ChangehopKit
import SwiftUI

/// No job yet.
struct StartPane: View {
    @Environment(\.palette) private var palette
    let store: Store

    var body: some View {
        HStack(spacing: 16) {
            VStack(alignment: .leading, spacing: 4) {
                Text("Give your agents a task").font(.system(size: 17, weight: .semibold)).accessibilityAddTraits(.isHeader)
                Text("They work in turns until it is done.").foregroundStyle(palette.ink2)
            }
            Spacer(minLength: 0)
            NewJobButton(store: store)
        }
        .padding(20)
        .pane()
    }
}

struct NewJobButton: View {
    let store: Store

    var body: some View {
        Button { Task { await store.startDrafting() } } label: { Label("New job\u{2026}", systemImage: "plus") }
            .buttonStyle(SoftButton(kind: .main, height: 34)).disabled(!store.canStartJob).help("New job (\u{2318}N)")
    }
}

/// The person's own changehop is older than the app.
struct UpdatePane: View {
    @Environment(\.palette) private var palette

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Text("Update changehop to see your jobs here").font(.system(size: 17, weight: .semibold)).accessibilityAddTraits(.isHeader)
                Text("Run this, then open the app again.").foregroundStyle(palette.ink2)
            }
            CommandLine(command: "npm install -g changehop@latest")
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(20)
        .pane()
    }
}

/// The latest job, step by step.
struct JobPane: View {
    @Environment(\.palette) private var palette
    let store: Store
    let job: Wire.Job

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(brief(job.task, atMost: 90)).font(.system(size: 17, weight: .semibold)).lineLimit(2).help(job.task).textSelection(.enabled).accessibilityAddTraits(.isHeader)
                    Text("\(job.status == .done ? "" : "\(job.done) of \(job.steps) done · ")\(job.isGoing ? Moment.length(from: job.startedAt, to: nil) : Moment.ago(job.finishedAt ?? job.startedAt))").font(.system(size: 12)).foregroundStyle(palette.ink2).monospacedDigit()
                }
                Spacer(minLength: 0)
                state
            }
            .padding(EdgeInsets(top: 18, leading: 20, bottom: 14, trailing: 20))
            if let why = job.why { Text(said: why).foregroundStyle(palette.ink2).fixedSize(horizontal: false, vertical: true).padding(EdgeInsets(top: 0, leading: 20, bottom: 14, trailing: 20)) }
            ForEach(job.windows) { window($0).padding(EdgeInsets(top: 0, leading: 12, bottom: 8, trailing: 12)) }
            // Of a job that is done, only what came of it.
            if job.status == .done { Details(title: "Steps") { steps }.padding(.horizontal, 20) } else { steps.padding(.horizontal, 12) }
            if let checked = job.checked { checks(checked).padding(EdgeInsets(top: 12, leading: 20, bottom: 0, trailing: 20)) }
            foot.padding(EdgeInsets(top: 14, leading: 20, bottom: 18, trailing: 20))
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .pane()
    }

    private var steps: some View {
        VStack(spacing: 4) { ForEach(job.list) { step in StepRow(store: store, step: step, paused: job.status == .paused, needsWindow: job.windows.contains { $0.agent.id == step.agent.id }) } }
    }

    @ViewBuilder private var state: some View {
        switch job.status {
        case .running: Tag("Running", .blue)
        case .paused: Tag("Paused", .amber)
        case .done: Tag("Done", .green)
        case .incomplete: Tag("Not all done", .amber)
        case .stopped: Tag("Stopped", .gray)
        }
    }

    private func checks(_ c: Wire.Job.Checked) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(c.commands, id: \.self) { Checked($0.ok, $0.text) }
            ForEach(c.contract, id: \.self) { Checked(false, $0) }
            if c.notAll { Checked(nil, "Not everything could be checked. `\(store.command("job"))` says what.") }
        }
    }

    private func window(_ w: Wire.Job.Window) -> some View {
        VStack(alignment: .leading, spacing: 9) {
            VStack(alignment: .leading, spacing: 3) {
                Text("Open \(w.agent.name) in a terminal").fontWeight(.medium)
                Text("Paste this line and leave it open. If it asks before each edit, press Shift+Tab until it stops.").font(.system(size: 12.5)).foregroundStyle(palette.ink2).fixedSize(horizontal: false, vertical: true)
            }
            CommandLine(command: w.command)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(12)
        .background(palette.amberTint, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    }

    @ViewBuilder private var foot: some View {
        if job.isGoing {
            HStack(spacing: 9) {
                Text(job.branch).font(.system(size: 12, design: .monospaced)).foregroundStyle(palette.ink2).textSelection(.enabled).help("The branch the work is on")
                Spacer(minLength: 0)
                if job.status == .paused { Button("Continue") { Task { await store.continueJob() } }.buttonStyle(SoftButton(kind: job.asks > 0 ? .plain : .main)) }
            }
        } else {
            HStack(spacing: 12) {
                if job.done > 0 { CommandLine(command: "git diff HEAD...\(job.branch)") } else { Spacer(minLength: 0) }
                NewJobButton(store: store)
            }
        }
    }
}

/// Three answers, never two: "not checked" must not look like "fine".
struct Checked: View {
    @Environment(\.palette) private var palette
    let ok: Bool?
    let text: String
    init(_ ok: Bool?, _ text: String) { (self.ok, self.text) = (ok, text) }

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: ok == true ? "checkmark" : ok == false ? "xmark" : "questionmark")
                .font(.system(size: 10, weight: .bold)).foregroundStyle(ok == true ? palette.green : ok == false ? palette.red : palette.amber).frame(width: 13)
                .accessibilityLabel(ok == true ? "Fine:" : ok == false ? "Problem:" : "Not known:")
            Text(said: text).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
        }
    }
}

private struct StepRow: View {
    @Environment(\.palette) private var palette
    let store: Store
    let step: Wire.Job.Step
    let paused: Bool
    let needsWindow: Bool
    @State private var open = false

    /// What needs the person stays in sight; the rest is one press away.
    private var urgent: Bool { [.question, .failed].contains(step.status) }
    private var hasMore: Bool { step.says != nil || !step.files.isEmpty || (!urgent && !step.notes.isEmpty) }

    var body: some View {
        VStack(alignment: .leading, spacing: 9) {
            HStack(spacing: 11) {
                Button { open.toggle() } label: {
                    HStack(spacing: 11) {
                        AgentMark(id: step.agent.id, name: step.agent.name, size: 26)
                        Text(step.task).fontWeight(.medium).lineLimit(open ? nil : 1).multilineTextAlignment(.leading)
                        if hasMore { Image(systemName: "chevron.right").font(.system(size: 9, weight: .bold)).foregroundStyle(palette.ink3).rotationEffect(.degrees(open ? 90 : 0)).accessibilityHidden(true) }
                        Spacer(minLength: 0)
                    }
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .allowsHitTesting(hasMore)
                .help(step.agent.name)
                state
                if step.allow != nil { Button("Allow\u{2026}") { Task { await store.askAllow(step) } }.buttonStyle(SoftButton(kind: .main, height: 28)).disabled(store.isAsking).accessibilityLabel("Allow the work of step \(step.n)") }
            }
            if urgent || open {
                VStack(alignment: .leading, spacing: 7) {
                    if open || step.status == .question, let says = step.says { Text(said: says) }
                    ForEach(step.questions, id: \.self) { Text(said: $0).fontWeight(.medium) }
                    ForEach(step.notes, id: \.self) { Text(said: $0) }
                    if let command = step.see { CommandLine(command: command) }
                    if open, !step.files.isEmpty { Text(step.files.joined(separator: "\n")).font(.system(size: 12, design: .monospaced)) }
                }
                .font(.system(size: 12.5))
                .foregroundStyle(palette.ink2)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
                .padding(.leading, 37)
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .well()
        .accessibilityElement(children: .contain)
    }

    private var state: some View {
        let (icon, text, color): (String?, String, Color) = switch step.status {
        case .done: ("checkmark", "Done", palette.green)
        case .running where paused: (nil, "Paused", palette.ink3)
        case .running: (nil, needsWindow ? "Waits for its window" : "Working", needsWindow ? palette.amber : palette.brandText)
        case .waiting: (nil, "Waits", palette.ink3)
        case .question: ("exclamationmark", "Needs you", palette.amber)
        case .failed: ("xmark", "Failed", palette.red)
        case .skipped: (nil, "Skipped", palette.ink3)
        case .stopped: (nil, "Stopped", palette.ink3)
        }
        return HStack(spacing: 5) {
            if let icon { Image(systemName: icon).font(.system(size: 10, weight: .bold)).accessibilityHidden(true) }
            Text(text).fontWeight(.medium)
        }
        .font(.system(size: 12.5))
        .foregroundStyle(color)
        .fixedSize()
    }
}
