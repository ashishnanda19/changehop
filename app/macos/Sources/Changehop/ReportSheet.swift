import ChangehopKit
import SwiftUI

/// What one run did, and what it did not.
struct ReportSheet: View {
    @Environment(\.palette) private var palette
    let store: Store

    var body: some View {
        if let r = store.report {
            VStack(alignment: .leading, spacing: 16) {
                HStack(spacing: 13) {
                    AgentMark(id: r.agent.id, name: r.agent.name, size: 42)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(title(r)).font(.system(size: 19, weight: .bold)).accessibilityAddTraits(.isHeader)
                        Text("\(r.id) · started \(Moment.ago(r.startedAt))").foregroundStyle(palette.ink2)
                    }
                    Spacer(minLength: 0)
                    RunTag(running: r.isRunning, problem: r.problem)
                }
                if let says = r.says, !says.isEmpty { Text("\(Text(r.status == "done" ? "It says:" : "Recorded:").bold().foregroundStyle(palette.ink)) \(Text(said: says))").foregroundStyle(palette.ink2).fixedSize(horizontal: false, vertical: true) }
                VStack(alignment: .leading, spacing: 0) {
                    row("Branch", r.branch + (r.cleaned ? " (removed)" : ""), first: true)
                    row(r.isRunning ? "Running for" : "Time", Moment.length(from: r.startedAt, to: r.finishedAt))
                    row("Files changed", r.files.map { $0.isEmpty ? "None" : $0.joined(separator: "\n") } ?? (r.isRunning ? "Known when it finishes" : r.filesNote ?? "Unknown"))
                    row("Your commands", r.isRunning ? "Run when it finishes" : ([r.checksNote] + (r.checks ?? []).map { "\($0.ok ? "Passed" : "Failed"): \($0.command)" }).joined(separator: "\n"))
                    if let cost = r.costUsd { row("Cost", cost.formatted(.currency(code: "USD"))) }
                    if let note = r.commitNote { row("Commit", note) }
                    if let note = r.mergedNote { row("Merged", note) }
                }
                .card(radius: 14)
                .textSelection(.enabled)
                HStack(spacing: 10) {
                    Button("Open \(r.change)") { Task { await store.show(change: r.change) } }.buttonStyle(SoftButton(height: 36))
                    Spacer()
                    if r.isRunning, r.mode == .manual { Text("Started in a terminal: stop it there.").font(.system(size: 12)).foregroundStyle(palette.ink2) }
                    if r.isRunning, r.mode == .automatic { Button("Stop all runs") { Task { await store.stopAll() } }.buttonStyle(SoftButton(kind: .danger, height: 36)).disabled(store.isStopping) }
                    Button("Close") { Task { await store.show(run: nil) } }.buttonStyle(SoftButton(kind: .main, height: 36)).keyboardShortcut(.cancelAction)
                }
            }
            .padding(22)
            .frame(width: 520)
            .background(palette.sheet)
        }
    }

    private func title(_ r: Wire.Report) -> String {
        if r.isRunning { return "\(r.agent.name) is working on \(r.change)" }
        return r.status == "done" ? "\(r.agent.name) finished \(r.change)" : "\(r.agent.name) did not finish \(r.change)"
    }

    private func row(_ name: String, _ value: String, first: Bool = false) -> some View {
        VStack(spacing: 0) {
            if !first { Rectangle().fill(palette.line).frame(height: 1) }
            HStack(alignment: .firstTextBaseline, spacing: 14) {
                Text(name).foregroundStyle(palette.ink2).frame(width: 112, alignment: .leading)
                Text(said: value).frame(maxWidth: .infinity, alignment: .leading).fixedSize(horizontal: false, vertical: true)
            }
            .padding(.horizontal, 15)
            .padding(.vertical, 10)
        }
        .accessibilityElement(children: .combine)
    }
}
