// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "SherpaOnnx",
    platforms: [.iOS(.v17)],
    products: [.library(name: "SherpaOnnxC", targets: ["SherpaOnnxC"])],
    targets: [.binaryTarget(name: "SherpaOnnxC", path: "SherpaOnnxC.xcframework")]
)
