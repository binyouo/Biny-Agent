import XCTest
@testable import Biny

/// The remote desktop keyboard never opens or closes automatically when the
/// computer's focus moves — it is always controlled manually.
@MainActor
final class ScreenAutoKeyboardTests: XCTestCase {
    private func focus(_ live: ScreenLiveModel, editable: Bool, secure: Bool = false, after: String?) {
        var json: [String: JSONValue] = [
            "type": "focus",
            "editable": .bool(editable),
            "secure": .bool(secure),
        ]
        if let after { json["after"] = .string(after) }
        live.debugReceive(.object(json))
    }

    func testFocusNeverRaisesKeyboard() {
        let live = ScreenLiveModel(app: AppModel())
        focus(live, editable: true, after: "click")
        XCTAssertFalse(live.keyboardShown, "a click into a field must not raise the keyboard automatically")
        XCTAssertFalse(live.focusSecure)

        focus(live, editable: true, secure: true, after: "key")
        XCTAssertFalse(live.keyboardShown, "a key moving focus into a password field must not raise the keyboard")
        XCTAssertTrue(live.focusSecure, "focusSecure should still reflect a password field")

        focus(live, editable: true, after: nil)
        XCTAssertFalse(live.keyboardShown, "a focus poll must not raise the keyboard")
        XCTAssertFalse(live.focusSecure)
    }

    func testManualKeyboardStaysThroughFocusChanges() {
        let live = ScreenLiveModel(app: AppModel())
        live.toggleKeyboard()
        XCTAssertTrue(live.keyboardShown)

        focus(live, editable: false, after: nil)
        XCTAssertTrue(live.keyboardShown, "a focus poll must not dismiss a manually opened keyboard")
        focus(live, editable: false, after: "key")
        XCTAssertTrue(live.keyboardShown, "a key focus check must not dismiss a manually opened keyboard")
        focus(live, editable: false, after: "click")
        XCTAssertTrue(live.keyboardShown, "a click outside a field must not dismiss a manually opened keyboard")

        live.toggleKeyboard()
        XCTAssertFalse(live.keyboardShown)
        focus(live, editable: true, after: "click")
        XCTAssertFalse(live.keyboardShown, "clicking back into a field must not raise the keyboard")
    }
}
