import Foundation

/// Where the app gets its data: the core, or sample data in tests.
@MainActor
public protocol Core: AnyObject {
    /// Something changed in a project (its path).
    var onChanged: ((String) -> Void)? { get set }
    /// The process ended without being asked to.
    var onEnded: ((Trouble) -> Void)? { get set }
    /// changehop wants the person to see a notification.
    var onNotice: ((Notice) -> Void)? { get set }
    func send(_ call: String, project: String?, params: [String: any Sendable]) async throws -> Data
    func stop()
}

extension Core {
    public var onNotice: ((Notice) -> Void)? {
        get { nil }
        set {}
    }

    public func call<T: Decodable & Sendable>(_ call: String, project: String? = nil, _ params: [String: any Sendable] = [:]) async throws -> T {
        let data = try await send(call, project: project, params: params)
        do {
            return try JSONDecoder().decode(T.self, from: data)
        } catch {
            throw Trouble(problem: "The app could not read changehop's answer to \u{201C}\(call)\u{201D}.", next: "Update the changehop app and changehop to the newest versions.")
        }
    }
}

/// `changehop app serve` as a child process: one JSON object per line each way.
@MainActor
public final class CoreProcess: Core {
    public var onChanged: ((String) -> Void)?
    public var onEnded: ((Trouble) -> Void)?
    public var onNotice: ((Notice) -> Void)?

    private let process = Process()
    private let input = Pipe()
    private var waiting: [Int: CheckedContinuation<Data, any Error>] = [:]
    private var lastId = 0
    private var ended: Trouble?
    private var stopping = false
    public var identifier: Int32 { process.processIdentifier }

    public init(_ place: CorePlace, environment: [String: String] = ProcessInfo.processInfo.environment) throws {
        let output = Pipe(), errors = Pipe()
        process.executableURL = place.node
        process.arguments = ["--no-warnings", place.program.path, "app", "serve"]
        process.environment = environment
        process.currentDirectoryURL = URL(fileURLWithPath: "/")
        process.standardInput = input
        process.standardOutput = output
        process.standardError = errors
        // Writing to a process that just ended must be an error, not the end of the app.
        _ = fcntl(input.fileHandleForWriting.fileDescriptor, F_SETNOSIGPIPE, 1)
        do {
            try process.run()
        } catch {
            throw Trouble(problem: "Node could not be started: \(error.localizedDescription)", next: "Reinstall Node, then open changehop again.")
        }
        // Blocking reads on threads of their own, so a long answer never stops the window.
        let lines = Self.lines(of: output.fileHandleForReading), said = Self.lines(of: errors.fileHandleForReading)
        Task { [weak self] in
            for await line in lines { self?.receive(line) }
            // What it said on its way out; a talkative one must not fill memory.
            var last: [String] = []
            for await line in said { last = (last + [String(decoding: line, as: UTF8.self)]).suffix(20) }
            self?.finish(Self.trouble(from: last.joined(separator: "\n")))
        }
    }

    private nonisolated static func lines(of file: FileHandle) -> AsyncStream<Data> {
        AsyncStream { stream in
            Thread.detachNewThread {
                var rest = Data()
                var buffer = [UInt8](repeating: 0, count: 65536)
                while true {
                    // Not FileHandle's own read: it waits until the whole buffer is full.
                    let n = read(file.fileDescriptor, &buffer, buffer.count)
                    if n < 0, errno == EINTR { continue }
                    guard n > 0 else { break }
                    rest.append(contentsOf: buffer[..<n])
                    while let end = rest.firstIndex(of: 0x0A) {
                        stream.yield(Data(rest[rest.startIndex..<end]))
                        rest = Data(rest[rest.index(after: end)...])
                    }
                }
                if !rest.isEmpty { stream.yield(rest) }
                stream.finish()
            }
        }
    }

    /// The core prints a problem and "What to do next: …" when it cannot start.
    nonisolated static func trouble(from text: String) -> Trouble {
        let clean = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if clean.contains("Unknown command") {
            return Trouble(problem: "This copy of changehop is too old for the app.", next: "Install the newest changehop, then open the app again.")
        }
        let parts = clean.components(separatedBy: "\nWhat to do next: ")
        if parts.count == 2 { return Trouble(problem: parts[0], next: parts[1]) }
        let last = clean.split(separator: "\n").last.map { ": \($0.prefix(200))" } ?? ""
        return Trouble(problem: "changehop stopped\(last).", next: "Press Try again.")
    }

    public func send(_ call: String, project: String?, params: [String: any Sendable]) async throws -> Data {
        if let ended { throw ended }
        lastId += 1
        let id = lastId
        var message: [String: Any] = ["id": id, "call": call, "params": params]
        if let project { message["project"] = project }
        var line = try JSONSerialization.data(withJSONObject: message)
        line.append(0x0A)
        return try await withCheckedThrowingContinuation { continuation in
            waiting[id] = continuation
            do {
                try input.fileHandleForWriting.write(contentsOf: line)
            } catch {
                waiting.removeValue(forKey: id)?.resume(throwing: Trouble(problem: "changehop is not running.", next: "Press Try again."))
            }
        }
    }

    private func receive(_ line: Data) {
        guard let message = try? JSONSerialization.jsonObject(with: line) as? [String: Any] else { return }
        if let event = message["event"] as? String {
            if event == "changed", let project = message["project"] as? String { onChanged?(project) }
            if event == "notice", let notice = try? JSONDecoder().decode(Notice.self, from: line) { onNotice?(notice) }
            return
        }
        guard let id = message["id"] as? Int, let continuation = waiting.removeValue(forKey: id) else { return }
        if message["ok"] as? Bool == true, let result = message["result"], let data = try? JSONSerialization.data(withJSONObject: result, options: .fragmentsAllowed) {
            continuation.resume(returning: data)
        } else {
            let error = message["error"] as? [String: Any]
            continuation.resume(throwing: Trouble(problem: error?["problem"] as? String ?? "changehop did not say what went wrong.", next: error?["next"] as? String ?? "Try again."))
        }
    }

    private func finish(_ trouble: Trouble) {
        guard ended == nil else { return }
        ended = trouble
        let open = waiting.values
        waiting = [:]
        for c in open { c.resume(throwing: trouble) }
        if !stopping { onEnded?(trouble) }
    }

    /// Closing its input is how the core learns that the app is gone.
    public func stop() {
        stopping = true
        try? input.fileHandleForWriting.close()
    }
}
