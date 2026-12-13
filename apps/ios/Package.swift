// swift-tools-version: 5.10
import PackageDescription

let package = Package(
    name: "SafeguardCore",
    platforms: [
        .iOS(.v17),
        .macOS(.v14)
    ],
    products: [
        .library(
            name: "SafeguardCore",
            targets: ["SafeguardCore"]
        )
    ],
    targets: [
        .target(
            name: "SafeguardCore",
            path: "Safeguard/Core"
        ),
        .testTarget(
            name: "SafeguardCoreTests",
            dependencies: ["SafeguardCore"],
            path: "Tests/SafeguardCoreTests"
        )
    ]
)
