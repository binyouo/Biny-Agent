// The Terminal tab: the Mac's PTYs for this thread, mirrored on the phone.
// Each session is a socket to `/ws/terminal/<id>`; the Mac's output is fed
// to a SwiftTerm emulator and keystrokes go back as input. Sizing is tmux's:
// the phone reports the grid that fits its screen (`resize`), the server
// runs the PTY at the smallest grid any attached client asked for and tells
// everyone (`terminal_resize`), so lines wrap to the phone while it is
// looking and the Mac's own size comes back when it leaves. The emulator's
// grid is always the server's answer, never a guess from the phone's bounds.
//
// Two ways to type. Per key (the default): the emulator takes the keyboard
// and every key goes to the Mac as it is pressed, which is what vim, Tab
// completion and Ctrl-C need. Line input: a native field above the keyboard
// is edited on the phone with no round trips, and Return sends the line and
// "\r" as one `input` message, for slow links (Discord: ylorn).

import SwiftUI
import UIKit
import SwiftTerm

/// Whose terminals a Terminal tab lists: a thread's (WorkspaceModel) or a
/// herdr chat's (AgentDockModel), each on the computer it belongs to.
@MainActor
protocol TerminalSource: AnyObject {
    var workspaceMissing: Bool { get }
    var workspaceId: String? { get }
    var terminalsLoaded: Bool { get }
    var terminals: [TerminalSessionInfo] { get }
    var activeTerminalId: String? { get set }
    var activeTerminal: TerminalSessionInfo? { get }
    var api: BinyAPI? { get }
    func loadTerminals() async
    func createTerminal() async
    func closeTerminal(_ id: String) async
}

extension WorkspaceModel: TerminalSource {}

struct TerminalTabView: View {
    let ws: any TerminalSource

    var body: some View {
        Group {
            if ws.workspaceMissing || ws.workspaceId == nil {
                ContentUnavailableView("No project", systemImage: "folder.badge.questionmark",
                                       description: Text("This chat isn't in a project, so there is nowhere to open a terminal."))
            } else if !ws.terminalsLoaded {
                ProgressView()
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if ws.terminals.isEmpty {
                ContentUnavailableView {
                    Label("No terminals", systemImage: "terminal")
                } description: {
                    Text("Open one here and it opens on your computer too, in this project.")
                } actions: {
                    Button("New Terminal") {
                        Haptics.selection()
                        Task { await ws.createTerminal() }
                    }
                    .buttonStyle(.borderedProminent).foregroundStyle(Theme.Palette.primaryForeground)
                    .tint(Theme.accent)
                }
            } else {
                VStack(spacing: 0) {
                    HStack(spacing: 0) {
                        WorkspaceTabStrip(
                            tabs: ws.terminals.map { StripTab(id: $0.id, title: $0.name, symbol: "terminal") },
                            activeId: ws.activeTerminal?.id ?? "",
                            onSelect: { ws.activeTerminalId = $0 },
                            onClose: { id in Task { await ws.closeTerminal(id) } },
                            onAdd: { Task { await ws.createTerminal() } }
                        )
                        TerminalInputModeButton()
                            .padding(.trailing, Theme.Spacing.gutter)
                    }
                    .background(Theme.Surface.background)
                    Divider().overlay(Theme.Surface.separator)
                    if let session = ws.activeTerminal, let api = ws.api {
                        TerminalSessionView(session: session, api: api)
                            .id(session.id)
                    }
                }
            }
        }
        .background(Theme.Surface.background)
        .task(id: ws.workspaceId) { await ws.loadTerminals() }
    }
}

// MARK: - One session

/// Where the line-input preference lives (a phone-wide choice, like the
/// terminal's font and colours).
enum TerminalInput {
    static let lineModeKey = "terminal.lineInput"
}

/// The chip at the end of the session strip that switches between per-key
/// typing and line input.
struct TerminalInputModeButton: View {
    @AppStorage(TerminalInput.lineModeKey) private var lineMode = false

    var body: some View {
        Button {
            Haptics.selection()
            lineMode.toggle()
        } label: {
            Image(systemName: lineMode ? "text.cursor" : "keyboard")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(lineMode ? Theme.accent : Theme.Text.secondary)
                .frame(width: 30, height: 30)
                .background(Theme.Surface.composer, in: Circle())
                .contentTransition(.symbolEffect(.replace))
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Line input")
        .accessibilityValue(lineMode ? "On" : "Off")
        .accessibilityHint("Type a whole line on the phone and send it at once")
    }
}

struct TerminalSessionView: View {
    let session: TerminalSessionInfo
    let api: BinyAPI
    @AppStorage(TerminalInput.lineModeKey) private var lineMode = false
    @State private var state = TerminalSessionState()

    var body: some View {
        ZStack(alignment: .bottom) {
            // Per key, the host keeps its bounds under the keyboard and
            // measures the overlap itself (TerminalHostView.keyboardOverlap):
            // the grid stops above the keyboard without the sheet's content
            // jumping. With line input the bar rides the keyboard, so the
            // host simply ends above the bar.
            TerminalHost(session: session, api: api, state: state, lineMode: lineMode)
                .ignoresSafeArea(lineMode ? [] : .keyboard, edges: .bottom)
            if let note = state.note {
                Text(note)
                    .font(.footnote)
                    .foregroundStyle(Theme.Text.secondary)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 6)
                    .background(Theme.Surface.composer, in: Capsule())
                    .padding(.bottom, 12)
                    .transition(.opacity)
            }
        }
        .animation(.easeOut(duration: 0.2), value: state.note)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if lineMode { TerminalLineBar(state: state) }
        }
        .onChange(of: lineMode) { _, on in
            // A switch made by hand: put the keyboard where the typing now goes.
            if on { state.wantsLineFocus = true } else { state.focusTerminal?() }
        }
        #if DEBUG
        .task { await state.devType() }
        #endif
    }
}

@MainActor @Observable
final class TerminalSessionState {
    /// "Session ended" / "Reconnecting…" shown over the grid.
    var note: String?
    /// Line input: what is typed on the phone and not sent yet.
    var line = ""
    /// Put the caret in the line field (the switch was turned on, or the
    /// grid was tapped while line input is on); the field clears it.
    var wantsLineFocus = false
    /// ⌃ armed on the bar: the next character typed (or bar key) goes
    /// over as a Ctrl chord.
    var ctrlArmed = false
    /// The session's input path (the same chained socket sends the keys
    /// use); false when there is no socket to take it.
    @ObservationIgnored var send: ((String) -> Bool)?
    /// Whether the Mac's program asked for application cursor keys.
    @ObservationIgnored var applicationCursor: (() -> Bool)?
    @ObservationIgnored var focusTerminal: (() -> Void)?
    #if DEBUG
    @ObservationIgnored var devKey: ((String) -> Void)?
    #endif

    /// The whole line and its Return, as one message. An empty line is
    /// just the Return.
    func submitLine() {
        if send?(line + "\r") == true { line = "" }
    }

    func press(_ key: TerminalKey) {
        if ctrlArmed {
            ctrlArmed = false
            switch key {
            // Ctrl-arrow: xterm's modifier 5 (word left/right in a shell).
            case .left, .up, .down, .right:
                let final = key.sequence(applicationCursor: false).last.map(String.init) ?? ""
                _ = send?("\u{1b}[1;5" + final)
                return
            // Ctrl-` is the same chord the keyboard's ` makes while armed.
            case .backtick:
                control("`")
                return
            default: break
            }
        }
        switch key {
        // Tab completes what has been typed so far: it goes with the line.
        case .tab:
            if send?(line + "\t") == true { line = "" }
        // A literal ` (a common tmux prefix), after what has been typed.
        case .backtick:
            if send?(line + "`") == true { line = "" }
        // Ctrl-C drops the line, as the shell would.
        case .interrupt:
            if send?("\u{03}") == true { line = "" }
        default:
            _ = send?(key.sequence(applicationCursor: applicationCursor?() ?? false))
        }
    }

    /// A character typed while ⌃ is armed: its control byte goes straight
    /// out (Ctrl-B is 0x02, the tmux prefix), the field never gets it.
    /// One with no control form is sent as typed.
    func control(_ ch: Character) {
        ctrlArmed = false
        if let b = ControlKey.byte(for: ch) {
            _ = send?(String(UnicodeScalar(b)))
        } else {
            _ = send?(String(ch))
        }
    }

    #if DEBUG
    /// BINY_DEV_TERMINAL_TYPE: type this once the socket is up, through
    /// the field (line input) or the emulator's own key path (per key).
    func devType() async {
        guard let text = ProcessInfo.processInfo.environment["BINY_DEV_TERMINAL_TYPE"], !text.isEmpty else { return }
        try? await Task.sleep(for: .seconds(2.5))
        if UserDefaults.standard.bool(forKey: TerminalInput.lineModeKey) {
            line = text
            try? await Task.sleep(for: .seconds(3))
            submitLine()
        } else {
            for ch in text {
                devKey?(String(ch))
                try? await Task.sleep(for: .milliseconds(60))
            }
            devKey?("\n")
        }
    }
    #endif
}

/// The keys line input still sends straight away.
enum TerminalKey: CaseIterable {
    case escape, backtick, tab, interrupt, left, up, down, right

    var label: String {
        switch self {
        case .escape: "esc"
        case .backtick: "`"
        case .tab: "tab"
        case .interrupt: "⌃C"
        case .left: "←"
        case .up: "↑"
        case .down: "↓"
        case .right: "→"
        }
    }

    var symbol: String? {
        switch self {
        case .left: "arrow.left"
        case .up: "arrow.up"
        case .down: "arrow.down"
        case .right: "arrow.right"
        default: nil
        }
    }

    var accessibilityName: String {
        switch self {
        case .escape: String(localized: "Escape")
        case .backtick: String(localized: "Backtick")
        case .tab: "Tab"
        case .interrupt: String(localized: "Control C")
        case .left: String(localized: "Left arrow")
        case .up: String(localized: "Up arrow")
        case .down: String(localized: "Down arrow")
        case .right: String(localized: "Right arrow")
        }
    }

    func sequence(applicationCursor app: Bool) -> String {
        switch self {
        case .escape: "\u{1b}"
        case .backtick: "`"
        case .tab: "\t"
        case .interrupt: "\u{03}"
        case .left: app ? "\u{1b}OD" : "\u{1b}[D"
        case .up: app ? "\u{1b}OA" : "\u{1b}[A"
        case .down: app ? "\u{1b}OB" : "\u{1b}[B"
        case .right: app ? "\u{1b}OC" : "\u{1b}[C"
        }
    }
}

/// Line input's bar: the keys that cannot wait for a line, then the field
/// and its send button. The Screen tab's keyboard bar, for a shell.
private struct TerminalLineBar: View {
    @Bindable var state: TerminalSessionState

    var body: some View {
        VStack(spacing: 0) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    Button {
                        Haptics.selection()
                        state.ctrlArmed.toggle()
                        if state.ctrlArmed { state.wantsLineFocus = true }
                    } label: {
                        Text("⌃")
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(state.ctrlArmed ? Theme.Palette.primaryForeground : Theme.Text.primary)
                            .frame(minWidth: 34)
                            .frame(height: 30)
                            .padding(.horizontal, 8)
                            .background(state.ctrlArmed ? Theme.accent : Theme.Surface.composer,
                                        in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                    }
                    .buttonStyle(.pressable)
                    .accessibilityLabel("Control")
                    .accessibilityValue(state.ctrlArmed ? "On" : "Off")
                    .accessibilityHint("Sends the next key or typed letter with Control held")
                    .accessibilityAddTraits(state.ctrlArmed ? .isSelected : [])
                    ForEach(TerminalKey.allCases, id: \.self) { k in
                        Button {
                            Haptics.selection()
                            state.press(k)
                        } label: {
                            Group {
                                if let s = k.symbol { Image(systemName: s) } else { Text(k.label) }
                            }
                            .font(.footnote.weight(.medium))
                            .foregroundStyle(Theme.Text.primary)
                            .frame(minWidth: 34)
                            .frame(height: 30)
                            .padding(.horizontal, 8)
                            .background(Theme.Surface.composer, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                        }
                        .buttonStyle(.pressable)
                        .accessibilityLabel(k.accessibilityName)
                    }
                }
                .padding(.horizontal, Theme.Spacing.gutter)
                .padding(.top, 8)
                .padding(.bottom, 2)
            }

            HStack(spacing: 8) {
                TerminalLineField(text: $state.line, wantsFocus: state.wantsLineFocus,
                                  onFocused: { state.wantsLineFocus = false },
                                  onSubmit: { state.submitLine() },
                                  onKey: { state.press($0) },
                                  onEmptyDelete: { _ = state.send?("\u{7f}") },
                                  ctrlArmed: state.ctrlArmed,
                                  onControl: { state.control($0) })
                    .padding(.horizontal, 12)
                    .frame(height: 36)
                    .background(Theme.Surface.composer, in: Capsule())

                Button {
                    Haptics.impact(.light)
                    state.submitLine()
                } label: {
                    Image(systemName: state.line.isEmpty ? "return" : "arrow.up.circle.fill")
                        .font(.body.weight(.medium))
                        .foregroundStyle(state.line.isEmpty ? Theme.Text.primary : Theme.accent)
                        .frame(width: 36, height: 36)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.pressable)
                .accessibilityLabel("Send line")
            }
            .padding(.horizontal, Theme.Spacing.gutter)
            .padding(.vertical, 8)
        }
        .background(Theme.Surface.background)
        .overlay(alignment: .top) { Divider().overlay(Theme.Surface.separator) }
    }
}

/// The line field: a UITextField so Return keeps the keyboard up, nothing
/// "smart" rewrites a command, and a hardware keyboard's Ctrl-C, Tab, Esc
/// and Up/Down reach the shell. Left/Right stay in the field to edit the
/// line. Backspace in an empty field deletes on the Mac's line.
private struct TerminalLineField: UIViewRepresentable {
    @Binding var text: String
    let wantsFocus: Bool
    let onFocused: () -> Void
    let onSubmit: () -> Void
    let onKey: (TerminalKey) -> Void
    let onEmptyDelete: () -> Void
    /// ⌃ is armed: the next character typed goes to `onControl`, not
    /// into the line.
    var ctrlArmed = false
    var onControl: (Character) -> Void = { _ in }

    func makeUIView(context: Context) -> Field {
        let field = Field()
        field.placeholder = String(localized: "Type a command")
        field.font = .monospacedSystemFont(ofSize: UIFont.preferredFont(forTextStyle: .subheadline).pointSize, weight: .regular)
        field.textColor = UIColor(Theme.Text.primary)
        field.autocapitalizationType = .none
        field.autocorrectionType = .no
        field.spellCheckingType = .no
        field.smartQuotesType = .no
        field.smartDashesType = .no
        field.smartInsertDeleteType = .no
        field.returnKeyType = .send
        field.enablesReturnKeyAutomatically = false
        field.accessibilityIdentifier = "terminal.lineField"
        field.delegate = context.coordinator
        field.addTarget(context.coordinator, action: #selector(Coordinator.changed(_:)), for: .editingChanged)
        field.setContentHuggingPriority(.defaultLow, for: .horizontal)
        field.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        context.coordinator.attach(field)
        return field
    }

    func updateUIView(_ field: Field, context: Context) {
        context.coordinator.parent = self
        field.onKey = onKey
        field.onEmptyDelete = onEmptyDelete
        context.coordinator.typedText?.update(text)
        if wantsFocus {
            DispatchQueue.main.async {
                field.becomeFirstResponder()
                onFocused()
            }
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

    final class Field: UITextField {
        var onKey: ((TerminalKey) -> Void)?
        var onEmptyDelete: (() -> Void)?

        override func deleteBackward() {
            if (text ?? "").isEmpty { onEmptyDelete?() } else { super.deleteBackward() }
        }

        override var keyCommands: [UIKeyCommand]? {
            let commands = [
                UIKeyCommand(input: "c", modifierFlags: .control, action: #selector(interrupt)),
                UIKeyCommand(input: "\t", modifierFlags: [], action: #selector(tab)),
                UIKeyCommand(input: UIKeyCommand.inputEscape, modifierFlags: [], action: #selector(escape)),
                UIKeyCommand(input: UIKeyCommand.inputUpArrow, modifierFlags: [], action: #selector(up)),
                UIKeyCommand(input: UIKeyCommand.inputDownArrow, modifierFlags: [], action: #selector(down)),
            ]
            for c in commands { c.wantsPriorityOverSystemBehavior = true }
            return commands
        }

        @objc private func interrupt() { onKey?(.interrupt) }
        @objc private func tab() { onKey?(.tab) }
        @objc private func escape() { onKey?(.escape) }
        @objc private func up() { onKey?(.up) }
        @objc private func down() { onKey?(.down) }
    }

    final class Coordinator: NSObject, UITextFieldDelegate {
        var parent: TerminalLineField
        private(set) var typedText: TypedText?

        init(parent: TerminalLineField) { self.parent = parent }

        func attach(_ field: Field) {
            typedText = TypedText(
                binding: { [weak self] in self?.parent.$text },
                shown: { [weak field] in field.map { $0.text ?? "" } },
                write: { [weak field] text, _ in
                    // Never while composing: that would throw the IME's candidate away.
                    guard let field, field.markedTextRange == nil else { return }
                    field.text = text
                    // Undo for typing over the old text would edit ranges that are gone.
                    field.undoManager?.removeAllActions()
                })
        }

        @objc func changed(_ field: UITextField) {
            typedText?.type(field.text ?? "")
        }

        func textField(_ field: UITextField, shouldChangeCharactersIn range: NSRange, replacementString string: String) -> Bool {
            // One keystroke while ⌃ is armed is the chord's (not a paste, and
            // not while the IME is composing).
            if parent.ctrlArmed, field.markedTextRange == nil, string.count == 1, let ch = string.first {
                parent.onControl(ch)
                return false
            }
            return true
        }

        func textFieldShouldReturn(_ field: UITextField) -> Bool {
            // Return while composing picks the candidate; it is not a send.
            guard field.markedTextRange == nil else { return true }
            changed(field)
            parent.onSubmit()
            return false
        }
    }
}

/// Hosts the emulator in a scroll view. The grid is the server's (the
/// session's at first, then every `terminal_resize`); the host reports the
/// grid its bounds fit and pans only while the server's is still wider.
private struct TerminalHost: UIViewRepresentable {
    let session: TerminalSessionInfo
    let api: BinyAPI
    let state: TerminalSessionState
    let lineMode: Bool

    func makeUIView(context: Context) -> TerminalHostView {
        let v = TerminalHostView(cols: session.cols, rows: session.rows)
        v.terminal.terminalDelegate = context.coordinator
        v.terminal.lineMode = lineMode
        context.coordinator.attach(v)
        context.coordinator.connect(sessionId: session.id, api: api, state: state)
        let coordinator = context.coordinator
        state.send = { [weak coordinator] text in coordinator?.sendInput(text) ?? false }
        state.applicationCursor = { [weak v] in v?.terminal.getTerminal().applicationCursor ?? false }
        state.focusTerminal = { [weak v] in
            v?.terminal.lineMode = false
            _ = v?.terminal.becomeFirstResponder()
        }
        // A tap on the grid while line input is on asks for the field.
        v.terminal.onWantsKeys = { [weak state] in state?.wantsLineFocus = true }
        #if DEBUG
        state.devKey = { [weak v] in v?.terminal.insertText($0) }
        #endif
        return v
    }

    func updateUIView(_ v: TerminalHostView, context: Context) {
        // The session snapshot's grid is only the first frame; the socket
        // has the live one.
        v.terminal.lineMode = lineMode
    }

    static func dismantleUIView(_ v: TerminalHostView, coordinator: Coordinator) {
        coordinator.disconnect()
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    @MainActor
    final class Coordinator: NSObject, TerminalViewDelegate {
        private weak var host: TerminalHostView?
        private var terminal: MirrorTerminalView? { host?.terminal }
        private var socket: (any BackendSocket)?
        private var loop: Task<Void, Never>?
        private var ended = false
        /// The grid the phone fits, last reported (and re-sent on reconnect).
        private var fit: (cols: Int, rows: Int)?
        private var fitDebounce: Task<Void, Never>?

        func attach(_ v: TerminalHostView) {
            host = v
            v.onFit = { [weak self] cols, rows in self?.fitChanged(cols: cols, rows: rows) }
        }

        /// The bounds settled on a new grid (rotation, keyboard, font):
        /// report it once the layout passes stop, in the input order.
        private func fitChanged(cols: Int, rows: Int) {
            if let fit, fit.cols == cols, fit.rows == rows { return }
            fit = (cols, rows)
            fitDebounce?.cancel()
            fitDebounce = Task { [weak self] in
                try? await Task.sleep(for: .milliseconds(150))
                guard !Task.isCancelled, let self, let fit = self.fit else { return }
                self.sendResize(cols: fit.cols, rows: fit.rows)
            }
        }

        private func sendResize(cols: Int, rows: Int) {
            guard let socket, !ended else { return }
            let msg: JSONValue = ["type": "resize", "cols": .number(Double(cols)), "rows": .number(Double(rows))]
            let prev = sendChain
            sendChain = Task {
                await prev?.value
                try? await socket.send(text: msg.text)
            }
        }

        func connect(sessionId: String, api: BinyAPI, state: TerminalSessionState) {
            loop = Task { [weak self] in
                var attempt = 0
                while !Task.isCancelled {
                    guard let self, !self.ended else { return }
                    do {
                        let s = try await api.backend.socket(path: "/ws/terminal/\(sessionId)")
                        self.socket = s
                        attempt = 0
                        if let fit = self.fit { self.sendResize(cols: fit.cols, rows: fit.rows) }
                        for await m in s.messages {
                            guard case .text(let text) = m, let json = JSONValue.parse(text) else { continue }
                            self.handle(json, state: state)
                            if self.ended { return }
                        }
                    } catch {
                        // fall through to the retry below
                    }
                    self.socket = nil
                    if Task.isCancelled || self.ended { return }
                    attempt += 1
                    // The relay drops the phone's sockets each time the Mac's
                    // own link to it blips, and they are back in seconds: the
                    // first quick redials go unannounced.
                    if attempt > 2 { state.note = String(localized: "Reconnecting…") }
                    try? await Task.sleep(for: attempt == 1 ? .milliseconds(300) : .seconds(min(8, Double(attempt))))
                }
            }
        }

        func disconnect() {
            outputFlush?.cancel()
            outputFlush = nil
            pendingOutput = ""
            loop?.cancel()
            loop = nil
            if let s = socket { Task { await s.close() } }
            socket = nil
        }

        /// Output not yet fed: a busy program (a build, `yes`, a TUI
        /// redrawing) sends many small chunks, and feeding and re-laying the
        /// view for each one kept the main thread too busy to take a touch.
        /// They go in together, once per frame.
        private var pendingOutput = ""
        private var outputFlush: DispatchWorkItem?

        private func queueOutput(_ data: String) {
            pendingOutput += data
            guard outputFlush == nil else { return }
            let work = DispatchWorkItem { [weak self] in self?.flushOutput() }
            outputFlush = work
            DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(16), execute: work)
        }

        private func flushOutput() {
            outputFlush?.cancel()
            outputFlush = nil
            guard !pendingOutput.isEmpty else { return }
            let data = pendingOutput
            pendingOutput = ""
            terminal?.mirrorFeed(data)
        }

        private func handle(_ json: JSONValue, state: TerminalSessionState) {
            let type = json["type"]?.string
            // Anything else lands after the output that came before it.
            if type != "terminal_output" { flushOutput() }
            switch type {
            case "terminal_output":
                if let data = json["data"]?.string, !data.isEmpty {
                    queueOutput(data)
                }
                if state.note != nil { state.note = nil }
            case "terminal_resize":
                if let cols = json["cols"]?.int, let rows = json["rows"]?.int, cols >= 2, rows >= 1 {
                    host?.setGrid(cols: cols, rows: rows)
                }
            case "terminal_exit":
                ended = true
                let code = json["exitCode"]?.int
                state.note = code.map { String(localized: "Session ended (exit \($0))") } ?? String(localized: "Session ended")
            case "terminal_killed":
                ended = true
                state.note = String(localized: "Session ended")
            case "error":
                ended = true
                state.note = json["error"]?.string ?? String(localized: "Terminal unavailable")
            default:
                break
            }
        }

        /// Keystrokes go out in the order they were typed: one chained
        /// task, never a task per key (those interleave).
        private var sendChain: Task<Void, Never>?
        /// Typed while a send was still going out; leaves as one message.
        private var pendingInput = ""
        private var flushingInput = false

        /// One message per key, each waiting for the last, paced typing at
        /// one key per round trip: on a slow link, five seconds of typing
        /// came out a character at a time long after (Discord: ylorn). Keys
        /// typed while a send is in flight now go together in the next one,
        /// still in order.
        @discardableResult
        func sendInput(_ text: String) -> Bool {
            guard socket != nil, !ended else { return false }
            pendingInput += text
            guard !flushingInput else { return true }
            flushingInput = true
            let prev = sendChain
            sendChain = Task { [weak self] in
                await prev?.value
                while let self, let socket = self.socket, !self.ended, !self.pendingInput.isEmpty {
                    let batch = self.pendingInput
                    self.pendingInput = ""
                    let msg: JSONValue = ["type": "input", "data": .string(batch)]
                    try? await socket.send(text: msg.text)
                }
                self?.flushingInput = false
            }
            return true
        }

        // MARK: TerminalViewDelegate

        nonisolated func send(source: TerminalView, data: ArraySlice<UInt8>) {
            let text = String(decoding: data, as: UTF8.self)
            Task { @MainActor in self.sendInput(text) }
        }

        nonisolated func sizeChanged(source: TerminalView, newCols: Int, newRows: Int) {
            // The grid is the server's; the host view forces it back. What
            // the phone fits goes up through `onFit`, not from here.
        }

        nonisolated func setTerminalTitle(source: TerminalView, title: String) {}
        nonisolated func hostCurrentDirectoryUpdate(source: TerminalView, directory: String?) {}
        nonisolated func scrolled(source: TerminalView, position: Double) {}

        nonisolated func requestOpenLink(source: TerminalView, link: String, params: [String: String]) {
            guard let url = URL(string: link) else { return }
            Task { @MainActor in UIApplication.shared.open(url) }
        }

        nonisolated func bell(source: TerminalView) {
            Task { @MainActor in Haptics.impact(.light) }
        }

        nonisolated func clipboardCopy(source: TerminalView, content: Data) {
            let s = String(decoding: content, as: UTF8.self)
            Task { @MainActor in UIPasteboard.general.string = s }
        }

        nonisolated func clipboardRead(source: TerminalView) -> Data? { nil }
        nonisolated func iTermContent(source: TerminalView, content: ArraySlice<UInt8>) {}
        nonisolated func rangeChanged(source: TerminalView, startY: Int, endY: Int) {}
    }
}

/// Lays the emulator out at the server's grid and reports the grid the
/// bounds fit. A server grid wider than the fit (the moment before the
/// server answers, or a Mac program that will not shrink) pans sideways.
final class TerminalHostView: UIScrollView {
    let terminal: MirrorTerminalView
    /// The grid the phone fits changed; the coordinator reports it.
    var onFit: ((Int, Int) -> Void)?
    private var cols: Int
    private var rows: Int
    private var face = TerminalFont.current
    private let inset: CGFloat = 8
    /// The terminals' text size (TerminalTextSize), shared with an agent's
    /// screen; the grid adapts to the screen at it. A pinch sets it.
    private var fontSize = TerminalTextSize.current
    private let pinch = UIPinchGestureRecognizer()
    private let pinchAlongside = Alongside()
    /// The size the pinch started from, while one is going on.
    private var pinchBase: CGFloat?
    private nonisolated(unsafe) var sizeObserver: NSObjectProtocol?
    private var lastFit: (cols: Int, rows: Int)?
    /// Points of this view under the keyboard (or a hardware keyboard's
    /// accessory bar): the grid stops above it, so the rows being typed
    /// into are the rows on screen.
    private var keyboardOverlap: CGFloat = 0
    /// The keyboard's frame in window coordinates while it is up. The
    /// overlap is measured from it at layout, so a host that moves or
    /// shrinks with the keyboard (line input's bar) is measured where it
    /// ends up, not where it was when the notification came.
    private var keyboardFrame: CGRect?

    init(cols: Int, rows: Int) {
        self.cols = cols
        self.rows = rows
        terminal = MirrorTerminalView(cols: cols, rows: rows)
        super.init(frame: .zero)
        alwaysBounceVertical = false
        alwaysBounceHorizontal = false
        showsVerticalScrollIndicator = false
        keyboardDismissMode = .interactive
        contentInsetAdjustmentBehavior = .never
        addSubview(terminal)
        // Alongside this view's pan and the emulator's own: as one of them a
        // pinch would be taken for a scroll.
        pinch.addTarget(self, action: #selector(pinched(_:)))
        pinch.delegate = pinchAlongside
        addGestureRecognizer(pinch)
        applyColors()
        NotificationCenter.default.addObserver(self, selector: #selector(fontChanged), name: TerminalFont.changed, object: nil)
        // Defaults may change on any thread; the size is read on the main one.
        sizeObserver = NotificationCenter.default.addObserver(forName: UserDefaults.didChangeNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.sizeChanged() }
        }
        NotificationCenter.default.addObserver(self, selector: #selector(schemeChanged), name: TerminalScheme.changed, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(keyboardChanged(_:)), name: UIResponder.keyboardWillChangeFrameNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(keyboardHidden), name: UIResponder.keyboardWillHideNotification, object: nil)
    }

    @objc private func keyboardChanged(_ n: Notification) {
        guard let window, let end = (n.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue else { return }
        let kb = window.convert(end, from: nil)
        // Off the bottom of the screen means going away.
        keyboardFrame = kb.minY >= window.bounds.maxY ? nil : kb
        if measureKeyboard() { setNeedsLayout() }
    }

    @objc private func keyboardHidden() {
        keyboardFrame = nil
        if measureKeyboard() { setNeedsLayout() }
    }

    /// Recomputes `keyboardOverlap`; true when it changed.
    private func measureKeyboard() -> Bool {
        var overlap: CGFloat = 0
        if let window, let kb = keyboardFrame {
            let mine = convert(bounds, to: window)
            overlap = max(0, mine.maxY - max(kb.minY, mine.minY))
        }
        guard overlap != keyboardOverlap else { return false }
        keyboardOverlap = overlap
        return true
    }

    @objc private func schemeChanged() { applyColors() }

    @objc private func fontChanged() {
        face = TerminalFont.current
        setNeedsLayout()
    }

    deinit {
        if let sizeObserver { NotificationCenter.default.removeObserver(sizeObserver) }
    }

    /// Settings, or a pinch on an agent's screen, set another size.
    private func sizeChanged() {
        let size = TerminalTextSize.current
        guard pinchBase == nil, size != fontSize else { return }
        fontSize = size
        setNeedsLayout()
    }

    /// The text grows and shrinks under the fingers; the grid that fits is
    /// asked of the Mac once they lift, not at every step.
    @objc private func pinched(_ g: UIPinchGestureRecognizer) {
        switch g.state {
        case .began:
            pinchBase = fontSize
        case .changed:
            let size = TerminalTextSize.pinched(from: pinchBase ?? fontSize, magnification: g.scale)
            guard size != fontSize else { return }
            fontSize = size
            setNeedsLayout()
        case .ended, .cancelled, .failed:
            guard pinchBase != nil else { return }
            pinchBase = nil
            UserDefaults.standard.set(Double(fontSize), forKey: TerminalTextSize.defaultsKey)
            Haptics.selection()
            setNeedsLayout()
        default:
            break
        }
    }

    /// Lets the pinch go with the scroll views' pans.
    private final class Alongside: NSObject, UIGestureRecognizerDelegate {
        func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }
    }

    required init?(coder: NSCoder) { fatalError() }

    /// A vertical swipe over a full-screen program is its wheel
    /// (MirrorTerminalView.swipeIsWheel), not this view's.
    override func gestureRecognizerShouldBegin(_ g: UIGestureRecognizer) -> Bool {
        if g === panGestureRecognizer, terminal.swipeIsWheel {
            let v = panGestureRecognizer.velocity(in: self)
            if abs(v.y) >= abs(v.x) { return false }
        }
        return super.gestureRecognizerShouldBegin(g)
    }

    func setGrid(cols: Int, rows: Int) {
        guard cols != self.cols || rows != self.rows else { return }
        self.cols = cols
        self.rows = rows
        terminal.setGrid(cols: cols, rows: rows)
        setNeedsLayout()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        _ = measureKeyboard()
        let availW = bounds.width - inset * 2
        let availH = bounds.height - inset * 2 - keyboardOverlap
        guard availW > 0, availH > 0 else { return }
        terminal.applyFont(size: fontSize, face: face)
        let cell = MirrorTerminalView.cell(for: fontSize, face: face)
        // What this screen fits, for the server to run the PTY at (or
        // smaller, if someone else attached fits less).
        let fit = (cols: max(2, Int(availW / cell.width)), rows: max(1, Int(availH / cell.height)))
        if pinchBase == nil, lastFit == nil || lastFit! != fit {
            lastFit = fit
            onFit?(fit.cols, fit.rows)
        }
        // Half a point of slack so Int(width / cell) lands on the grid, not one short.
        let w = cell.width * CGFloat(cols) + 0.5
        let h = cell.height * CGFloat(rows) + 0.5
        let frame = CGRect(x: inset, y: inset, width: w, height: h)
        if terminal.frame != frame { terminal.frame = frame }
        contentSize = CGSize(width: max(bounds.width, w + inset * 2), height: max(bounds.height, h + inset * 2))
        #if DEBUG
        // The size a UI test reads back (TerminalTextSizeUITests).
        accessibilityIdentifier = "terminalHost"
        accessibilityValue = "\(Int(fontSize.rounded())) pt"
        #endif
    }

    override func traitCollectionDidChange(_ previous: UITraitCollection?) {
        super.traitCollectionDidChange(previous)
        if previous?.userInterfaceStyle != traitCollection.userInterfaceStyle { applyColors() }
    }

    private func applyColors() {
        let scheme = TerminalScheme.resolved(dark: traitCollection.userInterfaceStyle == .dark)
        backgroundColor = scheme.backgroundColor
        terminal.apply(scheme)
    }
}

/// A SwiftTerm view pinned to the server's grid: whenever a layout pass
/// would pick another size from its bounds, it is put back.
final class MirrorTerminalView: TerminalView {
    private var wantedCols: Int
    private var wantedRows: Int
    private var fontKey = ""
    /// Line input is on: the keyboard belongs to the line field, and a tap
    /// that would have given it to the emulator asks for the field instead.
    var lineMode = false {
        didSet {
            if lineMode, !oldValue, isFirstResponder { _ = resignFirstResponder() }
        }
    }
    var onWantsKeys: (() -> Void)?

    init(cols: Int, rows: Int) {
        wantedCols = cols
        wantedRows = rows
        super.init(frame: CGRect(x: 0, y: 0, width: 320, height: 200))
        autocorrectionType = .no
        autocapitalizationType = .none
        smartQuotesType = .no
        smartDashesType = .no
        smartInsertDeleteType = .no
        addGestureRecognizer(wheelPan)
        addGestureRecognizer(indirectWheelPan)
    }

    required init?(coder: NSCoder) { fatalError() }

    func setGrid(cols: Int, rows: Int) {
        wantedCols = cols
        wantedRows = rows
        enforceGrid()
    }

    /// Feed Mac output through the view (which schedules SwiftTerm's
    /// repaint) and resync the scroll offset. `clear` (ESC[3J) trims the
    /// scrollback without a scroll event, so SwiftTerm leaves the
    /// UIScrollView offset pointing past the shrunken content and the screen
    /// goes blank until the user swipes. `scrolled` recomputes contentSize
    /// and re-pins the offset (it is what SwiftTerm itself calls after a
    /// real scroll, so following/frozen state is preserved).
    func mirrorFeed(_ text: String) {
        feed(text: text)
        let t = getTerminal()
        scrolled(source: t, yDisp: t.buffer.yDisp)
    }

    func applyFont(size: CGFloat, face: TerminalFont) {
        let key = "\(face.rawValue)@\(size)"
        guard key != fontKey else { return }
        fontKey = key
        font = face.uiFont(size: size)
    }

    private var schemeId = ""

    /// Paints the scheme: page colours, caret, selection and the 16-colour
    /// palette the Mac's terminal shows for the same theme.
    func apply(_ scheme: TerminalScheme) {
        guard scheme.id != schemeId else { return }
        schemeId = scheme.id
        nativeBackgroundColor = scheme.backgroundColor
        nativeForegroundColor = scheme.foregroundColor
        caretColor = scheme.foregroundColor
        caretTextColor = scheme.backgroundColor
        let selection = Self.selectionColors(for: scheme)
        selectedTextBackgroundColor = selection.background
        selectedTextForegroundColor = selection.foreground
        selectionHandleColor = selection.background
        installColors(scheme.ansi.map { hex in
            SwiftTerm.Color(red8: UInt16((hex >> 16) & 0xff), green8: UInt16((hex >> 8) & 0xff), blue8: UInt16(hex & 0xff))
        })
        keyboardAppearance = scheme.isDark ? .dark : .light
    }

    /// Selection highlight colours that remain unmistakably visible on both
    /// default backgrounds and coloured cells (e.g. zsh / powerline10k prompts).
    /// Most base46 schemes set `selection` (`base02`) to a subtle editor line
    /// tint (1.0x–1.4x contrast vs background — and SwiftTerm skips drawing
    /// runs whose background equals `nativeBackgroundColor`, while leaving
    /// `selectedTextForegroundColor` at `.black`). When the scheme's own
    /// selection lacks >= 3.0x contrast against its background, substitute a
    /// high-contrast selection fill and matching foreground.
    nonisolated static func selectionColors(for scheme: TerminalScheme) -> (background: UIColor, foreground: UIColor) {
        let candidates: [UInt32] = scheme.isDark ? [0x58a6ff, 0x79c0ff, 0xa5d6ff] : [0x1d6fe2, 0x0a53be, 0x003a8c]
        let bgHex: UInt32
        if contrastRatio(scheme.selection, scheme.background) >= 3.0 {
            bgHex = scheme.selection
        } else {
            bgHex = candidates.first { contrastRatio($0, scheme.background) >= 3.0 } ?? candidates.last!
        }
        let lightFg: UInt32 = 0xffffff
        let darkFg: UInt32 = 0x0d1117
        let fgHex = contrastRatio(lightFg, bgHex) >= contrastRatio(darkFg, bgHex) ? lightFg : darkFg
        return (UIColor(hex: bgHex), UIColor(hex: fgHex))
    }

    nonisolated static func contrastRatio(_ a: UInt32, _ b: UInt32) -> Double {
        let la = relativeLuminance(a)
        let lb = relativeLuminance(b)
        return (max(la, lb) + 0.05) / (min(la, lb) + 0.05)
    }

    private nonisolated static func relativeLuminance(_ hex: UInt32) -> Double {
        func linear(_ byte: UInt32) -> Double {
            let v = Double(byte) / 255.0
            return v <= 0.03928 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4)
        }
        return 0.2126 * linear((hex >> 16) & 0xff)
            + 0.7152 * linear((hex >> 8) & 0xff)
            + 0.0722 * linear(hex & 0xff)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        enforceGrid()
    }

    override func becomeFirstResponder() -> Bool {
        if lineMode {
            onWantsKeys?()
            return false
        }
        return super.becomeFirstResponder()
    }

    /// Replies the emulator generates on its own (device attributes, XTVERSION,
    /// cursor reports, colour queries) are the Mac's xterm's to give. Mirrored
    /// here they would be typed into the shell as a second answer — the
    /// "|SwiftTerm 1.20.0" garbage on the prompt. Only keystrokes go up, and
    /// the mouse reports the phone itself makes (a tap, a swipe's wheel) for
    /// a program that reads the mouse.
    override func send(source: Terminal, data: ArraySlice<UInt8>) {
        guard Self.isMouseReport(data) else { return }
        terminalDelegate?.send(source: self, data: data)
    }

    /// A mouse report in any of the encodings: SGR `ESC [ < b;x;y M/m`,
    /// X10 `ESC [ M bxy`, urxvt `ESC [ b;x;y M`. A cursor report ends in R,
    /// a device attribute in c: never M.
    nonisolated static func isMouseReport(_ d: ArraySlice<UInt8>) -> Bool {
        let b = Array(d)
        guard b.count >= 4, b[0] == 0x1b, b[1] == UInt8(ascii: "[") else { return false }
        if b[2] == UInt8(ascii: "<") || b[2] == UInt8(ascii: "M") { return true }
        return b.last == UInt8(ascii: "M") && b[2...].dropLast().allSatisfy { $0 == UInt8(ascii: ";") || (0x30...0x39).contains($0) }
    }

    // MARK: Swipe as a wheel

    /// A program on the alternate screen (a full-screen TUI) has no
    /// scrollback to scroll, and one that reads the mouse scrolls itself:
    /// there a vertical swipe turns the wheel, as a desktop terminal's does.
    /// The wheel goes as mouse reports when the program reads the mouse,
    /// else as arrow keys (xterm's alternate scroll).
    var swipeIsWheel: Bool {
        let t = getTerminal()
        return t.mouseMode != .off || t.isCurrentBufferAlternate
    }

    private lazy var wheelPan: UIPanGestureRecognizer = {
        let g = UIPanGestureRecognizer(target: self, action: #selector(wheelPanned(_:)))
        g.maximumNumberOfTouches = 1
        return g
    }()
    /// Trackpad two-finger scroll and mouse scroll wheel on iPad when a
    /// full-screen TUI (`swipeIsWheel`) owns scrolling.
    private(set) lazy var indirectWheelPan: UIPanGestureRecognizer = {
        let g = UIPanGestureRecognizer(target: self, action: #selector(wheelPanned(_:)))
        g.allowedScrollTypesMask = .all
        g.allowedTouchTypes = []
        return g
    }()
    private var wheelCarry: CGFloat = 0

    /// SwiftTerm's own pan sends a left-button drag to a program that reads
    /// the mouse; on a phone the swipe scrolls instead (`wheelPan`).
    override func mouseModeChanged(source: Terminal) {}

    override func gestureRecognizerShouldBegin(_ g: UIGestureRecognizer) -> Bool {
        if g === wheelPan || g === indirectWheelPan {
            guard swipeIsWheel, let pan = g as? UIPanGestureRecognizer else { return false }
            let v = pan.velocity(in: self)
            let d = v == .zero ? pan.translation(in: self) : v
            return abs(d.y) >= abs(d.x)
        }
        // The scrollback stays put while the swipe is the program's.
        if g === panGestureRecognizer, swipeIsWheel { return false }
        return super.gestureRecognizerShouldBegin(g)
    }

    @objc private func wheelPanned(_ g: UIPanGestureRecognizer) {
        switch g.state {
        case .began:
            wheelCarry = 0
        case .changed:
            let t = getTerminal()
            let step = max(1, bounds.height / CGFloat(max(1, t.rows)))
            wheelCarry += g.translation(in: self).y
            g.setTranslation(.zero, in: self)
            // A finger moving down pulls the earlier lines into view: wheel up.
            while abs(wheelCarry) >= step {
                let up = wheelCarry > 0
                wheelCarry += up ? -step : step
                wheel(up: up, at: g.location(in: self))
            }
        default:
            break
        }
    }

    private func wheel(up: Bool, at p: CGPoint) {
        let t = getTerminal()
        if t.mouseMode != .off {
            let col = min(t.cols - 1, max(0, Int(p.x / max(1, bounds.width / CGFloat(max(1, t.cols))))))
            let row = min(t.rows - 1, max(0, Int(p.y / max(1, bounds.height / CGFloat(max(1, t.rows))))))
            t.sendEvent(buttonFlags: t.encodeButton(button: up ? 4 : 5, release: false, shift: false, meta: false, control: false), x: col, y: row)
        } else {
            let key = t.applicationCursor ? (up ? "\u{1b}OA" : "\u{1b}OB") : (up ? "\u{1b}[A" : "\u{1b}[B")
            terminalDelegate?.send(source: self, data: ArraySlice(Array(key.utf8)))
        }
    }

    private func enforceGrid() {
        let t = getTerminal()
        if t.cols != wantedCols || t.rows != wantedRows {
            // Not TerminalView.resize: that soft-resets the modes the Mac's
            // program set (cursor keys, alt screen); the PTY already got
            // the real resize from the server.
            t.resize(cols: wantedCols, rows: wantedRows)
            sizeChanged(source: t)
        }
    }

    /// The cell SwiftTerm will use for this font size (its own formula, so
    /// the host can size the grid before the view lays out).
    static func cell(for size: CGFloat, face: TerminalFont) -> CGSize {
        let f = face.uiFont(size: size)
        let scale = AppWindow.scale
        let width = "W".size(withAttributes: [.font: f]).width
        let height = ceil(f.ascender - f.descender + f.leading)
        return CGSize(width: max(1, (width * scale).rounded() / scale),
                      height: max(1, ceil(height * scale) / scale))
    }
}
