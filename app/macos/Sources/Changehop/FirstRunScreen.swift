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
                VStack(spacing: 10) {
                    LogoMark(color: palette.arc).frame(width: 84, height: 84)
                    Text("Set up changehop").font(.system(size: 28, weight: .bold)).tracking(-0.8).accessibilityAddTraits(.isHeader)
                    Text("It carries changes between your coding agents, and nothing passes without your yes.").foregroundStyle(palette.ink2).multilineTextAlignment(.center)
                }
                VStack(spacing: 0) {
                    ForEach(Step.allCases, id: \.self) { step in
                        if step != .node { Divider().overlay(palette.line).padding(.leading, 58) }
                        row(step)
                    }
                }
                .card()
                .frame(maxWidth: 640)
                .animation(still ? nil : .spring(duration: 0.4, bounce: 0.15), value: current)
            }
            .frame(maxWidth: .infinity)
            .padding(EdgeInsets(top: 0, leading: 28, bottom: 28, trailing: 28))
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
                Circle().fill(ok ? palette.greenTint : now ? palette.brand : palette.track)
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
        .padding(EdgeInsets(top: 14, leading: 14, bottom: 14, trailing: 18))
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
        case (.node, .old(let old)?): return "This Mac has Node \(old), and changehop needs 22.13 or later. Download the newest installer for macOS and open it."
        case (.node, _): return "The free program changehop runs on. Download the installer for macOS from nodejs.org and open it. This window notices when it is done."
        case (.git, _): return "changehop compares your code with it. Apple’s command line tools bring it, and Apple’s own window asks you before it downloads them."
        case (.changehop, .old(let old)?) where Locator.isUsable(old): return "This app needs changehop \(version). The app’s own copy is \(old)."
        case (.changehop, .old(let old)?): return "You have changehop \(old), which is too old for this app. Update it in a terminal with `npm install -g changehop@latest`, or let the app download its own copy."
        case (.changehop, _): return "The app downloads changehop \(version) from npm. The copy is for this app only, in your Library folder."
        case (.project, _): return "Choose its folder and the agents you use there. changehop shows every file it will add or edit before it writes one."
        case (.touch, _): return "Your fingerprint or Mac password shows that it is you who approves, and not an agent. The app keeps its key in this Mac’s Secure Enclave."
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
