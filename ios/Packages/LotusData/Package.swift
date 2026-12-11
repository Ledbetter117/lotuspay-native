// swift-tools-version: 5.9
import PackageDescription

#if canImport(Darwin)
let store = Target.target(name: "LotusData", dependencies: ["PayCore"], resources: [.process("Resources")])
#else
let store = Target.target(name: "LotusData", dependencies: ["PayCore"], exclude: ["Resources"])
#endif

let package = Package(
    name: "LotusData",
    platforms: [.iOS(.v16), .macOS(.v13)],
    products: [.library(name: "LotusData", targets: ["LotusData"])],
    dependencies: [.package(path: "../PayCore")],
    targets: [
        store,
        .testTarget(name: "LotusDataTests", dependencies: ["LotusData", "PayCore"],
                    resources: [.copy("Fixtures")])
    ]
)
