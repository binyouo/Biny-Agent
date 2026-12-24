import ImageIO
import UIKit
import XCTest
@testable import Biny

/// The full-screen viewer holds what its pages show: a picture swiped past
/// is let go, and the open one is decoded whole only while it is zoomed.
final class ViewerPagesTests: XCTestCase {
    // A 6.3" iPhone at 3x.
    let page = CGSize(width: 1206, height: 2622)

    private func png(_ w: Int, _ h: Int) -> Data {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        return UIGraphicsImageRenderer(size: CGSize(width: w, height: h), format: format).pngData { ctx in
            UIColor.white.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
            UIColor.black.setFill()
            for x in stride(from: 0, to: w, by: 40) { ctx.fill(CGRect(x: x, y: 0, width: 12, height: h)) }
        }
    }

    func testAPageHoldsThePixelsItShows() {
        // A Mac screenshot across the page.
        XCTAssertEqual(ImageCache.pagePixels(w: 3456, h: 2234, box: page, zoom: 1), 1206)
        // On its side the page's height decides.
        XCTAssertEqual(ImageCache.pagePixels(w: 3456, h: 2234, box: CGSize(width: 2622, height: 1206), zoom: 1), 1866)
        // Never more than was sent.
        XCTAssertEqual(ImageCache.pagePixels(w: 600, h: 400, box: page, zoom: 1), 600)
        XCTAssertEqual(ImageCache.pagePixels(w: 3456, h: 2234, box: page, zoom: 4), 3456)
    }

    func testALongPictureZoomsWithoutAllOfIt() {
        // 100 MB whole; at full zoom the page can show a quarter of that.
        XCTAssertEqual(ImageCache.pagePixels(w: 1290, h: 20000, box: page, zoom: 4), 10488)
        // A 48 MP photo keeps every pixel, a scan past it is held to the limit.
        let iPad = CGSize(width: 2064, height: 2752)
        XCTAssertEqual(ImageCache.pagePixels(w: 8064, h: 6048, box: iPad, zoom: 4), 8064)
        let long = Double(ImageCache.pagePixels(w: 12000, h: 9000, box: iPad, zoom: 8))
        XCTAssertLessThanOrEqual(long * long * 0.75, Double(ImageCache.pagePixelLimit) * 1.01)
    }

    func testTheDecodeAndTheShrunkCopyFitThePage() throws {
        let data = png(3456, 2234)
        let decoded = try XCTUnwrap(ImageCache.decode(data, box: page, zoom: 1)?.cgImage)
        XCTAssertEqual(decoded.width, 1206)
        XCTAssertEqual(try XCTUnwrap(ImageCache.decode(data, box: page, zoom: 4)?.cgImage).width, 3456)
        let chat = try XCTUnwrap(ImageCache.decode(data, maxPixels: 1600)?.cgImage)
        let small = try XCTUnwrap(ImageCache.shrink(chat, long: 1206)?.cgImage)
        XCTAssertEqual(small.width, 1206)
        XCTAssertEqual(small.height, decoded.height, accuracy: 1)
    }

    @MainActor func testTheChatsCopyServesThePageWithoutTheMac() async throws {
        let chat = try XCTUnwrap(ImageCache.decode(png(3456, 2234), maxPixels: 1600))
        // No connection: the copy at hand still becomes the page's picture.
        let made = await ImageCache.pageImage(box: page, have: chat, bytes: { nil })
        XCTAssertEqual(made?.cgImage?.width, 1206)
        // It can't stand in for a zoom.
        let zoomed = await ImageCache.pageImage(box: page, zoom: 4, have: chat, bytes: { nil })
        XCTAssertNil(zoomed)
    }

    func testAPictureTakenUprightFitsByItsUprightSize() throws {
        // Stored 4032 x 3024 with "rotate" in its header: shown 3024 x 4032.
        let out = NSMutableData()
        let source = try XCTUnwrap(CGImageSourceCreateWithData(png(4032, 3024) as CFData, nil))
        let to = try XCTUnwrap(CGImageDestinationCreateWithData(out, "public.jpeg" as CFString, 1, nil))
        CGImageDestinationAddImageFromSource(to, source, 0, [kCGImagePropertyOrientation: 6] as CFDictionary)
        XCTAssertTrue(CGImageDestinationFinalize(to))
        let shown = try XCTUnwrap(ImageCache.decode(out as Data, box: page, zoom: 1)?.cgImage)
        XCTAssertEqual(shown.width, 1206, accuracy: 1)
        XCTAssertEqual(shown.height, 1608, accuracy: 1)
    }

    @MainActor func testPhotosGetsTheBytesAsSent() async throws {
        let sent = png(300, 200)
        let shown = try XCTUnwrap(ImageCache.decode(sent, maxPixels: 100))
        let saved = await PictureFile.forLibrary(sent: sent, shown: shown)
        XCTAssertEqual(saved, sent)
        // Nothing to fetch it with: the copy on screen, as a PNG.
        let fallback = await PictureFile.forLibrary(sent: nil, shown: shown)
        XCTAssertEqual(PictureFile.type(of: try XCTUnwrap(fallback)), "public.png")
    }

    /// A file on the Mac is read from there each time it is asked for: the
    /// page, a zoom and saving it share one read.
    @MainActor func testAPictureIsFetchedOnceForThePageAndItsZoom() async throws {
        let mac = Mac(png(300, 200))
        let api = BinyAPI(backend: mac, scope: "test-\(UUID().uuidString)")
        let bytes = PageBytes()
        let url = "/Users/someone/chart.png"
        async let first = bytes.of(url, api: api), second = bytes.of(url, api: api)
        let (a, b) = await (first, second)
        XCTAssertEqual(a, mac.picture)
        XCTAssertEqual(b, mac.picture)
        _ = await bytes.of(url, api: api)
        XCTAssertEqual(mac.reads, 1)
        // Two pages on, it is let go of; back again, read again.
        bytes.keep(["/Users/someone/other.png"])
        _ = await bytes.of(url, api: api)
        XCTAssertEqual(mac.reads, 2)
    }

    @MainActor func testAFetchThatFailedIsTriedAgain() async throws {
        let mac = Mac(png(30, 20))
        mac.away = true
        let api = BinyAPI(backend: mac, scope: "test-\(UUID().uuidString)")
        let bytes = PageBytes()
        let missed = await bytes.of("/Users/someone/chart.png", api: api)
        XCTAssertNil(missed)
        mac.away = false
        let got = await bytes.of("/Users/someone/chart.png", api: api)
        XCTAssertEqual(got, mac.picture)
    }

    private final class Mac: Backend, @unchecked Sendable {
        let picture: Data
        var reads = 0
        var away = false
        init(_ picture: Data) { self.picture = picture }
        var displayName: String { "test" }
        var isEncrypted: Bool { false }
        func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
            if away { throw URLError(.notConnectedToInternet) }
            reads += 1
            return HTTPResponse(status: 200, headers: [:], body: picture)
        }
        func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) {
            throw URLError(.unsupportedURL)
        }
        func socket(path: String) async throws -> any BackendSocket { throw URLError(.unsupportedURL) }
        func shutdown() async {}
    }
}
