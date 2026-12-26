import AppKit
import ChangehopKit
import SwiftUI

/// From an empty Mac to the first project: one thing at a time, and never a terminal.
struct FirstRunScreen: View {
    @Environment(\.palette) private var palette
    @Environment(\.accessibilityReduceMotion) private var still
    let store: Store

    private static let nodePage = URL(string: "https://nodejs.org/en/download")!
    private var version: String { Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? Locator.oldestCore }

    private enum Step: Int, CaseIterable { case node, git, changehop, project, touch }

    private var runs: Bool { store.phase == .ready }
    private func part(_ step: Step) -> Found.Part? {
        switch step {
        case .node: store.found?.node
        case .git: store.found?.git
        case .changehop: store.found?.changehop
        case .project, .touch: nil
        }
    }

    private func done(_ step: Step) -> Bool {
        switch step {
        case .node, .git, .changehop: runs || part(step)?.isOk == true
        case .project: store.project != nil
        case .touch: store.project != nil && !store.needsPairing
        }
    }

    /// The first one that is not done. git may be got before Node, but the window points at one thing.
    private var current: Step? { Step.allCases.first { !done($0) } }

    var body: some View {
        ScrollView {
            VStack(spacing: 22) {
                VStack(spacing: 8) {
                    LogoMark().frame(width: 76, height: 76)
                        .background(RadialGradient(colors: [Color(hex: 0xFFD2B0, 0.5), Color(hex: 0x8FA2FF, 0.3), .clear], center: .center, startRadius: 4, endRadius: 110).frame(width: 230, height: 230))
                    Text("Set up changehop").font(.system(size: 26, weight: .medium)).tracking(-0.5).accessibilityAddTraits(.isHeader)
                    Text("Your coding agents share their work through it. You say yes first.").font(.system(size: 14)).foregroundStyle(Sky.ink2).multilineTextAlignment(.center)
                }
                VStack(spacing: 0) {
                    ForEach(Step.allCases, id: \.self) { step in
                        if step != .node { Line().padding(.leading, 60) }
                        row(step)
                    }
                }
                .pane()
                .frame(maxWidth: 600)
                .animation(still ? nil : .easeOut(duration: 0.2), value: current)
            }
            .frame(maxWidth: .infinity)
            .padding(.bottom, 28)
        }
        .scrollBounceBehavior(.basedOnSize)
        .task {
            // Installers finish outside the app: look while the window can be seen.
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(4))
                if NSApp.windows.contains(where: { $0.canBecomeMain && $0.occlusionState.contains(.visible) }) { await store.lookAgain() }
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in Task { await store.lookAgain() } }
    }

    private func row(_ step: Step) -> some View {
        let ok = done(step), now = step == current
        return HStack(alignment: now ? .top : .center, spacing: 14) {
            ZStack {
                Circle().fill(ok ? palette.greenTint : now ? palette.brand : palette.over)
                if ok {
                    Image(systemName: "checkmark").font(.system(size: 12, weight: .bold)).foregroundStyle(palette.green).transition(still ? .identity : .scale.combined(with: .opacity))
                } else {
                    Text("\(step.rawValue + 1)").font(.system(size: 13, weight: .bold)).foregroundStyle(now ? .white : palette.ink2)
                }
            }
            .frame(width: 30, height: 30)
            .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(title(step)).font(.system(size: 14.5, weight: .semibold)).foregroundStyle(ok || now ? palette.ink : palette.ink2)
                Text(said: text(step, ok: ok)).foregroundStyle(palette.ink2).fixedSize(horizontal: false, vertical: true)
                if now { action(step).padding(.top, 8) }
            }
            .accessibilityElement(children: .contain)
            .accessibilityLabel("Step \(step.rawValue + 1) of \(Step.allCases.count), \(title(step)), \(ok ? "done" : now ? "now" : "later")")
            Spacer(minLength: 0)
        }
        .padding(EdgeInsets(top: 14, leading: 16, bottom: 14, trailing: 18))
    }

    private func title(_ step: Step) -> String {
        switch step {
        case .node: "Node"
        case .git: "git"
        case .changehop: "changehop"
        case .project: "Your first project"
        case .touch: "Touch ID"
        }
    }

    private func text(_ step: Step, ok: Bool) -> String {
        if ok {
            if case .ok(let version)? = part(step), !version.isEmpty { return "Version \(version)" }
            return step == .project ? store.project?.name ?? "" : "Ready"
        }
        switch (step, part(step)) {
        case (_, .broken(let trouble)?): return "\(trouble.problem) \(trouble.next)"
        case (.node, .old(let old)?): return "You have Node \(old). changehop needs 22.13 or later."
        case (.node, _): return "changehop runs on it. Install it from nodejs.org; this window notices when it is done."
        case (.git, _): return "It comes with Apple’s command line tools. Apple asks you before it downloads them."
        case (.changehop, .old(let old)?) where Locator.isUsable(old): return "This app needs \(version), and its copy is \(old)."
        case (.changehop, .old(let old)?): return "You have \(old), which is too old. Run `npm install -g changehop@latest`, or let the app download its own copy."
        case (.changehop, _): return "Downloads \(version) from npm, for this app only."
        case (.project, _): return "Choose its folder and your agents. You see every file before it is written."
        case (.touch, _): return "So that only you can approve, and no agent."
        }
    }

    @ViewBuilder private func action(_ step: Step) -> some View {
        switch step {
        case .node:
            HStack(spacing: 10) {
                main("Download Node") { NSWorkspace.shared.open(Self.nodePage) }
                Button("I have it already\u{2026}") { Task { await chooseNode() } }.buttonStyle(SoftButton(height: 34))
            }
        case .git:
            if case .broken? = part(.git) { EmptyView() } else { main("Install git") { Task { await store.startGitInstaller() } } }
        case .changehop:
            if store.isInstalling {
                HStack(spacing: 10) {
                    ProgressView().controlSize(.small)
                    Text("Downloading from npm\u{2026}").foregroundStyle(palette.ink2)
                }
                .frame(height: 34)
                .accessibilityElement(children: .combine)
            } else {
                main("Install changehop") { Task { await store.installCore() } }
            }
        case .project: main("Choose a folder") { Task { await addProject(to: store) } }
        case .touch: Unlocker(store: store)
        }
    }

    private func main(_ name: String, _ action: @escaping () -> Void) -> some View {
        Button(name, action: action).buttonStyle(SoftButton(kind: .main, height: 34)).keyboardShortcut(.defaultAction)
    }

    private func chooseNode() async {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = false
        panel.canChooseFiles = true
        panel.showsHiddenFiles = true
        panel.message = "Choose the file named node. It is usually in a folder named bin."
        panel.prompt = "Use this Node"
        if await panel.begin() == .OK, let path = panel.url?.path { await store.choose(node: path) }
    }
}
