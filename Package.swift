// swift-tools-version: 6.2
import PackageDescription

let package = Package(
    name: "HerdrDesk",
    platforms: [.macOS("15.0")],
    products: [
        .library(name: "HerdrKit", targets: ["HerdrKit"]),
        .executable(name: "HerdrDesk", targets: ["HerdrDesk"]),
        .executable(name: "flockbook-notify", targets: ["flockbook-notify"]),
        .executable(name: "flockbook-statusline", targets: ["flockbook-statusline"]),
        .executable(name: "flockbook-notch", targets: ["flockbook-notch"]),
    ],
    dependencies: [
        .package(url: "https://github.com/migueldeicaza/SwiftTerm", from: "1.9.0"),
        // Auto-update. Exact: release.yml signs updates with this version's sign_update.
        .package(url: "https://github.com/sparkle-project/Sparkle", exact: "2.9.6"),
    ],
    targets: [
        .target(name: "HerdrKit", exclude: ["README.md"]),
        // The notch's pure model and file logic: Foundation only, so the notch app builds without HerdrKit's SDK needs.
        .target(name: "NotchKit"),
        .executableTarget(
            name: "HerdrDesk",
            dependencies: [
                "HerdrKit",
                .product(name: "SwiftTerm", package: "SwiftTerm"),
                .product(name: "Sparkle", package: "Sparkle"),
            ],
            // Sparkle.framework sits in Contents/Frameworks of the app bundle (scripts/bundle.sh).
            linkerSettings: [.unsafeFlags(["-Xlinker", "-rpath", "-Xlinker", "@executable_path/../Frameworks"])]
        ),
        .executableTarget(name: "HerdrKitChecks", dependencies: ["HerdrKit"]),
        .executableTarget(name: "flockbook-notify", dependencies: ["HerdrKit"]),
        .executableTarget(name: "flockbook-statusline", dependencies: ["HerdrKit"]),
        .executableTarget(name: "flockbook-notch", dependencies: ["NotchKit"]),
        .testTarget(
            name: "HerdrKitTests",
            dependencies: ["HerdrKit"],
            resources: [.copy("Fixtures")],
            swiftSettings: [.unsafeFlags(["-F", "/Library/Developer/CommandLineTools/Library/Developer/Frameworks"])],
            linkerSettings: [.unsafeFlags(["-F", "/Library/Developer/CommandLineTools/Library/Developer/Frameworks", "-Xlinker", "-rpath", "-Xlinker", "/Library/Developer/CommandLineTools/Library/Developer/Frameworks"])]
        ),
        .testTarget(
            name: "NotchKitTests",
            dependencies: ["NotchKit"],
            swiftSettings: [.unsafeFlags(["-F", "/Library/Developer/CommandLineTools/Library/Developer/Frameworks"])],
            linkerSettings: [.unsafeFlags(["-F", "/Library/Developer/CommandLineTools/Library/Developer/Frameworks", "-Xlinker", "-rpath", "-Xlinker", "/Library/Developer/CommandLineTools/Library/Developer/Frameworks"])]
        ),
    ]
)
