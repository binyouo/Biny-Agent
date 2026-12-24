import SwiftUI
import UIKit
import XCTest
@testable import Biny

/// A reply's body text is the size of the message it answers. MarkdownUI's
/// Markdown view scales its theme's text size by Dynamic Type itself
/// (@ScaledMetric relative to .body), and the theme was handed a size that
/// had already been picked for the Text Size: so a reply was scaled twice,
/// 21 pt against the bubble's 19 at Large and 26 against 21 at Extra Large
/// (email, 2026-12-08: "about 25% larger").
///
/// Measured, not computed: the same words drawn as the user's bubble draws
/// them and as a reply, side by side at each size; their widths give the
/// point size the reply was drawn at.
@MainActor
final class ReplyTextSizeTests: XCTestCase {
    private final class Box { var bubble: CGSize = .zero; var reply: CGSize = .zero; var fixed: CGSize = .zero }

    private static let words = "Plain reply, no markdown"

    /// The bubble's (Font.body, as UserRow's .font(.message)), the reply's
    /// (MarkdownText), and `fixed` pt's widths, under `.dynamicTypeSize(size)`
    /// as TextSizeOverride sets it at the root.
    private func widths(at size: DynamicTypeSize, fixed: CGFloat = 17) throws -> Box {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let box = Box()
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 393, height: 852)
        window.rootViewController = UIHostingController(rootView: VStack(alignment: .leading, spacing: 20) {
            Text(Self.words).font(.message).fixedSize()
                .onGeometryChange(for: CGSize.self) { $0.size } action: { box.bubble = $0 }
            MarkdownText(text: Self.words).fixedSize()
                .onGeometryChange(for: CGSize.self) { $0.size } action: { box.reply = $0 }
            Text(Self.words).font(.system(size: fixed)).fixedSize()
                .onGeometryChange(for: CGSize.self) { $0.size } action: { box.fixed = $0 }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .padding(16)
        .dynamicTypeSize(size))
        window.makeKeyAndVisible()
        RunLoop.main.run(until: Date().addingTimeInterval(0.5))
        window.layoutIfNeeded()
        if let dir = ProcessInfo.processInfo.environment["REPLY_SHOT_DIR"] {
            let img = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }
            try? img.pngData()?.write(to: URL(fileURLWithPath: dir).appendingPathComponent("reply-size-\(size).png"))
        }
        window.isHidden = true
        return box
    }

    private func bodyPoints(_ size: DynamicTypeSize) -> CGFloat {
        UIFont.preferredFont(forTextStyle: .body, compatibleWith: UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(size))).pointSize
    }

    /// Settings → Text Size's steps (TextSize.dynamicType; Standard is the
    /// phone's own, .large by default): the reply is the bubble's size.
    func testReplyBodyIsTheBubblesSizeAtEveryTextSize() throws {
        for step in TextSize.allCases {
            let size = step.dynamicType ?? .large
            let w = try widths(at: size)
            XCTAssertGreaterThan(w.bubble.width, 50)
            let body = bodyPoints(size)
            let reply = body * w.reply.width / w.bubble.width
            print(String(format: "REPLYSIZE %@ (%@): bubble %.2f pt, reply %.2f pt (widths %.1f / %.1f)", step.rawValue, "\(size)", body, reply, w.bubble.width, w.reply.width))
            XCTAssertEqual(size.markdownBody, body, "\(step): the intended reply size is the body style's")
            XCTAssertEqual(reply, body, accuracy: 0.25, "\(step): a reply drawn at \(reply) pt beside a \(body) pt bubble")
        }
    }

    /// The phone's own Dynamic Type under Text Size Standard, every step up
    /// to .xxxLarge: 14/15/16/17/19/21/23 pt, the bubble's body style each
    /// time (the email's 21 → 26 was .xxLarge; .xxxLarge drew 23 → 31).
    func testReplyBodyIsTheBubblesSizeAtEverySystemSize() throws {
        for size in [DynamicTypeSize.xSmall, .small, .medium, .large, .xLarge, .xxLarge, .xxxLarge] {
            let w = try widths(at: size)
            let body = bodyPoints(size)
            let reply = body * w.reply.width / w.bubble.width
            print(String(format: "REPLYSIZE system %@: bubble %.2f pt, reply %.2f pt (widths %.1f / %.1f)", "\(size)", body, reply, w.bubble.width, w.reply.width))
            XCTAssertEqual(size.markdownBody, body, "\(size): the intended reply size is the body style's")
            XCTAssertEqual(reply, body, accuracy: 0.25, "\(size): a reply drawn at \(reply) pt beside a \(body) pt bubble")
        }
    }

    /// The accessibility sizes: a reply stops at 28 pt (DynamicTypeSize.
    /// markdownBody), where code and tables still fit a phone. It ran on to
    /// 28 × the Dynamic Type ratio: 54 pt at AX1, 87 at AX5.
    func testReplyBodyStopsAt28AtTheAccessibilitySizes() throws {
        for size in [DynamicTypeSize.accessibility1, .accessibility3, .accessibility5] {
            let w = try widths(at: size, fixed: 28)
            let reply = 28 * w.reply.width / w.fixed.width
            print(String(format: "REPLYSIZE %@: bubble %.2f pt, reply %.2f pt", "\(size)", bodyPoints(size), reply))
            XCTAssertEqual(reply, 28, accuracy: 0.25, "\(size)")
        }
    }

    /// Regression test (Discord: wandergis): TextSize resolves relative to the
    /// device's own Dynamic Type size so `small <= standard <= large <= xlarge`
    /// holds at every system setting — including `.xSmall` (14 pt), where
    /// Standard previously rendered smaller than Small (hardcoded 15 pt).
    func testTextSizeIsMonotonicAtEverySystemDynamicType() {
        for base in TextSize.scale {
            let small = TextSize.small.resolvedDynamicType(from: base)
            let standard = TextSize.standard.resolvedDynamicType(from: base)
            let large = TextSize.large.resolvedDynamicType(from: base)
            let xlarge = TextSize.xlarge.resolvedDynamicType(from: base)
            XCTAssertEqual(standard, base, "Standard must leave system size \(base) unchanged")
            XCTAssertLessThanOrEqual(bodyPoints(small), bodyPoints(standard), "Small must never exceed Standard at base \(base)")
            XCTAssertLessThanOrEqual(bodyPoints(standard), bodyPoints(large), "Standard must never exceed Large at base \(base)")
            XCTAssertLessThanOrEqual(bodyPoints(large), bodyPoints(xlarge), "Large must never exceed Extra Large at base \(base)")
        }
        // At iOS default `.large` (17 pt), steps remain 15, 17, 19, 21 pt.
        XCTAssertEqual(TextSize.small.resolvedDynamicType(from: .large), .small)
        XCTAssertEqual(TextSize.standard.resolvedDynamicType(from: .large), .large)
        XCTAssertEqual(TextSize.large.resolvedDynamicType(from: .large), .xLarge)
        XCTAssertEqual(TextSize.xlarge.resolvedDynamicType(from: .large), .xxLarge)
        // At iOS smallest `.xSmall` (14 pt), Small clamps to `.xSmall` (never > Standard) and Large steps up.
        XCTAssertEqual(TextSize.small.resolvedDynamicType(from: .xSmall), .xSmall)
        XCTAssertEqual(TextSize.large.resolvedDynamicType(from: .xSmall), .small)
        XCTAssertNil(TextSize.standard.resolvedContentSize(from: .extraSmall))
        XCTAssertEqual(TextSize.small.resolvedContentSize(from: .extraSmall), .extraSmall)
    }
}
