import Foundation

/// Runs a program to its end and keeps what it says. Blocks: never on the main thread.
enum Tool {
    struct Result {
        let status: Int32
        let out: String
        let errors: String
    }

    /// Nil when it cannot be started or takes too long.
    static func run(_ path: String, _ arguments: [String], environment: [String: String]? = nil, in folder: URL? = nil, limit: TimeInterval) -> Result? {
        // Files and not pipes: a program that it leaves running would keep a pipe open.
        let files = ["out", "err"].map { FileManager.default.temporaryDirectory.appending(path: "changehop-\(UUID().uuidString).\($0)") }
        defer { for f in files { try? FileManager.default.removeItem(at: f) } }
        var handles: [FileHandle] = []
        for f in files {
            guard FileManager.default.createFile(atPath: f.path, contents: nil, attributes: [.posixPermissions: 0o600]), let h = try? FileHandle(forWritingTo: f) else { return nil }
            handles.append(h)
        }
        let p = Process(), over = DispatchSemaphore(value: 0)
        p.executableURL = URL(fileURLWithPath: path)
        p.arguments = arguments
        if let environment { p.environment = environment }
        if let folder { p.currentDirectoryURL = folder }
        p.standardInput = FileHandle.nullDevice
        p.standardOutput = handles[0]
        p.standardError = handles[1]
        p.terminationHandler = { _ in over.signal() }
        guard (try? p.run()) != nil else { return nil }
        if over.wait(timeout: .now() + limit) == .timedOut {
            kill(p.processIdentifier, SIGKILL)
            return nil
        }
        let said = files.map { (try? Data(contentsOf: $0)).map { String(decoding: $0, as: UTF8.self) } ?? "" }
        return Result(status: p.terminationStatus, out: said[0], errors: said[1])
    }
}
