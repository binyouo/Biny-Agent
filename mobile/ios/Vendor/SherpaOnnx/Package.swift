// swift-tools-version:5.9
// sherpa-onnx 预编译框架（C API，onnxruntime 静态链接），用于本机离线语音识别。
// 框架本体不入库，由 mobile/scripts/fetch-vendor.mjs 下载并校验后解压到这里。
import PackageDescription

let package = Package(
    name: "SherpaOnnx",
    platforms: [.iOS(.v17)],
    products: [.library(name: "SherpaOnnxC", targets: ["SherpaOnnxC"])],
    targets: [.binaryTarget(name: "SherpaOnnxC", path: "SherpaOnnxC.xcframework")]
)
