// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "PayCore",
    platforms: [.iOS(.v16), .macOS(.v13)],
    products: [.library(name: "PayCore", targets: ["PayCore"])],
    targets: [.target(name: "PayCore"), .testTarget(name: "PayCoreTests", dependencies: ["PayCore"], resources: [.copy("Fixtures")])]
)
