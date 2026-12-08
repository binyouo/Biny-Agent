// swift-tools-version:5.9
// WebRTC 预编译框架（stasel/WebRTC M158）。框架本体不入库，由 mobile/scripts/fetch-vendor.mjs 下载并校验后解压到这里。
import PackageDescription

let package = Package(
    name: "WebRTC",
    platforms: [.iOS(.v17)],
    products: [.library(name: "WebRTC", targets: ["WebRTC"])],
    targets: [.binaryTarget(name: "WebRTC", path: "WebRTC.xcframework")]
)
