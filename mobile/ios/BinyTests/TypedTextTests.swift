import SwiftUI
import UIKit
import XCTest
@testable import Biny

/// On a busy main thread an update of the page can still carry the text from
/// before the last keys. It must not take them out of the field
/// (postmortem/421).
@MainActor
final class TypedTextTests: XCTestCase {
    /// The page's text, and what an update shows of it while it is behind.
    private final class Page: ObservableObject {
        var text = ""
        var behind: String?
        var binding: Binding<String> {
            Binding(get: { self.behind ?? self.text }, set: { self.text = $0 })
        }
    }

    private enum Kind: CaseIterable { case chat, agent }

    private struct Host: View {
        let kind: Kind
        @ObservedObject var page: Page
        var body: some View {
            switch kind {
            case .chat: ChatComposerField(text: page.binding, accessibilityLabel: "Message Biny", onPastePayloads: { _ in })
            case .agent: AgentComposerField(text: page.binding, placeholder: "Message", onPasteImages: { _ in })
            }
        }
    }

    private func find<T: UIView>(_ v: UIView) -> T? { (v as? T) ?? v.subviews.lazy.compactMap { self.find($0) as T? }.first }

    private func spin(_ s: TimeInterval) { RunLoop.main.run(until: Date().addingTimeInterval(s)) }

    /// Until the main queue has done all it was given so far, and what that
    /// gave it: on a busy machine a fixed wait can end before it got to it.
    private func settle() {
        for _ in 0..<2 {
            let done = expectation(description: "the main queue got here")
            DispatchQueue.main.async { done.fulfill() }
            wait(for: [done], timeout: 30)
        }
    }

    /// Runs `body` with each composer's field, the cursor in it.
    private func inEachField(text: String = "", _ body: (Kind, Page, PastingTextView, (String?) -> Void) throws -> Void) throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        for kind in Kind.allCases {
            let page = Page()
            page.text = text
            let host = UIHostingController(rootView: Host(kind: kind, page: page))
            let window = UIWindow(windowScene: scene)
            window.rootViewController = host
            window.makeKeyAndVisible()
            defer { window.isHidden = true }
            spin(0.3)
            let field: PastingTextView = try XCTUnwrap(find(window))
            XCTAssertTrue(field.becomeFirstResponder())
            settle()
            /// One update of the page, with `behind` for its text.
            func update(_ behind: String?) {
                page.behind = behind
                page.objectWillChange.send()
                host.view.setNeedsLayout()
                host.view.layoutIfNeeded()
                page.behind = nil
            }
            try body(kind, page, field, update)
        }
    }

    func testAnUpdateFromBeforeTheKeysLeavesThem() throws {
        try inEachField(text: "draft") { kind, page, field, update in
            field.selectedRange = NSRange(location: 0, length: 0)
            field.insertText("a")
            field.insertText("b")
            update("draft")
            XCTAssertEqual(field.text, "abdraft", "\(kind)")
            XCTAssertEqual(field.selectedRange.location, 2, "\(kind): the caret stays where the typing is")
            // The next one has heard of the first key only.
            field.insertText("c")
            update("adraft")
            XCTAssertEqual(field.text, "abcdraft", "\(kind)")
            settle()
            XCTAssertEqual(field.text, "abcdraft", "\(kind)")
            XCTAssertEqual(page.text, "abcdraft", "\(kind)")
            XCTAssertEqual(field.selectedRange.location, 3, "\(kind)")
        }
    }

    func testACompositionOutlivesAnUpdateFromBeforeIt() throws {
        try inEachField { kind, page, field, update in
            field.setMarkedText("ni", selectedRange: NSRange(location: 2, length: 0))
            field.setMarkedText("nih", selectedRange: NSRange(location: 3, length: 0))
            update("ni")
            settle()
            XCTAssertEqual(field.text, "nih", "\(kind)")
            XCTAssertNotNil(field.markedTextRange, "\(kind): still composing")
        }
    }

    /// Cleared right after a key, before any update: a send. The text it
    /// goes back to is the one the field had before the key.
    func testATextClearedAfterTheLastKeyIsCleared() throws {
        try inEachField { kind, page, field, update in
            field.insertText("go")
            page.text = ""
            update(nil)
            settle()
            XCTAssertEqual(field.text, "", "\(kind)")
            XCTAssertEqual(page.text, "", "\(kind)")
        }
    }

    func testATextSetInCodeShowsInTheSameUpdate() throws {
        try inEachField { kind, page, field, update in
            field.insertText("go")
            update(nil)
            page.text = "/skills "
            update(nil)
            XCTAssertEqual(field.text, "/skills ", "\(kind)")
        }
    }

    /// Text put into the field makes the keyboard hand over the keys it
    /// holds, in the middle of the update. A binding doesn't take what is
    /// written to it then.
    func testAKeyTypedDuringAnUpdateReachesTheBinding() {
        var bound = "", updating = true, shown = ""
        let text = TypedText(binding: { Binding(get: { bound }, set: { if !updating { bound = $0 } }) },
                             shown: { shown }, write: { new, _ in shown = new })
        shown = "a"
        text.type("a")
        XCTAssertEqual(bound, "")
        updating = false
        settle()
        XCTAssertEqual(bound, "a")
        XCTAssertEqual(shown, "a")
    }
}
