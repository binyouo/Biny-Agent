import XCTest
@testable import Biny

/// What a picture attached to an agent goes up as, and that getting it ready
/// leaves the main thread free.
@MainActor
final class AgentPictureTests: XCTestCase {
    private func noisy(_ side: Int) -> UIImage {
        var bytes = [UInt8](repeating: 255, count: side * side * 4)
        var x: UInt32 = 1
        for i in bytes.indices where i % 4 != 3 {
            x = x &* 1664525 &+ 1013904223
            bytes[i] = UInt8(x >> 24)
        }
        let cg = CGImage(width: side, height: side, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: side * 4,
                         space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue),
                         provider: CGDataProvider(data: Data(bytes) as CFData)!, decode: nil, shouldInterpolate: false, intent: .defaultIntent)!
        return UIImage(cgImage: cg)
    }

    func testAPNGFromTheLibraryGoesUpUntouched() async throws {
        let png = try XCTUnwrap(noisy(64).pngData())
        let made = await AgentPicture.photo(png, png: true)
        let picture = try XCTUnwrap(made)
        XCTAssertEqual(picture.data, png)
        XCTAssertEqual(picture.mimeType, "image/png")
        XCTAssertNotNil(picture.thumbnail)
    }

    func testAnyOtherPhotoGoesUpAsJPEG() async throws {
        let png = try XCTUnwrap(noisy(64).pngData())
        let made = await AgentPicture.photo(png, png: false)
        let picture = try XCTUnwrap(made)
        XCTAssertEqual(picture.mimeType, "image/jpeg")
        XCTAssertEqual(Array(picture.data.prefix(2)), [0xFF, 0xD8])
    }

    func testBytesThatAreNoPictureAreRefused() async {
        let made = await AgentPicture.photo(Data([1, 2, 3]), png: true)
        XCTAssertNil(made)
    }

    func testAPastedPictureIsPNGUntilItIsTooBig() async throws {
        let small = await AgentPicture.pasted(noisy(64))
        XCTAssertEqual(try XCTUnwrap(small).mimeType, "image/png")
        // Noise doesn't compress: 1800 x 1800 x 3 bytes is over 8 MB as PNG.
        let big = await AgentPicture.pasted(noisy(1800))
        XCTAssertEqual(try XCTUnwrap(big).mimeType, "image/jpeg")
    }

    /// Small print on a white page, or a photo's soft colours.
    private func picture(_ w: Int, _ h: Int, photo: Bool) -> UIImage {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        return UIGraphicsImageRenderer(size: CGSize(width: w, height: h), format: format).image { ctx in
            UIColor.white.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
            if photo {
                for i in 0..<400 {
                    UIColor(hue: CGFloat(i % 37) / 37, saturation: 0.5, brightness: 0.8, alpha: 0.4).setFill()
                    ctx.cgContext.fillEllipse(in: CGRect(x: i * 97 % w - 300, y: i * 61 % h - 300, width: 200 + i * 2, height: 200 + i * 2))
                }
            } else {
                let font = UIFont.monospacedSystemFont(ofSize: 18, weight: .regular)
                for row in 0..<(h / 24) {
                    String(repeating: "\(row) let value = try await fetch(path, retries: 3) ", count: w / 500 + 1)
                        .draw(at: CGPoint(x: 8, y: row * 24), withAttributes: [.font: font])
                }
            }
        }
    }

    /// The longest the main thread went without a turn while `work` ran.
    private func longestHold(_ work: () async -> Void) async -> Double {
        var last = CACurrentMediaTime(), worst = 0.0, done = false
        let beat = Task { @MainActor in
            while !done {
                try? await Task.sleep(for: .milliseconds(1))
                let now = CACurrentMediaTime()
                worst = max(worst, now - last)
                last = now
            }
        }
        await Task.yield()
        await work()
        done = true
        await beat.value
        return worst * 1000
    }

    func testTheMainThreadStaysFreeWhileAPictureIsPacked() async throws {
        let photo = try XCTUnwrap(picture(4032, 3024, photo: true).jpegData(compressionQuality: 0.95))
        let shot = picture(3456, 2234, photo: false)
        var was: [[Double]] = [[], []], now: [[Double]] = [[], []]
        for _ in 0..<5 {
            // As it was: a view's method, so all of it on the main thread.
            was[0].append(await longestHold {
                let image = UIImage(data: photo)!
                _ = image.jpegData(compressionQuality: 0.85)
                _ = image.preparingThumbnail(of: CGSize(width: 192, height: 192))
            })
            now[0].append(await longestHold { _ = await AgentPicture.photo(photo, png: false) })
            was[1].append(await longestHold {
                _ = shot.pngData()
                _ = shot.preparingThumbnail(of: CGSize(width: 192, height: 192))
            })
            now[1].append(await longestHold { _ = await AgentPicture.pasted(shot) })
        }
        for (i, name) in ["12 MP photo", "pasted Mac screenshot"].enumerated() {
            let before = was[i].sorted()[2], after = now[i].sorted()[2]
            print(String(format: "PACK %@: main thread held %.1f ms before, %.1f ms now", name, before, after))
            XCTAssertLessThan(after, before / 2, name)
        }
    }
}
