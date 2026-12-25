import SwiftUI
import UIKit
import XCTest
@testable import Biny

/// The Screen tab's field: keys go to the computer as they are typed,
/// and only text still being composed stays on the phone.
@MainActor
final class LiveTypingFieldTests: XCTestCase {
    private var typed: [String] = []
    private var keys: [String] = []

    private func make() -> (LiveTypingField.Field, LiveTypingField.Coordinator) {
        let view = LiveTypingField(focused: .constant(false), onType: { self.typed.append($0) }, onKey: { self.keys.append($0) })
        let coordinator = view.makeCoordinator()
        let field = LiveTypingField.Field()
        field.delegate = coordinator
        field.onEmptyDelete = { self.keys.append("Backspace") }
        return (field, coordinator)
    }

    func testTypedTextGoesOverAndTheFieldEmpties() {
        let (field, c) = make()
        field.text = "a"
        c.changed(field)
        field.text = "b"
        c.changed(field)
        XCTAssertEqual(typed, ["a", "b"])
        XCTAssertEqual(field.text, "")
    }

    func testComposingTextStaysUntilChosen() {
        let (field, c) = make()
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 320, height: 200))
        window.addSubview(field)
        window.makeKeyAndVisible()
        field.becomeFirstResponder()
        field.setMarkedText("ni", selectedRange: NSRange(location: 2, length: 0))
        c.changed(field)
        XCTAssertEqual(typed, [])
        field.setMarkedText("你", selectedRange: NSRange(location: 1, length: 0))
        field.unmarkText()
        c.changed(field)
        XCTAssertEqual(typed, ["你"])
        XCTAssertEqual(field.text, "")
    }

    func testDeleteOnEmptyIsBackspaceAndReturnIsEnter() {
        let (field, c) = make()
        field.deleteBackward()
        XCTAssertEqual(keys, ["Backspace"])
        XCTAssertFalse(c.textFieldShouldReturn(field))
        XCTAssertEqual(keys, ["Backspace", "Enter"])
    }
}
