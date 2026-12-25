// swift-tools-version:5.9
// k2-fsa's prebuilt sherpa-onnx for iOS (onnxruntime linked in), for the
// local SenseVoice dictation engine. Only the C API ships; the app wraps
// the few calls it makes in SenseVoice.swift.
import PackageDescription

let package = Package(
    name: "SherpaOnnx",
    platforms: [.iOS(.v17)],
    products: [
        .library(name: "SherpaOnnxC", targets: ["SherpaOnnxC"]),
    ],
    targets: [
        .binaryTarget(
            name: "SherpaOnnxC",
            url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/xcframework/sherpa-onnx-v2.0.1-ios-shared-onnxruntime-static.xcframework.zip",
            checksum: "fc4c665e694322ced5393aafafaae6bb3e0a7449d98d5db60bc220ac7ac4cbc9"
        ),
    ]
)
