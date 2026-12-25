import UIKit
import UniformTypeIdentifiers
import XCTest
@testable import Biny

/// A file copied from the share sheet (Discord: deentu, a .docx) shows
/// Paste File in the composer's + menu; copied text does not.
@MainActor
final class PasteFileTests: XCTestCase {
    func testCopiedDocumentCountsAsAFile() async throws {
        let docx = "org.openxmlformats.wordprocessingml.document"
        UIPasteboard.general.setData(Data("PK\u{3}\u{4}fake".utf8), forPasteboardType: docx)
        XCTAssertTrue(ComposerView.pasteboardHasFiles)
        let providers = UIPasteboard.general.itemProviders.filter { $0.registeredTypeIdentifiers.contains(where: ComposerView.isFileType) }
        XCTAssertEqual(providers.count, 1)
        let data: Data? = await withCheckedContinuation { c in
            _ = providers[0].loadFileRepresentation(forTypeIdentifier: UTType.item.identifier) { url, _ in
                c.resume(returning: url.flatMap { try? Data(contentsOf: $0) })
            }
        }
        XCTAssertEqual(data, Data("PK\u{3}\u{4}fake".utf8))
    }

    /// WeChat's Copy puts the file's name next to the PDF; the PDF is what gets attached.
    func testWeChatFilePicksTheDocumentNotItsName() async throws {
        let pdf = Data("%PDF-1.4 fake".utf8)
        UIPasteboard.general.items = [["public.utf8-plain-text": "电费汇总.pdf", "com.adobe.pdf": pdf]]
        XCTAssertTrue(ComposerView.pasteboardHasFiles)
        let files = ComposerView.fileTypes(UIPasteboard.general.itemProviders)
        XCTAssertEqual(files.map(\.1), ["com.adobe.pdf"])
        let data: Data? = await withCheckedContinuation { c in
            _ = files[0].0.loadFileRepresentation(forTypeIdentifier: files[0].1) { url, _ in
                c.resume(returning: url.flatMap { try? Data(contentsOf: $0) })
            }
        }
        XCTAssertEqual(data, pdf)
    }

    func testCopiedTextIsNotAFile() {
        UIPasteboard.general.string = "hello"
        XCTAssertFalse(ComposerView.pasteboardHasFiles)
        UIPasteboard.general.items = [["public.html": "<b>x</b>", "public.utf8-plain-text": "x"]]
        XCTAssertFalse(ComposerView.pasteboardHasFiles)
        XCTAssertFalse(ComposerView.isFileType("com.apple.uikit.attributedstring"))
        XCTAssertFalse(ComposerView.isFileType("com.apple.flat-rtfd"))
        XCTAssertFalse(ComposerView.isFileType("com.apple.webarchive"))
        XCTAssertTrue(ComposerView.isFileType("com.adobe.pdf"))
    }
}
