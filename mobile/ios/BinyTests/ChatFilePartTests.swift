import XCTest
@testable import Biny

/// A file part that isn't a picture: which ones play as video, and the name
/// its card and the preview go by.
final class ChatFilePartTests: XCTestCase {
    private func part(_ filename: String?, _ type: String?, _ url: String = "http://localhost:23001/api/gallery/cache/inline-98fabcb7ba6c2dc7.mp4") -> Part {
        var o: [String: JSONValue] = ["type": "file", "url": .string(url)]
        if let filename { o["filename"] = .string(filename) }
        if let type { o["mediaType"] = .string(type) }
        return Part(.object(o))
    }

    func testVideoIsWhatThePhoneCanPlay() {
        XCTAssertTrue(ChatFilePart.isVideo(part("tw-2134565911415902528.mp4", "video/mp4")))
        XCTAssertTrue(ChatFilePart.isVideo(part("clip.mov", "video/quicktime")))
        XCTAssertTrue(ChatFilePart.isVideo(part(nil, nil)), "an .mp4 url with no type")
        XCTAssertFalse(ChatFilePart.isVideo(part("clip.webm", "video/webm")))
        XCTAssertFalse(ChatFilePart.isVideo(part("report.pdf", "application/pdf", "http://localhost:23001/api/gallery/cache/r.pdf")))
    }

    func testNameFallsBackToTheURLAndType() {
        XCTAssertEqual(ChatFilePart.name(part("tw-1.mp4", "video/mp4")), "tw-1.mp4")
        XCTAssertEqual(ChatFilePart.name(part(nil, "video/mp4")), "inline-98fabcb7ba6c2dc7.mp4")
        XCTAssertEqual(ChatFilePart.name(part("notes", "application/pdf")), "notes.pdf")
        // No name and no path: "File" (localized) with the type's extension.
        let unnamed = ChatFilePart.name(part(nil, "application/pdf", "data:application/pdf;base64,AAAA"))
        XCTAssertTrue(unnamed.hasSuffix(".pdf") && unnamed.count > 4, unnamed)
    }
}
