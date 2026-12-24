import ImageIO
import SwiftUI
import UIKit
import UniformTypeIdentifiers
import XCTest
@testable import Biny

@MainActor
final class ClipboardImagePasteTests: XCTestCase {
    private final class Box: ObservableObject {
        @Published var text = ""
        var pastedPayloads: [PastedImage] = []
        var pastedImages: [UIImage] = []
    }

    private struct ChatHost: View {
        @ObservedObject var box: Box
        var body: some View {
            ChatComposerField(
                text: $box.text,
                accessibilityLabel: "Message Biny",
                onPastePayloads: { box.pastedPayloads.append(contentsOf: $0) }
            )
        }
    }

    private struct AgentHost: View {
        @ObservedObject var box: Box
        var body: some View {
            AgentComposerField(
                text: $box.text,
                placeholder: "Message",
                onPasteImages: { box.pastedImages.append(contentsOf: $0) }
            )
        }
    }

    private func makeImage(width: Int = 40, height: Int = 30, color: UIColor = .systemBlue) -> UIImage {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        return UIGraphicsImageRenderer(size: CGSize(width: width, height: height), format: format).image { ctx in
            color.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
        }
    }

    private func encode(_ image: UIImage, as type: UTType) -> Data? {
        guard let cg = image.cgImage else { return nil }
        let out = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(out, type.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(dest, cg, nil)
        guard CGImageDestinationFinalize(dest) else { return nil }
        return out as Data
    }

    private func findTextView(in view: UIView) -> PastingTextView? {
        if let tv = view as? PastingTextView { return tv }
        for sub in view.subviews {
            if let tv = findTextView(in: sub) { return tv }
        }
        return nil
    }

    private func spin(_ seconds: TimeInterval = 0.2) {
        RunLoop.main.run(until: Date().addingTimeInterval(seconds))
    }

    func testPasteConfigurationAcceptsImagesAndPlainText() {
        let tv = PastingTextView()
        var received: [PastedImage] = []
        tv.onPastePayloads = { received.append(contentsOf: $0) }

        let types = Set(tv.pasteConfiguration?.acceptableTypeIdentifiers ?? [])
        XCTAssertTrue(types.contains(UTType.image.identifier))
        XCTAssertTrue(types.contains(UTType.png.identifier))
        XCTAssertTrue(types.contains(UTType.jpeg.identifier))
        XCTAssertTrue(types.contains(UTType.heic.identifier))
        XCTAssertTrue(types.contains(UTType.tiff.identifier))
        XCTAssertTrue(types.contains(UTType.gif.identifier))
        XCTAssertTrue(types.contains(UTType.plainText.identifier))
        XCTAssertTrue(received.isEmpty)
    }

    func testCanPerformActionAllowsPasteForImageOnlyClipboard() throws {
        let board = UIPasteboard.withUniqueName()
        defer { UIPasteboard.remove(withName: board.name) }

        let png = try XCTUnwrap(makeImage().pngData())
        board.setItems([[UTType.png.identifier: png]], options: [:])
        XCTAssertFalse(board.hasStrings)
        XCTAssertTrue(ClipboardImagePaste.pasteboardHasImages(board))

        let tv = PastingTextView()
        tv.pasteboard = board
        tv.onPastePayloads = { _ in }
        XCTAssertTrue(tv.canPerformAction(#selector(UIResponder.paste(_:)), withSender: nil))
    }

    func testPasteExtractsMultipleFormatsAndEncodesAttachmentJPEG() throws {
        let formats: [UTType] = [.png, .jpeg, .tiff, .gif, .heic]
        let source = makeImage(width: 2000, height: 1000)

        for format in formats {
            guard let encoded = encode(source, as: format) else {
                // HEIC encoding may not exist on all simulator runtimes.
                if format == .heic { continue }
                XCTFail("Failed to encode test image as \(format.identifier)")
                continue
            }

            let board = UIPasteboard.withUniqueName()
            defer { UIPasteboard.remove(withName: board.name) }
            board.setItems([[format.identifier: encoded]], options: [:])

            var pasted: [PastedImage] = []
            let tv = PastingTextView()
            tv.pasteboard = board
            tv.onPastePayloads = { pasted.append(contentsOf: $0) }
            tv.paste(nil)

            XCTAssertEqual(pasted.count, 1, "Expected 1 pasted image for \(format.identifier)")
            let jpeg = try XCTUnwrap(pasted.first?.attachmentJPEG(), "Expected valid attachment JPEG for \(format.identifier)")
            XCTAssertTrue(AttachmentImage.isDecodable(jpeg))
            let preview = try XCTUnwrap(UIImage(data: jpeg))
            XCTAssertEqual(Int((preview.size.width * preview.scale).rounded()), AttachmentImage.maxPixels)
            XCTAssertEqual(Int((preview.size.height * preview.scale).rounded()), AttachmentImage.maxPixels / 2)
            XCTAssertEqual(tv.text, "")
        }
    }

    func testPasteDeduplicatesMultiRepresentationItemAndSkipsCompanionText() throws {
        let board = UIPasteboard.withUniqueName()
        defer { UIPasteboard.remove(withName: board.name) }

        let img = makeImage(width: 64, height: 48)
        let png = try XCTUnwrap(encode(img, as: .png))
        let jpeg = try XCTUnwrap(encode(img, as: .jpeg))
        let tiff = try XCTUnwrap(encode(img, as: .tiff))
        board.setItems([[
            UTType.png.identifier: png,
            UTType.jpeg.identifier: jpeg,
            UTType.tiff.identifier: tiff,
            UTType.utf8PlainText.identifier: "Screenshot 2026-12-15.png",
        ]], options: [:])

        var pasted: [PastedImage] = []
        let tv = PastingTextView()
        tv.pasteboard = board
        tv.onPastePayloads = { pasted.append(contentsOf: $0) }
        tv.paste(nil)

        XCTAssertEqual(pasted.count, 1, "A single clipboard item with multiple image formats must attach once")
        XCTAssertEqual(tv.text, "", "Companion filename text must not be inserted into the field")
    }

    func testPasteExtractsMultipleItemsInOrder() throws {
        let board = UIPasteboard.withUniqueName()
        defer { UIPasteboard.remove(withName: board.name) }

        let first = try XCTUnwrap(makeImage(width: 50, height: 40, color: .red).pngData())
        let second = try XCTUnwrap(makeImage(width: 90, height: 60, color: .green).pngData())
        board.setItems([
            [UTType.png.identifier: first],
            [UTType.png.identifier: second],
        ], options: [:])

        let extracted = ClipboardImagePaste.extractImages(from: board)
        XCTAssertEqual(extracted.count, 2)
        let sizes = extracted.compactMap { $0.uiImage() }.map { (Int($0.size.width * $0.scale), Int($0.size.height * $0.scale)) }
        XCTAssertEqual(sizes.first?.0, 50)
        XCTAssertEqual(sizes.last?.0, 90)
    }

    func testPlainTextClipboardIsNotTreatedAsImage() {
        let board = UIPasteboard.withUniqueName()
        defer { UIPasteboard.remove(withName: board.name) }

        board.setItems([[UTType.utf8PlainText.identifier: "hello world"]], options: [:])
        XCTAssertFalse(ClipboardImagePaste.pasteboardHasImages(board))
        XCTAssertTrue(ClipboardImagePaste.extractImages(from: board).isEmpty)
    }

    func testCanPasteAndPasteItemProvidersDeliversImageWithoutInsertingText() throws {
        let png = try XCTUnwrap(makeImage(width: 80, height: 60).pngData())
        let provider = NSItemProvider()
        provider.registerDataRepresentation(forTypeIdentifier: UTType.png.identifier, visibility: .all) { completion in
            completion(png, nil)
            return nil
        }

        let tv = PastingTextView()
        let exp = expectation(description: "image itemProvider delivered")
        var pasted: [PastedImage] = []
        tv.onPastePayloads = { payloads in
            pasted.append(contentsOf: payloads)
            exp.fulfill()
        }

        XCTAssertTrue(tv.canPaste([provider]))
        tv.paste(itemProviders: [provider])
        wait(for: [exp], timeout: 3)

        XCTAssertEqual(pasted.count, 1)
        XCTAssertNotNil(pasted.first?.attachmentJPEG())
        XCTAssertEqual(tv.text, "")
    }

    func testPasteItemProvidersFallsThroughForPlainText() throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        let box = Box()
        window.rootViewController = UIHostingController(rootView: ChatHost(box: box))
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        spin(0.3)

        let tv = try XCTUnwrap(findTextView(in: window))
        XCTAssertEqual(tv.accessibilityIdentifier, "composerField")
        XCTAssertEqual(tv.autocorrectionType, .default)
        XCTAssertTrue(tv.becomeFirstResponder())
        spin(0.1)

        let textProvider = NSItemProvider(object: "pasted text" as NSString)
        XCTAssertFalse(ClipboardImagePaste.hasImage(textProvider))
        tv.paste(itemProviders: [textProvider])
        spin(0.4)

        XCTAssertTrue(box.pastedPayloads.isEmpty)
        XCTAssertEqual(tv.text, "pasted text")
        XCTAssertEqual(box.text, "pasted text")
    }

    func testTextPasteDelegateInterceptsImageAndPassesThroughText() throws {
        final class FakePasteItem: NSObject, UITextPasteItem {
            let itemProvider: NSItemProvider
            let localObject: Any? = nil
            let defaultAttributes: [NSAttributedString.Key: Any] = [:]
            var noResultCount = 0
            var defaultResultCount = 0

            init(provider: NSItemProvider) { self.itemProvider = provider }
            func setResult(string: String) {}
            func setResult(attributedString: NSAttributedString) {}
            func setResult(attachment: NSTextAttachment) {}
            func setNoResult() { noResultCount += 1 }
            func setDefaultResult() { defaultResultCount += 1 }
        }

        let tv = PastingTextView()
        let exp = expectation(description: "delegate image delivered")
        var pasted: [PastedImage] = []
        tv.onPastePayloads = {
            pasted.append(contentsOf: $0)
            exp.fulfill()
        }

        let imageItem = FakePasteItem(provider: NSItemProvider(object: makeImage(width: 32, height: 32)))
        tv.textPasteConfigurationSupporting(tv, transform: imageItem)
        wait(for: [exp], timeout: 3)
        XCTAssertEqual(imageItem.noResultCount, 1)
        XCTAssertEqual(imageItem.defaultResultCount, 0)
        XCTAssertEqual(pasted.count, 1)

        let textItem = FakePasteItem(provider: NSItemProvider(object: "hello" as NSString))
        tv.textPasteConfigurationSupporting(tv, transform: textItem)
        XCTAssertEqual(textItem.noResultCount, 0)
        XCTAssertEqual(textItem.defaultResultCount, 1)
        XCTAssertEqual(pasted.count, 1)
    }

    func testAgentComposerFieldReceivesItemProviderImages() throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        let box = Box()
        window.rootViewController = UIHostingController(rootView: AgentHost(box: box))
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        spin(0.3)

        let tv = try XCTUnwrap(findTextView(in: window))
        let exp = expectation(description: "agent image delivered")
        let provider = NSItemProvider(object: makeImage(width: 44, height: 22))
        XCTAssertTrue(tv.canPaste([provider]))
        tv.paste(itemProviders: [provider])

        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { exp.fulfill() }
        wait(for: [exp], timeout: 3)
        XCTAssertEqual(box.pastedImages.count, 1)
    }

    func testChatComposerFieldClearsUndoWhenTextClearedInCode() throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        let box = Box()
        window.rootViewController = UIHostingController(rootView: ChatHost(box: box))
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        spin(0.3)

        let tv = try XCTUnwrap(findTextView(in: window))
        XCTAssertTrue(tv.becomeFirstResponder())
        spin(0.1)
        tv.insertText("hello world")
        spin(0.1)
        XCTAssertEqual(box.text, "hello world")

        box.text = ""
        spin(0.2)
        XCTAssertEqual(tv.text, "")
        XCTAssertFalse(tv.undoManager?.canUndo ?? false)
    }
}
