import AppKit
import ChangehopKit
import SwiftUI

/// Ask the person for a folder.
@MainActor func chooseFolder(_ say: String, _ button: String) async -> String? {
    let panel = NSOpenPanel()
    panel.canChooseDirectories = true
    panel.canChooseFiles = false
    panel.message = say
    panel.prompt = button
    return await panel.begin() == .OK ? panel.url?.path : nil
}

@MainActor func addProject(to store: Store) async {
    if let folder = await chooseFolder("Choose your project's folder. It must be a git repository.", "Choose") { await store.startAdding(folder) }
}

private func short(_ path: String) -> String { (path as NSString).abbreviatingWithTildeInPath }

struct ProjectsScreen: View {
    @Environment(\.palette) private var palette
    let store: Store

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                HStack {
                    Text("Your projects").font(.system(size: 28, weight: .bold)).tracking(-0.5)
                    Spacer()
                    Button { Task { await addProject(to: store) } } label: { Label("Add project", systemImage: "plus") }.buttonStyle(SoftButton(kind: .main, height: 38))
                }
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 290), spacing: 16, alignment: .top)], alignment: .leading, spacing: 16) {
                    ForEach(Array(store.projects.enumerated()), id: \.element.path) { i, p in ProjectCard(store: store, project: p).rises(i) }
                }
                if store.projects.isEmpty { Text("No projects yet. Add one to start.").foregroundStyle(palette.ink2) }
                Text("Removing a project takes changehop’s setup out of it and leaves your code alone. Its history stays unless you choose to delete that too.").foregroundStyle(palette.ink2)
            }
            .padding(EdgeInsets(top: 0, leading: 28, bottom: 28, trailing: 28))
        }
    }
}

private struct ProjectCard: View {
    @Environment(\.palette) private var palette
    let store: Store
    let project: Wire.Project

    private var current: Bool { project.path == store.projectPath }

    var body: some View {
        VStack(alignment: .leading, spacing: 11) {
            HStack(spacing: 8) {
                Text(project.name).font(.system(size: 17, weight: .bold)).tracking(-0.2).lineLimit(1)
                Spacer(minLength: 0)
                if !project.found { Tag("Missing", .red) } else if project.problem != nil { Tag("Problem", .red) } else if current { Tag("Open now", .blue) } else if (project.waiting ?? 0) == 0 { Tag("All clear", .green) }
            }
            Text(short(project.path)).font(.system(size: 12, design: .monospaced)).foregroundStyle(palette.ink2).lineLimit(1).truncationMode(.middle).help(project.path)
            if let trouble = project.problem {
                Text(said: trouble.problem).foregroundStyle(palette.ink2).fixedSize(horizontal: false, vertical: true)
                if project.found { Text(said: trouble.next).foregroundStyle(palette.ink2).fixedSize(horizontal: false, vertical: true) }
            } else {
                HStack(spacing: 6) {
                    ForEach(project.agents ?? []) { AgentMark(id: $0.id, name: $0.name, size: 26).help($0.name) }
                    Text((project.agents ?? []).isEmpty ? "No agents" : "").foregroundStyle(palette.ink2)
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel((project.agents ?? []).map(\.name).joined(separator: ", "))
                Text([(project.waiting ?? 0) > 0 ? things(project.waiting!, "change needs you", "changes need you") : "Nothing needs you", (project.failed ?? 0) > 0 ? things(project.failed!, "run to look at", "runs to look at") : nil, project.mode == .automatic ? "Automatic" : "Manual"].compactMap { $0 }.joined(separator: " · ")).foregroundStyle(palette.ink2)
            }
            HStack(spacing: 8) {
                if !project.found {
                    Button("Locate\u{2026}") { Task { if let folder = await chooseFolder("Where is \(project.name) now?", "Choose") { await store.locate(project.path, at: folder) } } }.buttonStyle(SoftButton(height: 30))
                    Button("Take off the list") { Task { await store.forget(project: project.path) } }.buttonStyle(SoftButton(height: 30))
                } else if project.problem != nil {
                    Button("Add it again") { Task { await store.startAdding(project.path) } }.buttonStyle(SoftButton(height: 30))
                } else {
                    Button("Open") {
                        Task {
                            await store.choose(project: project.path)
                            await store.show(.home)
                        }
                    }
                    .buttonStyle(SoftButton(height: 30)).accessibilityLabel("Open \(project.name)")
                    Button("Add an agent") { Task { await store.startAdding(project.path) } }.buttonStyle(SoftButton(height: 30)).accessibilityLabel("Add an agent to \(project.name)")
                    Button("Remove\u{2026}") { Task { await store.startRemoving(project.path) } }.buttonStyle(SoftButton(height: 30)).accessibilityLabel("Remove \(project.name)")
                }
            }
            .padding(.top, 3)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(18)
        .card()
        .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(current ? palette.brandText : .clear, lineWidth: 1.5))
    }
}

/// Files a sheet lists before anything happens to them.
private struct FileList: View {
    @Environment(\.palette) private var palette
    let files: [Wire.FileAction]
    let folder: String

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 7) {
                ForEach(files, id: \.self) { f in
                    HStack(spacing: 10) {
                        Tag(["created": "New", "updated": "Edited", "removed": "Deleted"][f.action] ?? f.action, f.action == "created" ? .green : f.action == "removed" ? .red : .blue).frame(width: 62, alignment: .leading)
                        Text(f.path.hasPrefix(folder + "/") ? String(f.path.dropFirst(folder.count + 1)) : short(f.path)).font(.system(size: 12.5, design: .monospaced)).lineLimit(1).truncationMode(.middle).help(f.path)
                    }
                }
            }
            .textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(14)
        }
        .scrollBounceBehavior(.basedOnSize)
        .frame(maxHeight: 220)
        .fixedSize(horizontal: false, vertical: true)
        .card(radius: 14)
    }
}

struct AddSheet: View {
    @Environment(\.palette) private var palette
    let store: Store

    var body: some View {
        if let a = store.adding {
            VStack(alignment: .leading, spacing: 16) {
                if let done = a.done { finished(done) } else { choosing(a) }
            }
            .padding(24)
            .frame(width: 580)
            .background(palette.sheet)
        }
    }

    @ViewBuilder private func choosing(_ a: Adding) -> some View {
        let there = !a.there.isEmpty
        VStack(alignment: .leading, spacing: 4) {
            Text("\(there ? "Add an agent to" : "Add") \(a.plan?.name ?? URL(fileURLWithPath: a.folder).lastPathComponent)").font(.system(size: 21, weight: .bold)).accessibilityAddTraits(.isHeader)
            Text(short(a.plan?.folder ?? a.folder)).font(.system(size: 12.5, design: .monospaced)).foregroundStyle(palette.ink2).lineLimit(1).truncationMode(.middle)
        }
        VStack(alignment: .leading, spacing: 8) {
            SectionLabel("Agents you use here")
            VStack(alignment: .leading, spacing: 8) {
                ForEach(store.hello?.agents ?? []) { agent in
                    let old = a.there.contains(agent.id)
                    Toggle(isOn: Binding { old || a.agents.contains(agent.id) } set: { _ in Task { await store.toggle(adding: agent.id) } }) {
                        HStack(spacing: 9) {
                            AgentMark(id: agent.id, name: agent.name, size: 24)
                            Text(agent.name).fontWeight(.medium)
                            if old { Text("already here").font(.system(size: 12)).foregroundStyle(palette.ink2) } else if agent.untested { Text("not tested with the real app yet").font(.system(size: 12)).foregroundStyle(palette.ink2) }
                        }
                    }
                    .toggleStyle(.checkbox)
                    .disabled(old || a.isWorking)
                }
            }
        }
        if let trouble = a.trouble { TroubleNote(trouble: trouble) }
        if let plan = a.plan {
            VStack(alignment: .leading, spacing: 8) {
                SectionLabel(plan.files.isEmpty ? "No file changes: everything is there already" : "Files changehop will add or edit")
                if !plan.files.isEmpty { FileList(files: plan.files, folder: plan.folder) }
                Text("In files you already have, it touches only its own entries.\(plan.already ? "" : " Its data goes into a folder that git ignores.")").font(.system(size: 12)).foregroundStyle(palette.ink2).fixedSize(horizontal: false, vertical: true)
            }
            if !plan.already, let test = plan.tests.first(where: { $0.kind == "test" }) {
                Text(said: "It found your test command, `\(test.command)`. It runs only if you say so, in Setup.").foregroundStyle(palette.ink2).fixedSize(horizontal: false, vertical: true)
            }
        } else if a.trouble == nil {
            Text(a.agents.isEmpty ? "Tick an agent to see what changehop would do. Nothing is written yet." : "Looking at the folder\u{2026}").foregroundStyle(palette.ink2)
        }
        HStack(spacing: 10) {
            if !there { Button("Choose another folder") { Task { await addProject(to: store) } }.buttonStyle(SoftButton(height: 36)).disabled(a.isWorking) }
            Spacer()
            Button("Cancel") { store.adding = nil }.buttonStyle(SoftButton(height: 36)).keyboardShortcut(.cancelAction).disabled(a.isWorking)
            Button(a.isWorking ? "Adding\u{2026}" : "Add") { Task { await store.add() } }.buttonStyle(SoftButton(kind: .main, height: 36)).keyboardShortcut(.defaultAction).disabled(a.plan == nil || a.isWorking)
        }
    }

    @ViewBuilder private func finished(_ done: Wire.Added) -> some View {
        HStack(spacing: 11) {
            Image(systemName: "checkmark.circle.fill").font(.system(size: 22)).foregroundStyle(palette.green).accessibilityHidden(true)
            Text("Added. Now turn it on in each agent").font(.system(size: 21, weight: .bold)).accessibilityAddTraits(.isHeader)
        }
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                ForEach(done.next) { agent in
                    HStack(alignment: .top, spacing: 12) {
                        AgentMark(id: agent.id, name: agent.name, size: 30)
                        VStack(alignment: .leading, spacing: 5) {
                            Text(agent.name).fontWeight(.semibold)
                            ForEach(agent.steps, id: \.self) { Text(said: sentence($0)).foregroundStyle(palette.ink2).fixedSize(horizontal: false, vertical: true) }
                        }
                    }
                }
            }
            .textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(16)
        }
        .scrollBounceBehavior(.basedOnSize)
        .frame(maxHeight: 340)
        .fixedSize(horizontal: false, vertical: true)
        .card(radius: 14)
        HStack {
            Button("See Setup") { store.adding = nil; Task { await store.show(.setup) } }.buttonStyle(SoftButton(height: 36))
            Spacer()
            Button(store.isFirstRun ? "Next" : "Done") { store.adding = nil; Task { await store.show(.home) } }.buttonStyle(SoftButton(kind: .main, height: 36)).keyboardShortcut(.defaultAction)
        }
    }
}

struct RemoveSheet: View {
    @Environment(\.palette) private var palette
    let store: Store

    var body: some View {
        if let r = store.removing {
            VStack(alignment: .leading, spacing: 16) {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Remove \(store.project?.name ?? "this project")").font(.system(size: 21, weight: .bold)).accessibilityAddTraits(.isHeader)
                    Text("changehop takes its own setup out. Your code stays as it is.").foregroundStyle(palette.ink2)
                }
                if let trouble = store.trouble { TroubleNote(trouble: trouble) }
                if store.isLocked {
                    Text(LockText.why(store)).foregroundStyle(palette.ink2).fixedSize(horizontal: false, vertical: true)
                    Unlocker(store: store)
                } else if let plan = r.plan {
                    VStack(alignment: .leading, spacing: 8) {
                        SectionLabel(plan.files.isEmpty ? "It has no files to change" : "Files it deletes or edits")
                        if !plan.files.isEmpty { FileList(files: plan.files, folder: r.project) }
                    }
                    VStack(alignment: .leading, spacing: 10) {
                        Toggle(isOn: Binding { store.removing?.data ?? false } set: { store.removing?.data = $0 }) {
                            option("Delete its history too", "Changes, decisions, notes and requests, for good.")
                        }
                        if !plan.runs.isEmpty {
                            Toggle(isOn: Binding { r.runs || r.data } set: { store.removing?.runs = $0 }) {
                                option("Delete \(things(plan.runs.count, "run", "runs")) with unmerged work", "Their branches: \(plan.runs.map(\.branch).joined(separator: ", ")).\(r.data ? " Needed to delete the history." : "")")
                            }
                            .disabled(r.data)
                        }
                    }
                    .toggleStyle(.checkbox)
                } else if store.trouble == nil {
                    ProgressView().controlSize(.small).accessibilityLabel("Looking at what would go")
                }
                HStack {
                    Spacer()
                    Button("Cancel") { store.removing = nil }.buttonStyle(SoftButton(height: 36)).keyboardShortcut(.cancelAction)
                    Button("Remove\u{2026}") { Task { await store.askRemove() } }.buttonStyle(SoftButton(kind: .danger, height: 36)).disabled(r.plan == nil || store.isAsking)
                }
            }
            .padding(24)
            .frame(width: 540)
            .background(palette.sheet)
            .task(id: store.isLocked) { if store.removing?.plan == nil { await store.planRemoving() } }
        }
    }

    private func option(_ title: String, _ text: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title).fontWeight(.medium)
            Text(text).font(.system(size: 12)).foregroundStyle(palette.ink2).fixedSize(horizontal: false, vertical: true)
        }
    }
}
