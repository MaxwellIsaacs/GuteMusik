// swift-tools-version: 6.0
// GuteMusik's Rust audio engine as a local Swift package for the iOS app.
// Run ./build-xcframework.sh first: it builds build/gutemusik_engineFFI.xcframework
// and regenerates Sources/GuteMusikEngine/gutemusik_engine.swift.
import PackageDescription

let package = Package(
    name: "GuteMusikEngine",
    platforms: [.iOS(.v17)],
    products: [
        .library(name: "GuteMusikEngine", targets: ["GuteMusikEngine"]),
    ],
    targets: [
        .binaryTarget(
            name: "gutemusik_engineFFI",
            path: "build/gutemusik_engineFFI.xcframework"
        ),
        .target(
            name: "GuteMusikEngine",
            dependencies: ["gutemusik_engineFFI"],
            path: "Sources/GuteMusikEngine",
            swiftSettings: [.swiftLanguageMode(.v5)]
        ),
    ]
)
