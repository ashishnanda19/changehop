import Foundation
import Testing
@testable import ChangehopKit

/// An app gets a short PATH, so changehop would not find the agents' own programs.
@Suite struct ShellPathTests {
    private func shell(_ script: String) throws -> String {
        let file = FileManager.default.temporaryDirectory.appending(path: "shell-\(UUID().uuidString)")
        try "#!/bin/sh\n\(script)\n".write(to: file, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: file.path)
        return file.path
    }

    @Test func takesOnlyThePathFromWhatTheShellSays() throws {
        // A greeting, as people's shells print, and the real command after it.
        let noisy = try shell(#"echo "Welcome back /not/a:/path"; PATH=/Users/me/.local/bin:/usr/bin; export PATH; eval "$2"; echo bye"#)
        #expect(ShellPath.ask(shell: noisy) == ["/Users/me/.local/bin", "/usr/bin"])
    }

    @Test func aShellThatFailsOrHangsIsLeftOut() throws {
        #expect(ShellPath.ask(shell: "/nowhere/zsh") == [])
        #expect(ShellPath.ask(shell: try shell("exit 3")) == [])
        let start = Date.now
        #expect(ShellPath.ask(shell: try shell("exec sleep 30"), limit: 0.5) == [])
        // Something it left running keeps nothing waiting either.
        #expect(ShellPath.ask(shell: try shell(#"sleep 30 & eval "$2""#), limit: 5).isEmpty == false)
        #expect(Date.now.timeIntervalSince(start) < 5)
    }

    @Test func addsToWhatIsThere() {
        #expect(ShellPath.merged("/usr/bin:/bin", with: ["/Users/me/.local/bin", "/usr/bin", "relative", ""], node: URL(fileURLWithPath: "/opt/homebrew/bin/node")) == "/Users/me/.local/bin:/usr/bin:/bin:/opt/homebrew/bin")
        #expect(ShellPath.merged(nil, with: [], node: URL(fileURLWithPath: "/usr/local/bin/node")) == "/usr/local/bin")
    }
}
