import CryptoKit
import Foundation
import LocalAuthentication

/// Signs a challenge after a person has shown to be there.
public protocol Signer: Sendable {
    /// SPKI DER in base64. Makes the key the first time.
    func publicKey() throws -> String
    /// DER in base64. macOS shows "changehop is trying to <reason>." and asks for Touch ID or the password.
    func sign(_ text: String, reason: String) async throws -> String
}

/// The person cancelled: nothing went wrong, so nothing is said.
public struct Cancelled: Error {}

/// A key in the Mac's Secure Enclave. Only its handle is kept, in a file: the
/// keychain would need a signed app. The handle is useless on another Mac,
/// and here it signs nothing without Touch ID or the Mac password.
public struct EnclaveSigner: Signer {
    let file: URL

    public init(folder: URL = .applicationSupportDirectory.appending(path: "changehop")) {
        file = folder.appending(path: "app-key.handle")
    }

    public func publicKey() throws -> String {
        try key(LAContext()).publicKey.derRepresentation.base64EncodedString()
    }

    @concurrent
    public func sign(_ text: String, reason: String) async throws -> String {
        // A context stays unlocked once used, so every signature gets a new one.
        let context = LAContext()
        context.localizedReason = reason
        do {
            return try key(context).signature(for: Data(text.utf8)).derRepresentation.base64EncodedString()
        } catch let error as LAError where [.userCancel, .systemCancel, .appCancel].contains(error.code) {
            throw Cancelled()
        } catch let trouble as Trouble {
            throw trouble
        } catch {
            throw Trouble(problem: "macOS did not confirm that it is you: \(error.localizedDescription)", next: "Try again. Nothing was done.")
        }
    }

    private func key(_ context: LAContext) throws -> SecureEnclave.P256.Signing.PrivateKey {
        guard SecureEnclave.isAvailable else {
            throw Trouble(problem: "This Mac has no Secure Enclave, which the app needs to know that it is you.", next: "Use changehop pending and changehop approve in a terminal.")
        }
        if FileManager.default.fileExists(atPath: file.path) {
            do {
                return try .init(dataRepresentation: Data(contentsOf: file), authenticationContext: context)
            } catch {
                throw Trouble(problem: "The app's key in \(file.path) cannot be used on this Mac.", next: "Run changehop app unpair in a terminal, delete that file, then pair again.")
            }
        }
        var error: Unmanaged<CFError>?
        guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, [.privateKeyUsage, .userPresence], &error) else {
            throw Trouble(problem: "macOS did not let the app make its key.", next: "Set a password for your Mac account, then try again.")
        }
        do {
            let made = try SecureEnclave.P256.Signing.PrivateKey(accessControl: access, authenticationContext: context)
            try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            // Readable by this user only, from the first byte.
            guard FileManager.default.createFile(atPath: file.path, contents: made.dataRepresentation, attributes: [.posixPermissions: 0o600]) else { throw CocoaError(.fileWriteUnknown) }
            return made
        } catch {
            throw Trouble(problem: "The app could not make its key: \(error.localizedDescription)", next: "Set a password for your Mac account, then try again.")
        }
    }
}

#if DEBUG
/// For development and tests: a key in memory that asks nobody. Not in release builds.
public struct MemorySigner: Signer {
    private let key = P256.Signing.PrivateKey()
    public init() {}
    public func publicKey() -> String { key.publicKey.derRepresentation.base64EncodedString() }
    public func sign(_ text: String, reason: String) throws -> String {
        try key.signature(for: Data(text.utf8)).derRepresentation.base64EncodedString()
    }
}
#endif
