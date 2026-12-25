// Debug-only switches read from the environment so headless screenshot
// runs can reach states that normally need a tap. All false in Release.

import Foundation

enum DevFlags {
    #if DEBUG
    nonisolated(unsafe) static let expandAll = ProcessInfo.processInfo.environment["BINY_DEV_EXPAND"] == "1"
    nonisolated(unsafe) static let openFirstTool = ProcessInfo.processInfo.environment["BINY_DEV_OPEN_TOOL"] == "1"
    /// Which workspace tab a screenshot run should open on.
    nonisolated(unsafe) static let workspaceTab: WorkspaceSheet.Tab = WorkspaceSheet.Tab(rawValue: ProcessInfo.processInfo.environment["BINY_DEV_WORKSPACE_TAB"] ?? "") ?? .files
    /// The time the Christmas egg takes it to be (seconds since 1970), to
    /// see it on another day.
    nonisolated(unsafe) static var christmas = Double(ProcessInfo.processInfo.environment["BINY_DEV_CHRISTMAS"] ?? "").map { Date(timeIntervalSince1970: $0) }
    /// BINY_DEV_SITE=1: the phone shots on biny.online (scripts/site-shots.sh):
    /// connected, and the agents fixture without its odd ones out.
    nonisolated(unsafe) static let siteShots = ProcessInfo.processInfo.environment["BINY_DEV_SITE"] == "1"
    /// Files to drop into the composer on launch (colon-separated paths).
    nonisolated(unsafe) static let attachFiles: [URL] = (ProcessInfo.processInfo.environment["BINY_DEV_ATTACH"] ?? "")
        .split(separator: ":").map { URL(fileURLWithPath: String($0)) }
    /// Files to hand the composer as a drag-and-drop on launch (colon-separated paths).
    nonisolated(unsafe) static let dropFiles: [URL] = (ProcessInfo.processInfo.environment["BINY_DEV_DROP"] ?? "")
        .split(separator: ":").map { URL(fileURLWithPath: String($0)) }
    /// Reserve this much bottom safe area under the composer, standing in
    /// for the software keyboard the headless simulator never shows.
    nonisolated(unsafe) static let keyboardInset = Double(ProcessInfo.processInfo.environment["BINY_DEV_KEYBOARD_INSET"] ?? "") ?? 0
    /// Make the post-send hold this much taller than the reading area, the
    /// way a real keyboard's inset can leave it: room to scroll past the
    /// bubble pin that the headless simulator never has.
    nonisolated(unsafe) static let holdExtra = Double(ProcessInfo.processInfo.environment["BINY_DEV_HOLD_EXTRA"] ?? "") ?? 0
    /// Raise this much bottom safe area while the composer has focus, with
    /// the keyboard's timing: the headless simulator focuses the field but
    /// never shows the software keyboard.
    nonisolated(unsafe) static let fakeKeyboard = Double(ProcessInfo.processInfo.environment["BINY_DEV_FAKE_KEYBOARD"] ?? "") ?? 0
    /// Force the live browser's WebRTC stream through TURN (relay-only ICE),
    /// so a simulator on the Mac's own LAN exercises the relay path.
    nonisolated(unsafe) static let rtcRelayOnly = ProcessInfo.processInfo.environment["BINY_DEV_RTC_RELAY_ONLY"] == "1"
    /// Keep the live browser on JPEG frames (never ask for WebRTC).
    nonisolated(unsafe) static let rtcDisabled = ProcessInfo.processInfo.environment["BINY_DEV_RTC_DISABLED"] == "1"
    /// Open the live browser already zoomed this much (about its centre),
    /// standing in for the pinch the headless simulator cannot make.
    nonisolated(unsafe) static let browserZoom = Double(ProcessInfo.processInfo.environment["BINY_DEV_BROWSER_ZOOM"] ?? "") ?? 0
    /// Show a drawn stand-in page as soon as the Mac browser binds, for
    /// runs against a hidden Mac instance that never paints a frame.
    nonisolated(unsafe) static let browserFakeFrame = ProcessInfo.processInfo.environment["BINY_DEV_BROWSER_FAKE_FRAME"] == "1"
    /// Once a reply starts streaming, type this into the composer and send
    /// it a few seconds later: a mid-turn steer without a tap.
    nonisolated(unsafe) static let steerText = ProcessInfo.processInfo.environment["BINY_DEV_STEER_TEXT"] ?? ""
    /// Type this and send it once the launch attachments are in (a slow-uplink photo send run).
    nonisolated(unsafe) static let autoSendText = ProcessInfo.processInfo.environment["BINY_DEV_AUTOSEND"] ?? ""
    /// The auto-sent text counts as spoken (hold to talk): its reply is read out.
    nonisolated(unsafe) static let autoSendSpoken = ProcessInfo.processInfo.environment["BINY_DEV_AUTOSEND_SPOKEN"] == "1"
    /// The auto-sent text sits in the field a beat first, so a recording
    /// shows the send button and the field clearing.
    nonisolated(unsafe) static let autoSendTyped = ProcessInfo.processInfo.environment["BINY_DEV_AUTOSEND_TYPED"] == "1"
    /// Show a drawn stand-in desktop as soon as the Mac screen binds.
    nonisolated(unsafe) static let screenFakeFrame = ProcessInfo.processInfo.environment["BINY_DEV_SCREEN_FAKE_FRAME"] == "1"
    /// Treat the Mac as sitting behind its lock screen (the unlock card).
    nonisolated(unsafe) static let screenLocked = ProcessInfo.processInfo.environment["BINY_DEV_SCREEN_LOCKED"] == "1"
    /// A stand-in Mac that offers window targets, for screenshots without
    /// one: "picker" (or "1") opens the window picker, "loading" leaves it
    /// waiting, "empty" answers with no windows, "window" shows a window
    /// already targeted, "closed" has that window close. Without a pairing
    /// the Computer page opens on its own.
    /// The stand-in Computer page presented through `pageSheet`, as the
    /// chats list presents it, rather than as the root view.
    static let screenPaged = ProcessInfo.processInfo.environment["BINY_DEV_SCREEN_PAGED"] != nil
    static let screenWindows: String = {
        let v = ProcessInfo.processInfo.environment["BINY_DEV_SCREEN_WINDOWS"] ?? ""
        return v == "1" ? "picker" : v
    }()
    /// The stand-in computer runs more apps than a folded Duo's rail column
    /// has room for (13).
    static let screenManyApps = ProcessInfo.processInfo.environment["BINY_DEV_SCREEN_MANY_APPS"] != nil
    /// The stand-in computer's window x: "mac" (the default) or "windows".
    static let screenWindowClose: String? = screenWindows == "" ? nil
        : (ProcessInfo.processInfo.environment["BINY_DEV_WINDOW_CLOSE"] ?? "mac")
    /// Open the Computer page in mouse mode: "1" with the gestures card,
    /// "cursor" without it, "touch" in touch mode (the stand-in Mac alone). Without a pairing it opens on its own against
    /// the stand-in Mac of BINY_DEV_SCREEN_WINDOWS (add BINY_DEV_SCREEN_FULL
    /// for the full-screen page).
    static let screenMouse = ProcessInfo.processInfo.environment["BINY_DEV_SCREEN_MOUSE"] ?? ""
    /// Float the Mac-screen thumbnail over the chat from the start.
    nonisolated(unsafe) static let screenPIP = ProcessInfo.processInfo.environment["BINY_DEV_SCREEN_PIP"] == "1"
    /// Float the sidebar-browser thumbnail over the chat from the start.
    nonisolated(unsafe) static let browserPIP = ProcessInfo.processInfo.environment["BINY_DEV_BROWSER_PIP"] == "1"
    /// Open the full-screen Mac screen as soon as the chat is up.
    nonisolated(unsafe) static let screenFull = ProcessInfo.processInfo.environment["BINY_DEV_SCREEN_FULL"] == "1"
    /// Turn the full-screen Mac screen on its side ("landscape") once it is up.
    nonisolated(unsafe) static let screenLandscape = ProcessInfo.processInfo.environment["BINY_DEV_ORIENTATION"] == "landscape"
    /// The full-screen page opens with its bar down (shots of the bar).
    nonisolated(unsafe) static let screenChrome = ProcessInfo.processInfo.environment["BINY_DEV_SCREEN_CHROME"] == "1"
    /// Force the full-screen Mac screen into the laptop layout (screen above,
    /// keyboard and trackpad below), as a half-folded iPhone Duo shows it.
    nonisolated(unsafe) static let screenLaptop = ProcessInfo.processInfo.environment["BINY_DEV_SCREEN_LAPTOP"] == "1"
    /// BINY_DEV_IMG_NOFIT=1: chat images sized as before FitImageLayout,
    /// the control the image-height check must fail on.
    nonisolated(unsafe) static let imageNoFit = ProcessInfo.processInfo.environment["BINY_DEV_IMG_NOFIT"] == "1"
    /// Open the thread's first image in the lightbox, already annotating.
    nonisolated(unsafe) static let annotate = ProcessInfo.processInfo.environment["BINY_DEV_ANNOTATE"] == "1"
    /// Seed the annotator with a few labelled marks and a note.
    nonisolated(unsafe) static let annotateSample = ProcessInfo.processInfo.environment["BINY_DEV_ANNOTATE_SAMPLE"] == "1"
    /// The microphone plays back a scripted transcript (no mic on a simulator).
    nonisolated(unsafe) static let dictationSample = ProcessInfo.processInfo.environment["BINY_DEV_DICTATION_SAMPLE"] == "1"
    /// The chat composer shows a hold to talk in progress with the scripted
    /// transcript: "1", "cancel" for the finger in the cancel zone, or
    /// "release" to let go a moment later (the words are sent).
    nonisolated(unsafe) static let holdSample = ProcessInfo.processInfo.environment["BINY_DEV_HOLD_SAMPLE"] ?? ""
    /// The words that hold sample says, in place of the stock sentence.
    nonisolated(unsafe) static let holdText = ProcessInfo.processInfo.environment["BINY_DEV_HOLD_TEXT"] ?? ""
    /// Open this address in the in-app browser once the app is up.
    nonisolated(unsafe) static let openURL = ProcessInfo.processInfo.environment["BINY_DEV_OPEN_URL"] ?? ""
    /// Pretend the Mac pushed its clipboard over shortly after the Screen page opens.
    nonisolated(unsafe) static let clipboardSample = ProcessInfo.processInfo.environment["BINY_DEV_CLIPBOARD_SAMPLE"] == "1"
    /// Open the chat's subagents: "list", or "detail" for the newest one.
    static let subagents = ProcessInfo.processInfo.environment["BINY_DEV_SUBAGENTS"] ?? ""
    /// Open this simulator (a UDID) full screen from Agents, or "list" for the picker.
    static let simulator = ProcessInfo.processInfo.environment["BINY_DEV_SIMULATOR"] ?? ""
    /// Show the full-screen simulator's control panel from the start.
    nonisolated(unsafe) static let simulatorPanel = ProcessInfo.processInfo.environment["BINY_DEV_SIMULATOR_PANEL"] == "1"
    #else
    static let expandAll = false
    static let openFirstTool = false
    static let subagents = ""
    static let simulator = ""
    static let simulatorPanel = false
    static let workspaceTab: WorkspaceSheet.Tab = .files
    static let attachFiles: [URL] = []
    static let dropFiles: [URL] = []
    static let keyboardInset = 0.0
    static let holdExtra = 0.0
    static let fakeKeyboard = 0.0
    static let rtcRelayOnly = false
    static let rtcDisabled = false
    static let browserZoom = 0.0
    static let browserFakeFrame = false
    static let steerText = ""
    static let autoSendText = ""
    static let autoSendSpoken = false
    static let autoSendTyped = false
    static let screenFakeFrame = false
    static let screenLocked = false
    static let screenWindows = ""
    static let screenManyApps = false
    static let screenWindowClose: String? = nil
    static let screenPaged = false
    static let screenMouse = ""
    static let screenPIP = false
    static let browserPIP = false
    static let screenFull = false
    static let screenLandscape = false
    static let screenChrome = false
    static let screenLaptop = false
    static let annotate = false
    static let annotateSample = false
    static let dictationSample = false
    static let holdSample = ""
    static let clipboardSample = false
    static let imageNoFit = false
    #endif
}

extension Notification.Name {
    /// DEBUG: the composer gained or lost focus (object: Bool).
    static let binyDevComposerFocus = Notification.Name("binyDevComposerFocus")
}
