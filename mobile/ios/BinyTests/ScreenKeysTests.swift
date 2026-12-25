import UIKit
import XCTest
@testable import Biny

final class ScreenKeysTests: XCTestCase {
    func testJoinOrdersModifiersOnce() {
        XCTAssertEqual(RemoteKeyMap.join("c", adding: [.ctrl]), "ctrl+c")
        XCTAssertEqual(RemoteKeyMap.join("shift+left", adding: [.cmd, .shift]), "cmd+shift+left")
        XCTAssertEqual(RemoteKeyMap.join("Enter", adding: []), "Enter")
    }

    func testTypedCharactersBecomeKeys() {
        XCTAssertEqual(RemoteKeyMap.combo(forCharacter: "c", adding: [.ctrl]), "ctrl+c")
        XCTAssertEqual(RemoteKeyMap.combo(forCharacter: "Z", adding: [.cmd]), "cmd+shift+z")
        XCTAssertEqual(RemoteKeyMap.combo(forCharacter: "?", adding: [.cmd]), "cmd+shift+/")
        XCTAssertEqual(RemoteKeyMap.combo(forCharacter: " ", adding: [.ctrl]), "ctrl+space")
        XCTAssertNil(RemoteKeyMap.combo(forCharacter: "中", adding: [.cmd]))
    }

    func testHardwareKeyNames() {
        XCTAssertEqual(RemoteKeyMap.name(for: .keyboardA), "a")
        XCTAssertEqual(RemoteKeyMap.name(for: .keyboardZ), "z")
        XCTAssertEqual(RemoteKeyMap.name(for: .keyboard1), "1")
        XCTAssertEqual(RemoteKeyMap.name(for: .keyboard0), "0")
        XCTAssertEqual(RemoteKeyMap.name(for: .keyboardF1), "f1")
        XCTAssertEqual(RemoteKeyMap.name(for: .keyboardF12), "f12")
        XCTAssertEqual(RemoteKeyMap.name(for: .keypad0), "0")
        XCTAssertEqual(RemoteKeyMap.name(for: .keyboardDeleteForward), "forwarddelete")
        XCTAssertEqual(RemoteKeyMap.name(for: .keyboardLeftArrow), "left")
        XCTAssertNil(RemoteKeyMap.name(for: .keyboardLeftGUI))
        XCTAssertNil(RemoteKeyMap.name(for: .keyboardCapsLock))
    }

    @MainActor
    func testCatcherPastesThisDevicesClipboard() {
        let view = HardwareKeyCatcher.CatcherView()
        var combos: [String] = []
        view.forwarder.onCombo = { combos.append($0) }
        XCTAssertTrue(view.canPerformAction(#selector(UIResponder.paste(_:)), withSender: nil))
        XCTAssertFalse(view.keyCommands?.contains { RemoteKeyMap.combo(for: $0) == "cmd+v" } ?? true)

        var pasted = 0
        view.onPaste = { pasted += 1; return true }
        view.paste(nil)
        XCTAssertEqual(pasted, 1)
        XCTAssertEqual(combos, [])

        // Nothing to paste here: the computer pastes its own clipboard.
        view.onPaste = { false }
        view.paste(nil)
        XCTAssertEqual(combos, ["cmd+v"])
    }

    func testKeyCommandsMapBack() {
        let up = UIKeyCommand(input: UIKeyCommand.inputUpArrow, modifierFlags: [.command, .shift], action: #selector(NSObject.description))
        XCTAssertEqual(RemoteKeyMap.combo(for: up), "cmd+shift+up")
        let all = RemoteKeyMap.keyCommands(action: #selector(NSObject.description), except: ["cmd+v"])
        XCTAssertFalse(all.contains { RemoteKeyMap.combo(for: $0) == "cmd+v" })
        XCTAssertTrue(all.contains { RemoteKeyMap.combo(for: $0) == "ctrl+c" })
        XCTAssertTrue(all.contains { RemoteKeyMap.combo(for: $0) == "cmd+\\" })
    }

    func testModifiersOnceThenLocked() {
        var m = ScreenModifiers()
        m.tap(.cmd)
        XCTAssertEqual(m.hold(.cmd), .once)
        m.tap(.shift)
        m.tap(.shift)
        XCTAssertEqual(m.hold(.shift), .locked)
        m.consume()
        XCTAssertNil(m.hold(.cmd))
        XCTAssertEqual(m.held, [.shift])
        m.tap(.shift)
        XCTAssertFalse(m.isActive)
    }
}
