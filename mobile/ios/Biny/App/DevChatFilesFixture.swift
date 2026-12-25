#if DEBUG
import AVFoundation
import UIKit

/// BINY_DEV_THREADS_FILES=1 (with BINY_DEV_THREADS_OPEN): the open chat ends
/// with a reply that sent a video and a PDF, as `biny send video|file` does
/// (file parts whose url is the Mac's gallery cache), and a stand-in Mac
/// that serves both.
enum DevChatFilesFixture {
    static var enabled: Bool { ProcessInfo.processInfo.environment["BINY_DEV_THREADS_FILES"] == "1" }

    static let clip = "http://localhost:23001/api/gallery/cache/dev-clip.mp4"
    static let report = "http://localhost:23001/api/gallery/cache/dev-report.pdf"

    static func reply(threadId: String, at: JSONValue) -> JSONValue {
        ["id": "a-files", "threadId": .string(threadId), "createdAt": at, "message": ["role": "assistant", "parts": [
            ["type": "text", "text": "Here is the clip, and the report next to it."],
            ["type": "file", "filename": "dev-clip.mp4", "mediaType": "video/mp4", "url": .string(clip)],
            ["type": "file", "filename": "dev-report.pdf", "mediaType": "application/pdf", "url": .string(report)],
        ]]]
    }
}

/// The stand-in Mac for BINY_DEV_THREADS_FILES: a short portrait clip and a
/// one-page PDF under the gallery cache; anything else is not there.
final class FakeChatFilesBackend: Backend, @unchecked Sendable {
    var displayName: String { "Mac mini" }
    var isEncrypted: Bool { true }

    func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
        // Long enough for the card's spinner to show.
        try await Task.sleep(for: .milliseconds(400))
        switch (method, path) {
        case ("GET", "/api/gallery/cache/dev-clip.mp4"):
            return HTTPResponse(status: 200, headers: ["content-type": "video/mp4"], body: try await Self.clip())
        case ("GET", "/api/gallery/cache/dev-report.pdf"):
            let pdf = await MainActor.run {
                UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 612, height: 792)).pdfData { ctx in
                    ctx.beginPage()
                    ("Quarterly report" as NSString).draw(at: CGPoint(x: 72, y: 72), withAttributes: [.font: UIFont.boldSystemFont(ofSize: 28)])
                }
            }
            return HTTPResponse(status: 200, headers: ["content-type": "application/pdf"], body: pdf)
        default:
            return HTTPResponse(status: 404, headers: [:], body: JSONValue.object(["error": "Not found"]).encoded())
        }
    }

    /// Two seconds of a 9:16 clip whose colour shifts frame by frame.
    private static func clip() async throws -> Data {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("dev-clip-\(UUID().uuidString).mp4")
        defer { try? FileManager.default.removeItem(at: url) }
        let (w, h, frames) = (180, 320, 30)
        let writer = try AVAssetWriter(outputURL: url, fileType: .mp4)
        let input = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: w, AVVideoHeightKey: h,
        ])
        input.expectsMediaDataInRealTime = false
        let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
            kCVPixelBufferWidthKey as String: w, kCVPixelBufferHeightKey as String: h,
        ])
        writer.add(input)
        writer.startWriting()
        writer.startSession(atSourceTime: .zero)
        for i in 0..<frames {
            while !input.isReadyForMoreMediaData { try await Task.sleep(for: .milliseconds(5)) }
            guard let pool = adaptor.pixelBufferPool else { break }
            var buffer: CVPixelBuffer?
            CVPixelBufferPoolCreatePixelBuffer(nil, pool, &buffer)
            guard let buffer else { break }
            CVPixelBufferLockBaseAddress(buffer, [])
            if let base = CVPixelBufferGetBaseAddress(buffer)?.assumingMemoryBound(to: UInt8.self) {
                let row = CVPixelBufferGetBytesPerRow(buffer)
                for y in 0..<h {
                    for x in 0..<w {
                        let o = y * row + x * 4
                        base[o] = UInt8(x * 255 / w)
                        base[o + 1] = UInt8(y * 255 / h)
                        base[o + 2] = UInt8(i * 255 / frames)
                        base[o + 3] = 255
                    }
                }
            }
            CVPixelBufferUnlockBaseAddress(buffer, [])
            adaptor.append(buffer, withPresentationTime: CMTime(value: CMTimeValue(i), timescale: 15))
        }
        input.markAsFinished()
        await writer.finishWriting()
        return try Data(contentsOf: url)
    }

    func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) {
        throw URLError(.unsupportedURL)
    }

    func socket(path: String) async throws -> any BackendSocket { throw URLError(.unsupportedURL) }

    func shutdown() async {}
}
#endif
