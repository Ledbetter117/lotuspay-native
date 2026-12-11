// swift-tools-version: 6.0
import PackageDescription
let package = Package(
    name: "LotusReports",
    platforms: [.iOS(.v16), .macOS(.v13)],
    products: [.library(name: "LotusReports", targets: ["LotusReports"])],
    dependencies: [.package(path: "../PayCore"), .package(path: "../LotusData")],
    targets: [
        .target(name: "LotusReports", dependencies: ["PayCore", "LotusData"]),
        .testTarget(name: "LotusReportsTests", dependencies: ["LotusReports", "LotusData", "PayCore"])
    ]
)
