import Foundation
import Vision
import AppKit

var arguments = Array(CommandLine.arguments.dropFirst())
let wantsCoordinates = arguments.contains("--coords")
arguments.removeAll { $0 == "--coords" }
// --find 只输出匹配内容的位置，不输出文字。
var pattern: NSRegularExpression?
if let index = arguments.firstIndex(of: "--find") {
    guard index + 1 < arguments.count, let regex = try? NSRegularExpression(pattern: arguments[index + 1]) else { exit(64) }
    pattern = regex
    arguments.removeSubrange(index...index + 1)
}
if arguments.isEmpty { exit(64) }
let imagePath = arguments[0]
let languages = arguments.count > 1 ? Array(arguments.dropFirst()) : ["en-US", "zh-Hans", "zh-Hant", "ja"]

func recognize(_ handler: VNImageRequestHandler, _ configure: (VNRecognizeTextRequest) -> Void) throws -> [VNRecognizedTextObservation] {
    let request = VNRecognizeTextRequest()
    configure(request)
    try handler.perform([request])
    return request.results ?? []
}

do {
    // 路径为 - 时从标准输入读图片，尚未打码的画面不用写进临时文件。
    let data = imagePath == "-" ? FileHandle.standardInput.readDataToEndOfFile() : try Data(contentsOf: URL(fileURLWithPath: imagePath))
    var size = CGSize.zero, image: CGImage?
    if wantsCoordinates || pattern != nil {
        guard let decoded = NSImage(data: data)?.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
            fputs("OCR failed to read image size\n", stderr); exit(1)
        }
        image = decoded
        size = CGSize(width: decoded.width, height: decoded.height)
    }
    func corners(_ box: CGRect) -> String {
        let x = Int((box.origin.x * size.width).rounded())
        let y = Int(((1 - box.origin.y - box.height) * size.height).rounded())
        return "\(x),\(y),\(Int((box.width * size.width).rounded())),\(Int((box.height * size.height).rounded()))"
    }
    if let pattern, let image {
        // 精确模式依赖神经网络引擎，首次使用要编译十几秒，系统的编译服务异常时还会一直等下去。
        // 查找时有人在等结果，改用不经过它的快速模式，原尺寸和放大后各识别一遍来弥补小字的准确度。
        var images = [image]
        if let scale = [3, 2].first(where: { image.width * $0 * image.height * $0 <= 24_000_000 }),
           let context = CGContext(data: nil, width: image.width * scale, height: image.height * scale, bitsPerComponent: 8, bytesPerRow: 0,
                                   space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) {
            context.interpolationQuality = .high
            context.draw(image, in: CGRect(x: 0, y: 0, width: context.width, height: context.height))
            if let larger = context.makeImage() { images.append(larger) }
        }
        for image in images {
            let results = try recognize(VNImageRequestHandler(cgImage: image)) { request in
                request.recognitionLevel = .fast
                request.usesLanguageCorrection = false
                request.recognitionLanguages = ["en-US"]
                request.minimumTextHeight = min(1, 8 / Float(image.height))
            }
            for observation in results {
                guard let candidate = observation.topCandidates(1).first else { continue }
                for match in pattern.matches(in: candidate.string, range: NSRange(candidate.string.startIndex..., in: candidate.string)) {
                    guard let range = Range(match.range, in: candidate.string) else { continue }
                    let box = (try? candidate.boundingBox(for: range))?.boundingBox ?? observation.boundingBox
                    print(corners(box))
                }
            }
        }
        exit(0)
    }
    let results = try recognize(VNImageRequestHandler(data: data)) { request in
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = true
        request.recognitionLanguages = languages
    }
    if wantsCoordinates {
        for observation in results {
            guard let text = observation.topCandidates(1).first?.string else { continue }
            print("\(corners(observation.boundingBox))\t\(text)")
        }
    } else {
        print(results.compactMap { $0.topCandidates(1).first?.string }.joined(separator: "\n"))
    }
} catch { fputs("OCR failed\n", stderr); exit(1) }
