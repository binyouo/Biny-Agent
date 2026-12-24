import SwiftUI
import UIKit
import XCTest
@testable import Biny

/// TestFlight crash (iPad, 1.68): Undo on the keyboard's shortcut bar after
/// the agent composer's text was set in code (cleared after send) replaced a
/// range past the end of the text and aborted in NSTextStorage.
@MainActor
final class AgentComposerUndoTests: XCTestCase {
    private final class Box: ObservableObject { @Published var text = "" }

    private struct Host: View {
        @ObservedObject var box: Box
        var body: some View { AgentComposerField(text: $box.text, placeholder: "Message", onPasteImages: { _ in }) }
    }

    private func textView(_ v: UIView) -> PastingTextView? {
        (v as? PastingTextView) ?? v.subviews.lazy.compactMap(textView).first
    }

    private func spin(_ s: TimeInterval = 0.3) { RunLoop.main.run(until: Date().addingTimeInterval(s)) }

    func testUndoAfterTheTextIsSetInCodeDoesNotCrash() throws {
        let box = Box()
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: Host(box: box))
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        spin()
        let tv = try XCTUnwrap(textView(window))
        XCTAssertTrue(tv.becomeFirstResponder())
        spin()
        for word in ["hello ", "there ", "friend"] {
            tv.insertText(word)
            spin(0.1)
        }
        XCTAssertEqual(box.text, "hello there friend")

        box.text = "" // sent
        spin()
        XCTAssertEqual(tv.text, "")
        XCTAssertFalse(tv.undoManager?.canUndo ?? false, "typing undo outlived the text it edits")
        while tv.undoManager?.canUndo == true { tv.undoManager?.undo() } // aborted here before the fix
        spin()

        tv.insertText("again")
        spin(0.1)
        XCTAssertEqual(box.text, "again")
        XCTAssertTrue(tv.undoManager?.canUndo ?? false, "typing after a send is undoable as usual")
    }
}
