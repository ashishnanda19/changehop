// swift-tools-version: 6.0
import PackageDescription

// No third-party packages (SPEC.md, Phase 13).
let package = Package(
    name: "changehop",
    platforms: [.macOS(.v14)],
    targets: [
        .target(name: "ChangehopKit"),
        .executableTarget(name: "Changehop", dependencies: ["ChangehopKit"]),
        .testTarget(name: "ChangehopKitTests", dependencies: ["ChangehopKit"]),
    ]
)
