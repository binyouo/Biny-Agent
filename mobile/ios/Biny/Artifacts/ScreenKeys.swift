// Keys for the computer, the way a remote-desktop app does them: a
// hardware keyboard on the iPad is the computer's keyboard (every key,
// shortcut and held-down repeat goes over, and the computer's own input
// method composes), and the software keyboard gets ⌘ ⌃ ⌥ ⇧ that stay held
// for the next key, plus the keys it lacks (F1–F12, Home/End, ⌦) and the
// common shortcuts one tap away.

import GameController
import SwiftUI
import UIKit

// MARK: - Modifiers

enum ScreenModifier: String, CaseIterable, Identifiable {
    case cmd, ctrl, opt, shift

    var id: String { rawValue }

    var glyph: String {
        switch self {
        case .cmd: "⌘"
        case .ctrl: "⌃"
        case .opt: "⌥"
        case .shift: "⇧"
        }
    }

    var name: String {
        switch self {
        case .cmd: "Command"
        case .ctrl: "Control"
        case .opt: "Option"
        case .shift: "Shift"
        }
    }
}

/// Modifiers held from the keyboard bar. One tap holds a modifier for the
/// next key; a second tap locks it until tapped again.
struct ScreenModifiers: Equatable {
    enum Hold { case once, locked }

    private(set) var state: [ScreenModifier: Hold] = [:]

    var isActive: Bool { !state.isEmpty }
    var held: Set<ScreenModifier> { Set(state.keys) }

    func hold(_ m: ScreenModifier) -> Hold? { state[m] }

    mutating func tap(_ m: ScreenModifier) {
        switch state[m] {
        case nil: state[m] = .once
        case .once: state[m] = .locked
        case .locked: state[m] = nil
        }
    }

    /// A key went over: one-shot modifiers let go, locked ones stay.
    mutating func consume() {
        state = state.filter { $0.value == .locked }
    }

    mutating func clear() { state = [:] }
}

// MARK: - Key names

/// The helper's key spelling ("cmd+shift+left", "f5", "a") — what
/// `RemoteControl.key` on the Mac and `xdotoolKey` on Linux parse.
enum RemoteKeyMap {
    /// Modifiers in a fixed order so the same combo is spelled one way.
    static let order: [ScreenModifier] = [.cmd, .ctrl, .opt, .shift]

    static func join(_ name: String, adding mods: Set<ScreenModifier>) -> String {
        guard !mods.isEmpty else { return name }
        let parts = name.split(separator: "+").map(String.init)
        guard let key = parts.last else { return name }
        let existing = parts.dropLast().map { $0.lowercased() }
        let hasSuper = existing.contains { $0 == "super" || $0 == "win" || $0 == "logo" }
        var all = Set(existing.compactMap(modifier(named:)))
        all.formUnion(mods)
        if hasSuper && !mods.contains(.cmd) { all.remove(.cmd) }
        var out: [String] = []
        if hasSuper { out.append("super") }
        out.append(contentsOf: order.filter(all.contains).map(\.rawValue))
        out.append(key)
        return out.joined(separator: "+")
    }

    private static func modifier(named s: String) -> ScreenModifier? {
        switch s.lowercased() {
        case "cmd", "command", "meta", "super": .cmd
        case "ctrl", "control": .ctrl
        case "opt", "option", "alt": .opt
        case "shift": .shift
        default: nil
        }
    }

    /// Unshifted keys of a US layout, and the shifted character on each.
    private static let shifted: [Character: Character] = [
        "!": "1", "@": "2", "#": "3", "$": "4", "%": "5", "^": "6", "&": "7", "*": "8", "(": "9", ")": "0",
        "_": "-", "+": "=", "{": "[", "}": "]", "|": "\\", ":": ";", "\"": "'", "~": "`",
        "<": ",", ">": ".", "?": "/",
    ]
    private static let plain = Set("abcdefghijklmnopqrstuvwxyz0123456789-=[]\\;',./`")

    /// A typed character as a key press with `mods` held, or nil for a
    /// character no key makes (CJK, emoji): that one is typed as text.
    static func combo(forCharacter ch: Character, adding mods: Set<ScreenModifier>) -> String? {
        var mods = mods
        let key: String
        switch ch {
        case " ": key = "space"
        case "\n", "\r": key = "Enter"
        case "\t": key = "Tab"
        default:
            if plain.contains(ch) {
                key = String(ch)
            } else if ch.isUppercase, ch.isASCII, let lower = ch.lowercased().first, plain.contains(lower) {
                key = String(lower)
                mods.insert(.shift)
            } else if let base = shifted[ch] {
                key = String(base)
                mods.insert(.shift)
            } else {
                return nil
            }
        }
        return join(key, adding: mods)
    }

    /// A hardware key as a combo, or nil for one that has no meaning on
    /// its own (a bare modifier, Caps Lock, Globe).
    static func combo(for key: UIKey) -> String? {
        guard let name = name(for: key.keyCode) else { return nil }
        var mods = Set<ScreenModifier>()
        let f = key.modifierFlags
        if f.contains(.command) { mods.insert(.cmd) }
        if f.contains(.control) { mods.insert(.ctrl) }
        if f.contains(.alternate) { mods.insert(.opt) }
        if f.contains(.shift) { mods.insert(.shift) }
        // Caps Lock on the iPad's keyboard: letters come out capital.
        if f.contains(.alphaShift), name.count == 1, name.first?.isLetter == true { mods.insert(.shift) }
        return substitute(join(name, adding: mods))
    }

    static func name(for code: UIKeyboardHIDUsage) -> String? {
        let raw = code.rawValue
        // a…z
        if raw >= UIKeyboardHIDUsage.keyboardA.rawValue, raw <= UIKeyboardHIDUsage.keyboardZ.rawValue {
            return String(UnicodeScalar(UInt8(97 + raw - UIKeyboardHIDUsage.keyboardA.rawValue)))
        }
        // 1…9, 0
        if raw >= UIKeyboardHIDUsage.keyboard1.rawValue, raw <= UIKeyboardHIDUsage.keyboard0.rawValue {
            let i = raw - UIKeyboardHIDUsage.keyboard1.rawValue
            return i == 9 ? "0" : String(i + 1)
        }
        // F1…F12
        if raw >= UIKeyboardHIDUsage.keyboardF1.rawValue, raw <= UIKeyboardHIDUsage.keyboardF12.rawValue {
            return "f\(raw - UIKeyboardHIDUsage.keyboardF1.rawValue + 1)"
        }
        // F13…F15
        if raw >= UIKeyboardHIDUsage.keyboardF13.rawValue, raw <= UIKeyboardHIDUsage.keyboardF15.rawValue {
            return "f\(raw - UIKeyboardHIDUsage.keyboardF13.rawValue + 13)"
        }
        // Keypad 1…9, 0
        if raw >= UIKeyboardHIDUsage.keypad1.rawValue, raw <= UIKeyboardHIDUsage.keypad0.rawValue {
            let i = raw - UIKeyboardHIDUsage.keypad1.rawValue
            return i == 9 ? "0" : String(i + 1)
        }
        switch code {
        case .keyboardReturnOrEnter, .keypadEnter, .keyboardReturn: return "Enter"
        case .keyboardEscape: return "Escape"
        case .keyboardDeleteOrBackspace: return "Backspace"
        case .keyboardDeleteForward: return "forwarddelete"
        case .keyboardTab: return "Tab"
        case .keyboardSpacebar: return "space"
        case .keyboardHyphen, .keypadHyphen: return "-"
        case .keyboardEqualSign, .keypadEqualSign: return "="
        case .keyboardOpenBracket: return "["
        case .keyboardCloseBracket: return "]"
        case .keyboardBackslash, .keyboardNonUSPound: return "\\"
        case .keyboardSemicolon: return ";"
        case .keyboardQuote: return "'"
        case .keyboardGraveAccentAndTilde, .keyboardNonUSBackslash: return "`"
        case .keyboardComma, .keypadComma: return ","
        case .keyboardPeriod, .keypadPeriod: return "."
        case .keyboardSlash, .keypadSlash: return "/"
        case .keypadAsterisk: return "shift+8"
        case .keypadPlus: return "shift+="
        case .keyboardHome: return "home"
        case .keyboardEnd: return "end"
        case .keyboardPageUp: return "pageup"
        case .keyboardPageDown: return "pagedown"
        case .keyboardUpArrow: return "up"
        case .keyboardDownArrow: return "down"
        case .keyboardLeftArrow: return "left"
        case .keyboardRightArrow: return "right"
        default: return nil
        }
    }
}

// MARK: - Hardware keyboard

extension RemoteKeyMap {
    private static let commandInputs: [String] =
        "abcdefghijklmnopqrstuvwxyz0123456789-=[]\\;',./`".map(String.init) + [
            UIKeyCommand.inputUpArrow, UIKeyCommand.inputDownArrow, UIKeyCommand.inputLeftArrow,
            UIKeyCommand.inputRightArrow, UIKeyCommand.inputEscape, "\t", "\r", "\u{8}", " ",
        ]

    private static let commandModifiers: [UIKeyModifierFlags] = [
        .command, [.command, .shift], [.command, .alternate], [.command, .control],
        [.command, .shift, .alternate], [.command, .shift, .control],
        .control, [.control, .shift], [.control, .alternate],
    ]

    /// ⌘ and ⌃ shortcuts claimed ahead of the app's menus and the system's
    /// own (iPadOS keeps a few, like ⌘Tab and ⌘Space, whatever is asked).
    /// `except` leaves a shortcut to UIKit (⌘V in the typing field).
    static func keyCommands(action: Selector, except: Set<String> = []) -> [UIKeyCommand] {
        var out: [UIKeyCommand] = []
        for flags in commandModifiers {
            for input in commandInputs {
                let command = UIKeyCommand(input: input, modifierFlags: flags, action: action)
                if let combo = combo(for: command), except.contains(combo) { continue }
                command.wantsPriorityOverSystemBehavior = true
                out.append(command)
            }
        }
        // The stand-ins, titled so the iPad's hold-⌘ sheet shows them.
        let titled: [(String, UIKeyModifierFlags)] = [("\t", .alternate), ("\t", [.alternate, .shift]), (" ", [.command, .control])]
        for ((input, flags), sub) in zip(titled, substitutes) {
            if let i = out.firstIndex(where: { $0.input == input && $0.modifierFlags == flags }) { out.remove(at: i) }
            let command = UIKeyCommand(title: sub.title, action: action, input: input, modifierFlags: flags)
            command.wantsPriorityOverSystemBehavior = true
            out.append(command)
        }
        return out
    }

    /// ⌘V alone: the paste that brings this device's clipboard over.
    static func isPaste(_ key: UIKey?) -> Bool {
        guard let key else { return false }
        return key.keyCode == .keyboardV && key.modifierFlags.intersection([.command, .control, .alternate, .shift]) == .command
    }

    static func combo(for command: UIKeyCommand) -> String? {
        guard let input = command.input else { return nil }
        let name: String
        switch input {
        case UIKeyCommand.inputUpArrow: name = "up"
        case UIKeyCommand.inputDownArrow: name = "down"
        case UIKeyCommand.inputLeftArrow: name = "left"
        case UIKeyCommand.inputRightArrow: name = "right"
        case UIKeyCommand.inputEscape: name = "Escape"
        case "\t": name = "Tab"
        case "\r": name = "Enter"
        case "\u{8}": name = "Backspace"
        case " ": name = "space"
        default: name = input.lowercased()
        }
        var mods = Set<ScreenModifier>()
        let f = command.modifierFlags
        if f.contains(.command) { mods.insert(.cmd) }
        if f.contains(.control) { mods.insert(.ctrl) }
        if f.contains(.alternate) { mods.insert(.opt) }
        if f.contains(.shift) { mods.insert(.shift) }
        return substitute(join(name, adding: mods))
    }

    /// Shortcuts iPadOS keeps for itself whatever an app asks (⌘Tab is its
    /// app switcher, ⌘Space its search), sent from a neighbour the Mac
    /// rarely needs. Holding ⌘ on the iPad lists them.
    static let substitutes: [(from: String, to: String, title: String)] = [
        ("opt+Tab", "cmd+Tab", "Mac ⌘Tab (switch apps)"),
        ("opt+shift+Tab", "cmd+shift+Tab", "Mac ⌘⇧Tab"),
        ("cmd+ctrl+space", "cmd+space", "Mac ⌘Space (Spotlight)"),
    ]

    static func substitute(_ combo: String) -> String {
        substitutes.first { $0.from == combo }?.to ?? combo
    }
}

/// Sends hardware key presses to the computer, repeating a held key the
/// way the computer's own keyboard would.
@MainActor
final class RemoteKeyForwarder {
    var onCombo: ((String) -> Void)?
    var onRepeat: ((String) -> Void)?

    private var held: [UIKeyboardHIDUsage: Timer] = [:]

    /// The presses this took; the rest go on to UIKit.
    func began(_ presses: Set<UIPress>) -> Set<UIPress> {
        var taken = Set<UIPress>()
        for press in presses {
            guard let key = press.key, let combo = RemoteKeyMap.combo(for: key) else { continue }
            taken.insert(press)
            onCombo?(combo)
            startRepeat(key.keyCode, combo: combo)
        }
        return taken
    }

    func ended(_ presses: Set<UIPress>) {
        for press in presses {
            if let code = press.key?.keyCode { stopRepeat(code) }
        }
    }

    func stopAll() {
        held.values.forEach { $0.invalidate() }
        held = [:]
    }

    private func startRepeat(_ code: UIKeyboardHIDUsage, combo: String) {
        stopRepeat(code)
        // Shortcuts with ⌘ do not repeat on a Mac either (⌘Z held is one undo).
        guard !combo.hasPrefix("cmd+") else { return }
        let timer = Timer(timeInterval: 0.45, repeats: false) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self, self.held[code] != nil else { return }
                let rep = Timer(timeInterval: 0.05, repeats: true) { [weak self] _ in
                    MainActor.assumeIsolated { self?.onRepeat?(combo) }
                }
                RunLoop.main.add(rep, forMode: .common)
                self.held[code] = rep
            }
        }
        RunLoop.main.add(timer, forMode: .common)
        held[code] = timer
    }

    private func stopRepeat(_ code: UIKeyboardHIDUsage) {
        held.removeValue(forKey: code)?.invalidate()
    }
}

/// Takes the hardware keyboard while the computer's screen is up and the
/// typing field is not: a key pressed anywhere goes to the computer, not
/// to the phone. Invisible, and only first responder with a keyboard
/// attached, so it never brings up the software keyboard.
struct HardwareKeyCatcher: UIViewRepresentable {
    let live: ScreenLiveModel

    func makeUIView(context: Context) -> CatcherView {
        let view = CatcherView()
        view.isUserInteractionEnabled = false
        return view
    }

    func updateUIView(_ view: CatcherView, context: Context) {
        view.forwarder.onCombo = { live.key($0) }
        view.forwarder.onRepeat = { live.rawKey($0) }
        view.onPaste = { live.pastePhoneClipboard() }
    }

    static func dismantleUIView(_ view: CatcherView, coordinator: ()) {
        view.forwarder.stopAll()
        if view.isFirstResponder { view.resignFirstResponder() }
    }

    final class CatcherView: UIView {
        let forwarder = RemoteKeyForwarder()
        /// ⌘V: this device's clipboard, put on the computer's and pasted
        /// there; false when it holds no text.
        var onPaste: (() -> Bool)?
        private var observers: [NSObjectProtocol] = []

        override var canBecomeFirstResponder: Bool { true }

        // ⌘V is left to UIKit, whose Paste reads the clipboard without
        // asking (a read from a key command would show the paste prompt).
        private static let commands = RemoteKeyMap.keyCommands(action: #selector(remoteKeyCommand(_:)), except: ["cmd+v"])
        override var keyCommands: [UIKeyCommand]? { Self.commands }

        override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
            action == #selector(paste(_:)) || super.canPerformAction(action, withSender: sender)
        }

        /// A ⌘V press UIKit has not yet turned into Paste.
        private var pastePending = false

        /// No text here (an image, nothing): the computer pastes its own.
        override func paste(_ sender: Any?) {
            pastePending = false
            if onPaste?() != true { forwarder.onCombo?("cmd+v") }
        }

        @objc func remoteKeyCommand(_ command: UIKeyCommand) {
            if let combo = RemoteKeyMap.combo(for: command) { forwarder.onCombo?(combo) }
        }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            observers.forEach(NotificationCenter.default.removeObserver)
            observers = []
            guard window != nil else { return }
            let center = NotificationCenter.default
            observers.append(center.addObserver(forName: .GCKeyboardDidConnect, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.claim() }
            })
            // The typing field let go (Done, a tap on the picture): the
            // keyboard comes back here.
            observers.append(center.addObserver(forName: UITextField.textDidEndEditingNotification, object: nil, queue: .main) { [weak self] note in
                guard note.object is LiveTypingField.Field else { return }
                DispatchQueue.main.async { self?.claim() }
            })
            DispatchQueue.main.async { [weak self] in self?.claim() }
        }

        private func claim() {
            guard window != nil, GCKeyboard.coalesced != nil, !isFirstResponder else { return }
            // Not from under a sheet (the window picker): its list owns focus.
            var r: UIResponder? = next
            while let cur = r, !(cur is UIViewController) { r = cur.next }
            if (r as? UIViewController)?.presentedViewController != nil { return }
            // Never pull focus from a field someone is typing in.
            if let focused = window?.firstResponderView, focused !== self, focused is UITextInput { return }
            becomeFirstResponder()
        }

        override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
            let paste = presses.filter { RemoteKeyMap.isPaste($0.key) }
            if !paste.isEmpty { pastePending = true }
            let rest = presses.subtracting(forwarder.began(presses.subtracting(paste)))
            if !rest.isEmpty { super.pressesBegan(rest, with: event) }
        }

        override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
            forwarder.ended(presses)
            super.pressesEnded(presses, with: event)
            // No Paste in the menus to take ⌘V: paste all the same.
            if pastePending, presses.contains(where: { $0.key?.keyCode == .keyboardV }) { paste(nil) }
        }

        override func pressesCancelled(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
            pastePending = false
            forwarder.ended(presses)
            super.pressesCancelled(presses, with: event)
        }
    }
}

private extension UIView {
    /// The first responder in this view's subtree.
    var firstResponderView: UIView? {
        if isFirstResponder { return self }
        for sub in subviews {
            if let r = sub.firstResponderView { return r }
        }
        return nil
    }
}

// MARK: - More keys

/// What the ⋯ key opens above the bar: the keys a phone keyboard has no
/// room for, and the computer's everyday shortcuts.
struct ScreenMoreKeys: View {
    let live: ScreenLiveModel
    @Environment(\.screenKeyFill) private var keyFill

    struct Key: Identifiable, Equatable, Sendable {
        let label: String
        let key: String
        var help: String?
        var id: String { key }
    }

    private static let navigation: [Key] = [
        Key(label: "home", key: "home"), Key(label: "end", key: "end"),
        Key(label: "pg up", key: "pageup"), Key(label: "pg dn", key: "pagedown"),
        Key(label: "⌦", key: "forwarddelete", help: String(localized: "Forward Delete")),
        Key(label: "space", key: "space"),
    ]

    private static let function: [Key] = (1...12).map { Key(label: "F\($0)", key: "f\($0)") }

    private static let macShortcuts: [Key] = [
        Key(label: "⌘ space", key: "cmd+space", help: String(localized: "Spotlight")),
        Key(label: "⌘ tab", key: "cmd+tab", help: String(localized: "Switch App")),
        Key(label: "⌃ ↑", key: "ctrl+up", help: String(localized: "Mission Control")),
        Key(label: "⌘ A", key: "cmd+a", help: String(localized: "Select All")),
        Key(label: "⌘ C", key: "cmd+c", help: String(localized: "Copy")),
        Key(label: "⌘ X", key: "cmd+x", help: String(localized: "Cut")),
        Key(label: "⌘ V", key: "cmd+v", help: String(localized: "Paste")),
        Key(label: "⌘ Z", key: "cmd+z", help: String(localized: "Undo")),
        Key(label: "⇧⌘ Z", key: "cmd+shift+z", help: String(localized: "Redo")),
        Key(label: "⌘ S", key: "cmd+s", help: String(localized: "Save")),
        Key(label: "⌘ F", key: "cmd+f", help: String(localized: "Find")),
        Key(label: "⌘ T", key: "cmd+t", help: String(localized: "New Tab")),
        Key(label: "⌘ N", key: "cmd+n", help: String(localized: "New Window")),
        Key(label: "⌘ W", key: "cmd+w", help: String(localized: "Close")),
        Key(label: "⌘ Q", key: "cmd+q", help: String(localized: "Quit")),
        Key(label: "⌘ ,", key: "cmd+,", help: String(localized: "Settings")),
        Key(label: "⌃ C", key: "ctrl+c", help: String(localized: "Interrupt")),
        Key(label: "⌃ D", key: "ctrl+d", help: String(localized: "End of Input")),
        Key(label: "⌥ ←", key: "opt+left", help: String(localized: "Word Left")),
        Key(label: "⌥ →", key: "opt+right", help: String(localized: "Word Right")),
        Key(label: "⌘ ←", key: "cmd+left", help: String(localized: "Line Start")),
        Key(label: "⌘ →", key: "cmd+right", help: String(localized: "Line End")),
        Key(label: "⇧⌘ 4", key: "cmd+shift+4", help: String(localized: "Screenshot")),
        Key(label: "⌃⌘ Q", key: "cmd+ctrl+q", help: String(localized: "Lock Screen")),
    ]

    private static let windowsShortcuts: [Key] = [
        Key(label: "Win S", key: "cmd+space", help: String(localized: "Search")),
        Key(label: "Alt ⇥", key: "alt+tab", help: String(localized: "Switch App")),
        Key(label: "Win ⇥", key: "super+tab", help: String(localized: "Task View")),
        Key(label: "Ctrl A", key: "ctrl+a", help: String(localized: "Select All")),
        Key(label: "Ctrl C", key: "ctrl+c", help: String(localized: "Copy")),
        Key(label: "Ctrl X", key: "ctrl+x", help: String(localized: "Cut")),
        Key(label: "Ctrl V", key: "ctrl+v", help: String(localized: "Paste")),
        Key(label: "Ctrl Z", key: "ctrl+z", help: String(localized: "Undo")),
        Key(label: "Ctrl Y", key: "ctrl+y", help: String(localized: "Redo")),
        Key(label: "Ctrl S", key: "ctrl+s", help: String(localized: "Save")),
        Key(label: "Ctrl F", key: "ctrl+f", help: String(localized: "Find")),
        Key(label: "Ctrl T", key: "ctrl+t", help: String(localized: "New Tab")),
        Key(label: "Ctrl N", key: "ctrl+n", help: String(localized: "New Window")),
        Key(label: "Ctrl W", key: "ctrl+w", help: String(localized: "Close Tab")),
        Key(label: "Alt F4", key: "alt+f4", help: String(localized: "Close Window")),
        Key(label: "Ctrl L", key: "ctrl+l", help: String(localized: "Address Bar")),
        Key(label: "Ctrl R", key: "ctrl+r", help: String(localized: "Reload")),
        Key(label: "⌃⇧ C", key: "ctrl+shift+c", help: String(localized: "Terminal Copy")),
        Key(label: "⌃⇧ V", key: "ctrl+shift+v", help: String(localized: "Terminal Paste")),
        Key(label: "Ctrl ←", key: "ctrl+left", help: String(localized: "Word Left")),
        Key(label: "Ctrl →", key: "ctrl+right", help: String(localized: "Word Right")),
        Key(label: "Win L", key: "super+l", help: String(localized: "Lock Screen")),
    ]

    private static let linuxShortcuts: [Key] = [
        Key(label: "Super ␣", key: "super+space", help: String(localized: "Launcher")),
        Key(label: "Super ↵", key: "super+return", help: String(localized: "Terminal")),
        Key(label: "Super W", key: "super+w", help: String(localized: "Close Window")),
        Key(label: "Super F", key: "super+f", help: String(localized: "Fullscreen")),
        Key(label: "Super T", key: "super+t", help: String(localized: "Toggle Float")),
        Key(label: "Super ⇥", key: "super+tab", help: String(localized: "Next Workspace")),
        Key(label: "Super 1", key: "super+1", help: String(localized: "Workspace 1")),
        Key(label: "Super 2", key: "super+2", help: String(localized: "Workspace 2")),
        Key(label: "Super 3", key: "super+3", help: String(localized: "Workspace 3")),
        Key(label: "Super 4", key: "super+4", help: String(localized: "Workspace 4")),
        Key(label: "⌃⌥ ←", key: "ctrl+alt+left", help: String(localized: "Previous Workspace")),
        Key(label: "⌃⌥ →", key: "ctrl+alt+right", help: String(localized: "Next Workspace")),
        Key(label: "Alt ⇥", key: "alt+tab", help: String(localized: "Switch Window")),
        Key(label: "Super Esc", key: "super+escape", help: String(localized: "System Menu")),
        Key(label: "⌃ C", key: "ctrl+c", help: String(localized: "Interrupt")),
        Key(label: "⌃⇧ C", key: "ctrl+shift+c", help: String(localized: "Terminal Copy")),
        Key(label: "⌃⇧ V", key: "ctrl+shift+v", help: String(localized: "Terminal Paste")),
        Key(label: "⌃ V", key: "ctrl+v", help: String(localized: "Paste")),
        Key(label: "⌃ X", key: "ctrl+x", help: String(localized: "Cut")),
        Key(label: "⌃ A", key: "ctrl+a", help: String(localized: "Select All")),
        Key(label: "⌃ Z", key: "ctrl+z", help: String(localized: "Undo")),
        Key(label: "⌃⇧ Z", key: "ctrl+shift+z", help: String(localized: "Redo")),
        Key(label: "⌃ S", key: "ctrl+s", help: String(localized: "Save")),
        Key(label: "⌃ F", key: "ctrl+f", help: String(localized: "Find")),
        Key(label: "⌃ T", key: "ctrl+t", help: String(localized: "New Tab")),
        Key(label: "⌃ W", key: "ctrl+w", help: String(localized: "Close Tab")),
        Key(label: "⌃ L", key: "ctrl+l", help: String(localized: "Address Bar")),
        Key(label: "⌃ R", key: "ctrl+r", help: String(localized: "Reload")),
        Key(label: "Alt ←", key: "alt+left", help: String(localized: "Back")),
        Key(label: "Alt →", key: "alt+right", help: String(localized: "Forward")),
        Key(label: "⌃ D", key: "ctrl+d", help: String(localized: "End of Input")),
        Key(label: "⌃⌥ L", key: "ctrl+alt+l", help: String(localized: "Lock Screen")),
    ]

    nonisolated static func shortcuts(for platform: ScreenShortcutPlatform) -> [Key] {
        switch platform {
        case .mac: macShortcuts
        case .windows: windowsShortcuts
        case .linux: linuxShortcuts
        }
    }

    private let columns = [GridItem(.adaptive(minimum: 64), spacing: 6)]

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            presetBar
            ScrollView(.vertical, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 10) {
                    grid(Self.shortcuts(for: live.resolvedShortcutPlatform))
                    grid(Self.navigation)
                    grid(Self.function)
                }
                .padding(.horizontal, Theme.Spacing.gutter)
                .padding(.bottom, 8)
            }
            .frame(maxHeight: 168)
        }
        .padding(.top, 8)
    }

    private var presetBar: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                ForEach(ScreenShortcutPreset.allCases) { preset in
                    let selected = live.shortcutPreset == preset
                    Button {
                        Haptics.selection()
                        live.setShortcutPreset(preset)
                    } label: {
                        Text(preset == .auto ? "\(preset.shortTitle) · \(live.detectedShortcutPlatform.title)" : preset.title)
                            .font(.caption.weight(selected ? .semibold : .medium))
                            .foregroundStyle(selected ? Theme.Palette.primaryForeground : Theme.Text.secondary)
                            .lineLimit(1)
                            .padding(.horizontal, 10)
                            .frame(height: 26)
                            .background(
                                Capsule().fill(selected ? Theme.accent : (keyFill ?? Theme.Surface.composer))
                            )
                    }
                    .buttonStyle(.pressable)
                    .accessibilityAddTraits(selected ? .isSelected : [])
                    .accessibilityIdentifier("screen.shortcuts.preset.\(preset.rawValue)")
                }
            }
            .padding(.horizontal, Theme.Spacing.gutter)
            .background { HorizontalScrollLock() }
        }
        .scrollBounceBehavior(.basedOnSize, axes: .vertical)
    }

    private func grid(_ keys: [Key]) -> some View {
        LazyVGrid(columns: columns, spacing: 6) {
            ForEach(keys) { k in
                ScreenBarKey(live: live, key: k.key, style: PressableStyle()) {
                    Text(k.label)
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(Theme.Text.primary)
                        .lineLimit(1)
                        .minimumScaleFactor(0.75)
                        .padding(.horizontal, 4)
                        .frame(maxWidth: .infinity)
                        .frame(height: 32)
                        .background(keyFill ?? Theme.Surface.composer, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                }
                .accessibilityLabel(k.help ?? k.label)
            }
        }
    }
}

/// ⌘ ⌃ ⌥ ⇧ on the bar. Tinted while held for the next key; filled while
/// locked.
struct ScreenModifierKey: View {
    let live: ScreenLiveModel
    let modifier: ScreenModifier
    @Environment(\.screenKeyFill) private var keyFill

    var body: some View {
        let hold = live.modifiers.hold(modifier)
        Button {
            Haptics.selection()
            live.modifiers.tap(modifier)
        } label: {
            Text(modifier.glyph)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(hold == .locked ? Color.white : hold == .once ? Theme.accent : Theme.Text.primary)
                .frame(minWidth: 34)
                .frame(height: 30)
                .padding(.horizontal, 4)
                .background {
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .fill(hold == .locked ? Theme.accent : hold == .once ? Theme.accent.opacity(0.16) : keyFill ?? Theme.Surface.composer)
                }
                .overlay {
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .strokeBorder(Theme.accent.opacity(hold == .once ? 0.6 : 0), lineWidth: 1)
                }
                .animation(Motion.snappy, value: hold)
        }
        .buttonStyle(.pressable)
        .accessibilityLabel(modifier.name)
        .accessibilityValue(hold == .locked ? "Locked" : hold == .once ? "Held for the next key" : "Off")
    }
}

// MARK: - Held keys repeat

/// A bar key held down repeats the way the computer's own key does: a
/// tap sends it once; held, it goes over after a pause and then streams,
/// with the modifiers it went down with. Keys that act once (Esc, ⌘
/// shortcuts) don't take this.
@MainActor
final class ScreenKeyRepeater {
    private var task: Task<Void, Never>?
    /// The press turned into a repeat: its release sends nothing more.
    private(set) var fired = false

    func pressed(_ on: Bool, live: ScreenLiveModel, key: String) {
        task?.cancel()
        task = nil
        guard on else { return }
        fired = false
        task = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(450))
            guard let self, !Task.isCancelled else { return }
            self.fired = true
            let combo = live.modifiers.isActive ? RemoteKeyMap.join(key, adding: live.modifiers.held) : key
            live.key(key)
            Haptics.selection()
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(50))
                if Task.isCancelled { break }
                live.rawKey(combo)
            }
        }
    }

    /// The button's tap: true when it should send (no repeat happened).
    func takeTap() -> Bool {
        defer { fired = false }
        return !fired
    }

    func stop() {
        task?.cancel()
        task = nil
    }

    /// The keys that repeat on a Mac's keyboard and are worth holding here.
    static func repeats(_ key: String) -> Bool {
        ["up", "down", "left", "right", "Tab", "Backspace", "forwarddelete", "Enter", "space", "pageup", "pagedown"]
            .contains(key)
    }
}

/// Wraps a button style so the press drives a `ScreenKeyRepeater`. A drag
/// in the bar's scroll view cancels the press, so scrolling still works.
struct ScreenRepeatStyle<Base: ButtonStyle>: ButtonStyle {
    let base: Base
    let onPress: (Bool) -> Void

    func makeBody(configuration: Configuration) -> some View {
        base.makeBody(configuration: configuration)
            .onChange(of: configuration.isPressed) { _, on in onPress(on) }
    }
}
