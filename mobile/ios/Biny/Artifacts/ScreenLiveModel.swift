// The Mac's whole desktop on the phone, live, with the phone's touches
// going back as real mouse and keyboard input. Talks to `/ws/screen` on
// the Mac: a `status` with the display's size, JPEG `frame`s until a WebRTC
// upgrade carries the picture as video (ScreenRTC is the same BrowserRTC
// peer the Browser tab uses), and `pointer`/`scroll`/`text`/`key` going
// up. Positions on the wire are fractions (0…1) of the display, so a
// phone never needs to know the Mac's point size or scale.
//
// The model is shared by the Screen tab and the floating thumbnail over
// the chat, which may both be up at once: it stays connected while
// anyone holds it (`retain`/`release`) and goes away after the last.

import Foundation
import Observation
import QuartzCore
import SwiftUI
import WebRTC

/// One of the computer's monitors, as the Mac/PC offers it for the picker.
struct ScreenDisplayChoice: Identifiable, Equatable {
    let id: Int
    let name: String
    let width: Int
    let height: Int
    /// The one the computer shows when the phone hasn't picked (the main
    /// display; on Hyprland/Sway the focused monitor).
    let primary: Bool

    init?(_ json: JSONValue) {
        guard let id = json["id"]?.double else { return nil }
        self.id = Int(id)
        width = Int(json["width"]?.double ?? 0)
        height = Int(json["height"]?.double ?? 0)
        primary = json["primary"]?.bool ?? false
        let name = json["name"]?.string?.trimmingCharacters(in: .whitespaces) ?? ""
        self.name = name.isEmpty ? String(localized: "Display") : name
    }
}

/// One of the shown monitor's workspaces (Hyprland, Sway), as the bar on
/// that desk has them: `id` is what switching to it takes.
struct ScreenWorkspace: Identifiable, Equatable {
    let id: String
    let name: String
    let active: Bool
    /// Its windows' apps, most recently used first.
    let apps: [String]

    init?(_ json: JSONValue) {
        guard let id = json["id"]?.string, !id.isEmpty else { return nil }
        self.id = id
        let name = json["name"]?.string ?? ""
        self.name = name.isEmpty ? id : name
        active = json["active"]?.bool ?? false
        apps = json["apps"]?.array?.compactMap { $0.string }.filter { !$0.isEmpty } ?? []
    }
}

/// The window the picture is, as the Mac's `status` names it.
struct ScreenWindowInfo: Equatable {
    let id: Int
    let app: String
    let title: String
    let bundleId: String?

    init?(_ json: JSONValue) {
        guard let id = json["id"]?.int else { return nil }
        self.id = id
        app = json["app"]?.string ?? ""
        title = json["title"]?.string ?? ""
        bundleId = json["bundleId"]?.string
    }

    /// What to call it: the title, or the app's name for a window without one.
    var name: String { title.isEmpty ? app : title }
}

/// One of the Mac's windows for the picker, front to back, with the app's
/// icon and a small snapshot of the window (decoded off the main thread).
struct ScreenWindowChoice: Identifiable, Equatable, Sendable {
    let id: Int
    let pid: Int
    let app: String
    let bundleId: String?
    let title: String
    let width: Int
    let height: Int
    let displayId: Int?
    private(set) var focused: Bool
    private(set) var icon: UIImage?
    private(set) var thumb: UIImage?

    /// Parses and decodes: call it away from the main actor.
    nonisolated init?(decoding json: JSONValue) {
        guard let id = json["id"]?.int else { return nil }
        self.id = id
        pid = json["pid"]?.int ?? 0
        let app = json["app"]?.string?.trimmingCharacters(in: .whitespaces) ?? ""
        self.app = app.isEmpty ? String(localized: "Window") : app
        bundleId = json["bundleId"]?.string
        title = json["title"]?.string?.trimmingCharacters(in: .whitespaces) ?? ""
        width = json["width"]?.int ?? 0
        height = json["height"]?.int ?? 0
        displayId = json["displayId"]?.int
        focused = json["focused"]?.bool ?? false
        icon = Self.image(json["icon"]?.string)
        thumb = Self.image(json["thumb"]?.string)
    }

    init(id: Int, app: String, title: String, width: Int, height: Int, focused: Bool = false, icon: UIImage?, thumb: UIImage?) {
        self.id = id
        pid = 0
        self.app = app
        bundleId = nil
        self.title = title
        self.width = width
        self.height = height
        displayId = nil
        self.focused = focused
        self.icon = icon
        self.thumb = thumb
    }

    /// This window with another icon and snapshot (an icons-only list keeps
    /// the snapshots and icons the last full one had).
    func with(icon: UIImage?, thumb: UIImage?) -> ScreenWindowChoice {
        var c = self
        c.icon = icon
        c.thumb = thumb
        return c
    }

    func with(focused: Bool) -> ScreenWindowChoice {
        var c = self
        c.focused = focused
        return c
    }

    /// Which app it is: windows of one app share it.
    var appKey: String { bundleId ?? app }

    private nonisolated static func image(_ b64: String?) -> UIImage? {
        guard let b64, !b64.isEmpty, let data = Data(base64Encoded: b64), let img = UIImage(data: data) else { return nil }
        return img.preparingForDisplay() ?? img
    }

    /// What to call it: the title, or the app's name for a window without one.
    var name: String { title.isEmpty ? app : title }

    static func == (a: Self, b: Self) -> Bool {
        a.id == b.id && a.app == b.app && a.title == b.title && a.width == b.width && a.height == b.height
            && a.focused == b.focused && a.icon === b.icon && a.thumb === b.thumb
    }
}

/// What "Fit to phone screen" has told the Mac on this socket, and what to
/// tell it next. Told once per change, never on every status: the Mac
/// answers each ask with a status, and a status that asked again would loop
/// (and a phone that lost the display to another would take it straight back).
struct ScreenPhoneFit: Equatable {
    /// The stage's room in points: the shape to ask for.
    var canvas: CGSize?
    /// Each stage's room, in the order the stages came up. The last one up
    /// says the shape: the full page over the Screen tab, whose stage stays
    /// in the tree under it (a page the fold opened shows it through) and
    /// went on telling its own room whenever the keyboard moved it, so the
    /// Mac's display took the tab's shape back under the half-folded Duo's
    /// page. A stage going away hands the shape back to the one under it.
    var rooms: [Room] = []
    /// For `hold`: when the Mac was last told a shape, when the shape last
    /// changed, and whether the hand is still on the move.
    var lastSend: Date?
    var lastChange: Date?
    var busy = false

    struct Room: Equatable {
        let id: UUID
        var size: CGSize
    }

    /// `id`'s stage has this room (rounded; nothing under 100×100):
    /// the new canvas when that changes it.
    mutating func note(_ size: CGSize, from id: UUID) -> CGSize? {
        let s = CGSize(width: size.width.rounded(), height: size.height.rounded())
        guard s.width >= 100, s.height >= 100 else { return nil }
        if let i = rooms.firstIndex(where: { $0.id == id }) { rooms[i].size = s } else { rooms.append(Room(id: id, size: s)) }
        return settle()
    }

    /// `id`'s stage went (or stopped telling): the one under it says.
    mutating func drop(_ id: UUID) -> CGSize? {
        rooms.removeAll { $0.id == id }
        return settle()
    }

    private mutating func settle() -> CGSize? {
        guard let top = rooms.last?.size, top != canvas else { return nil }
        canvas = top
        return top
    }

    /// How long a new shape holds before the Mac is told. Each new shape
    /// is a new display there (macOS fixes a display's shape when it
    /// comes), so a phone folded and opened over and over waits for the
    /// hand to rest instead of rebuilding the display at every turn. A
    /// moment normally (one fold passes several rooms in a breath: the
    /// page, its sides, the lid); a shape that comes within a few seconds
    /// of the Mac making a display, or while the shape is still on the
    /// move after that, has to hold a while. Whatever it ends at is told.
    mutating func hold(now: Date) -> Duration {
        let sentLately = lastSend.map { now.timeIntervalSince($0) < Self.busyWindow } ?? false
        let moving = busy && (lastChange.map { now.timeIntervalSince($0) < Self.busyWindow } ?? false)
        busy = sentLately || moving
        lastChange = now
        return busy ? Self.busyHold : Self.calmHold
    }

    static let calmHold: Duration = .milliseconds(600)
    static let busyHold: Duration = .seconds(3)
    static let busyWindow: TimeInterval = 4
    /// What this socket was last told (nil: nothing yet; .some(nil): off).
    var sent: CGSize??
    /// The phone's software keyboard is up. Its coming up and going down
    /// takes and gives back the room's bottom, nothing else: a shape only
    /// shorter or taller than the one told waits for it to go down, and is
    /// told then only if it is still another. Each layout that let the
    /// keyboard reach the room's height remade the Mac's display on every
    /// keyboard, a slow, jumpy reshape; one that came up by itself (a click
    /// into a field) went down when the new display took the focus, and
    /// the two shapes took turns every few seconds (an open Duo, 2026-12-02).
    var keyboardUp = false

    /// What to send now, if anything (.some(nil): off), noting it sent.
    /// `size`: how much room the display gives (Settings), as Nimvo's
    /// Larger text / Balanced / More space: the same shape, more points.
    mutating func ask(on: Bool, offered: Bool, size: ScreenFitSize = .larger, now: Date = Date()) -> CGSize?? {
        guard offered else { return nil }
        if on, canvas == nil { return nil } // the stage isn't up yet: it says
        let want: CGSize? = on ? canvas.map { size.points(for: $0) } : nil
        if sent == nil, want == nil { return nil } // off already: the Mac starts off
        if keyboardUp, case .some(.some(let was)) = sent, let want, abs(was.width - want.width) < 1 { return nil }
        if let sent, sent == want { return nil }
        sent = .some(want)
        if want != nil { lastSend = now }
        return .some(want)
    }

    /// A move between displays that changes the picture's shape.
    static func reshapes(from old: CGSize, to new: CGSize) -> Bool {
        guard old.width > 0, old.height > 0, new.width > 0, new.height > 0 else { return false }
        return abs(old.width / old.height - new.width / new.height) > 0.01
    }

    /// A frame of `px` pixels is of the display's shape (to 3%: the capture rounds to even pixels).
    static func drawn(_ px: CGSize, fits display: CGSize) -> Bool {
        guard px.width > 0, px.height > 0, display.width > 0, display.height > 0 else { return false }
        let want = display.width / display.height
        return abs(px.width / px.height - want) / want < 0.03
    }
}

/// The room the phone's display gives, as Nimvo's sizes: the display
/// always has the phone's shape; a bigger one shows the Mac's text
/// smaller and fits more windows.
enum ScreenFitSize: String, CaseIterable, Sendable {
    case larger, balanced, more

    var factor: CGFloat {
        switch self {
        case .larger: 1
        case .balanced: 1.3
        case .more: 1.6
        }
    }

    /// The display's points for a picture of `canvas` points. The Mac's
    /// display is at most 4096 pixels on a side at 2× (sl_vdisplay.go).
    func points(for canvas: CGSize) -> CGSize {
        guard canvas.width > 0, canvas.height > 0 else { return canvas }
        let f = min(factor, Self.maxPoints / max(canvas.width, canvas.height))
        return CGSize(width: (canvas.width * f).rounded(), height: (canvas.height * f).rounded())
    }

    static let maxPoints: CGFloat = 2000
}

/// The page a Control picker is drawn on.
enum ScreenPickerHost: Sendable {
    case fullScreen
}

/// "Privacy screen": the computer's own monitors go black while the phone
/// is on it, the phone still sees the desktop. The status says where the
/// curtain is; nil (no `privacyScreen`) is a computer without it.
enum ScreenPrivacyState: String, Equatable {
    case off, on
    /// Someone at the computer lifted it (held Esc).
    case dismissed
    /// This computer can't do it.
    case unsupported
}

/// The phone's side of the curtain on one socket: what the computer said,
/// and whether the phone's choice was told yet. Told once a connection,
/// then only when the switch flips: the computer answers with a status,
/// and asking on every status would put the curtain straight back up
/// after someone at the computer lifted it.
struct ScreenPrivacyScreen: Equatable {
    var state: ScreenPrivacyState?
    var asked = false

    /// The computer can put the curtain up: the switch is shown.
    var offered: Bool { state != nil && state != .unsupported }

    /// The switch reads off while someone at the computer has it lifted.
    func shown(choice: Bool) -> Bool { choice && state != .dismissed }

    /// A new socket: tell the choice again on its first status.
    mutating func reconnected() { asked = false }

    /// A status's `privacyScreen`: true when the phone should ask for the
    /// curtain on this connection (its first status that knows of it, the
    /// choice on). One already lifted at the computer stays lifted.
    mutating func status(_ raw: String?, choice: Bool) -> Bool {
        state = raw.flatMap(ScreenPrivacyState.init(rawValue:))
        guard let state, !asked else { return false }
        asked = true
        return choice && state != .unsupported && state != .dismissed
    }

    /// The switch flipped: the curtain as the phone now expects it, until
    /// the computer's status says.
    mutating func flipped(_ on: Bool) {
        asked = true
        guard let s = state, s != .unsupported else { return }
        state = on ? .on : .off
    }
}

@MainActor @Observable
final class ScreenLiveModel: Identifiable {
    private unowned let app: AppModel
    /// Another paired computer's screen, beside the one on screen: its
    /// link, and its pairing's id. Nil: the computer on screen.
    @ObservationIgnored private let otherBackend: (any Backend)?
    @ObservationIgnored private let otherPairing: String?
    private var backend: (any Backend)? { otherBackend ?? app.api?.backend }

    /// The last JPEG frame of the display (dropped once video draws).
    private(set) var frame: UIImage?
    /// The display's size in Mac points: the coordinate space of input.
    /// A new size is a new target (another display, a window): the mouse
    /// mode's pointer starts again in its middle.
    private(set) var displaySize: CGSize = .zero {
        didSet {
            guard displaySize != oldValue else { return }
            // The same target counted at another scale keeps the pointer
            // where it is; only a new shape starts it again in the middle.
            if let p = Self.rescaled(cursor, from: oldValue, to: displaySize) {
                cursor = p
            } else {
                centerCursor()
            }
        }
    }

    /// `p` in `old` carried to `new`, when the two are one shape at two
    /// scales (frames sent smaller than the display); nil for a new shape.
    nonisolated static func rescaled(_ p: CGPoint, from old: CGSize, to new: CGSize) -> CGPoint? {
        guard old.width > 0, old.height > 0, new.width > 0, new.height > 0 else { return nil }
        let a = old.width / old.height, b = new.width / new.height
        guard abs(a - b) <= 0.02 * max(a, b) else { return nil }
        return CGPoint(x: p.x * new.width / old.width, y: p.y * new.height / old.height)
    }
    private(set) var displayId: Int?
    /// The Mac can make a display at the phone's shape (its status says so).
    private(set) var phoneDisplayOffered = false
    /// The picture is that display.
    private(set) var phoneDisplayShown = false
    /// The Mac takes the top row's sound, brightness and media keys.
    private(set) var mediaKeysOffered = false
    /// The Mac's menu bar and Dock, shown or auto-hidden (the Session
    /// sheet's switches); nil where the Mac can't say (Windows, Linux).
    private(set) var macChrome: ScreenMacChrome?
    @ObservationIgnored private var macChromeAsked = false
    /// The computer's monitors blacked out while the phone is on it.
    private(set) var privacy = ScreenPrivacyScreen()
    /// The room last told the Mac to make its display at ("Fit to phone
    /// screen"): what the picture's container measured, less the bars.
    private(set) var phoneCanvasTold: CGSize?
    /// The shape the picture is still laid out at while it moves onto, or
    /// off, the phone's display: the old shape until a frame of the new one
    /// is drawn, so the stage never shows the old picture stretched, or a
    /// black box, and then eases into the new shape (ScreenStage.morph).
    private(set) var shapeHold: CGSize?
    @ObservationIgnored private var shapeHoldEnd: Task<Void, Never>?
    @ObservationIgnored private var phoneFit = ScreenPhoneFit()
    @ObservationIgnored private var phoneReport: Task<Void, Never>?
    /// The Mac's display still not of the shape told it a while after
    /// (checkPhoneShape), and the shape already asked again for.
    @ObservationIgnored private var phoneShapeCheck: Task<Void, Never>?
    @ObservationIgnored private var phoneShapeRetried: CGSize?
    @ObservationIgnored private var phoneDisplayMacError: String?
    /// The computer's monitors when it has several to choose from (empty
    /// when it has one, or is a Biny that doesn't offer a choice).
    private(set) var displays: [ScreenDisplayChoice] = []
    /// The monitor the phone asked for; nil follows the computer's own pick.
    @ObservationIgnored private var chosenDisplayId: Int?
    /// The shown monitor's workspaces (a Linux desktop on Hyprland or Sway);
    /// empty where there are none to switch.
    private(set) var workspaces: [ScreenWorkspace] = []
    /// Host OS reported by status ("darwin", "windows", "linux"); nil on older servers.
    private(set) var hostPlatform: String?
    /// Host Linux desktop/compositor hint ("omarchy", "hyprland", "sway", "niri", "gnome", "kde").
    private(set) var hostDesktop: String?

    /// Display scaling mode (Fit / Fill / 1:1), persisted locally.
    static let scaleModeKey = ScreenScaleMode.key
    var scaleMode: ScreenScaleMode = UserDefaults.standard.string(forKey: ScreenScaleMode.key)
        .flatMap(ScreenScaleMode.init) ?? .fit {
        didSet {
            guard scaleMode != oldValue else { return }
            UserDefaults.standard.set(scaleMode.rawValue, forKey: Self.scaleModeKey)
        }
    }

    /// Bumped whenever the view should re-center at 1× for the active scale mode.
    var zoomResetNonce = 0

    func setScaleMode(_ mode: ScreenScaleMode) {
        guard scaleMode != mode else { return }
        scaleMode = mode
    }

    func cycleScaleMode() {
        scaleMode = scaleMode.next
    }

    func resetZoom() {
        zoomResetNonce &+= 1
    }

    /// User-selected shortcut preset (Auto / macOS / Windows / Linux · Omarchy), persisted locally.
    var shortcutPreset: ScreenShortcutPreset = UserDefaults.standard.string(forKey: ScreenShortcutPreset.key)
        .flatMap(ScreenShortcutPreset.init) ?? .auto {
        didSet {
            guard shortcutPreset != oldValue else { return }
            UserDefaults.standard.set(shortcutPreset.rawValue, forKey: ScreenShortcutPreset.key)
        }
    }

    func setShortcutPreset(_ preset: ScreenShortcutPreset) {
        guard shortcutPreset != preset else { return }
        shortcutPreset = preset
    }

    /// Resolved shortcut platform for `ScreenQuickRow` and `ScreenMoreKeys`.
    var resolvedShortcutPlatform: ScreenShortcutPlatform {
        shortcutPreset.resolve(
            hostPlatform: hostPlatform,
            hostDesktop: hostDesktop,
            windowCloseKind: windowCloseKind,
            hasWorkspaces: !workspaces.isEmpty,
            typeToUnlock: typeToUnlock
        )
    }

    /// Detected host platform (ignoring manual preset override), for Auto label hints.
    var detectedShortcutPlatform: ScreenShortcutPlatform {
        ScreenShortcutPreset.auto.resolve(
            hostPlatform: hostPlatform,
            hostDesktop: hostDesktop,
            windowCloseKind: windowCloseKind,
            hasWorkspaces: !workspaces.isEmpty,
            typeToUnlock: typeToUnlock
        )
    }

    // Window targets: the phone may watch and drive one app's window
    // instead of the whole desktop (`?window=` on the socket). Input
    // fractions are then fractions of the window, so nothing else changes.

    /// The Mac can stream a single window (older desktops can't: no picker).
    private(set) var windowsSupported = false
    /// The Mac takes the window orb's asks: an icons-only list and "back to
    /// the previous window" (Biny 0.4.1468 on).
    private(set) var windowOrbSupported = DevFlags.screenWindows != ""
    /// The window wall (the orb's upper half) is open.
    private(set) var windowWallOn = false
    /// The computer closes a window from the phone's x, and whose x it is:
    /// "mac" (top left, a Mac's close button) or "windows" (top right).
    /// Nil on a desktop that can't (before Biny 0.4.1470).
    private(set) var windowCloseKind: String? = DevFlags.screenWindowClose
    /// The computer brings a dock app's window forward, onto the phone's
    /// own display when that is the picture (Biny 0.4.1494 and later).
    private(set) var windowFocusSupported = DevFlags.screenWindows != ""
    /// Why the app last chosen in the dock didn't come where the phone
    /// looks; shown over the dock for a moment.
    private(set) var dockNotice: String?
    @ObservationIgnored private var dockCheck: Task<Void, Never>?
    /// Window lists that came back for the orb, counted.
    @ObservationIgnored private var orbListsSeen = 0
    /// The window the phone asked for; nil is the whole desktop. Kept while
    /// the Mac is locked (its status names no window then) and dropped only
    /// when the Mac says the window closed.
    private(set) var windowTarget: Int?
    /// The window the picture is right now, as the Mac reports it.
    private(set) var currentWindow: ScreenWindowInfo?
    /// The Mac's windows for the picker, front to back.
    private(set) var windowChoices: [ScreenWindowChoice] = []
    private(set) var windowsLoading = false
    private(set) var windowsError: String?
    /// True for a moment after the chosen window went away on the Mac.
    private(set) var windowClosedNotice = false
    /// The desktop's own size, remembered while a window fills the picture.
    private(set) var desktopSize: CGSize = .zero
    /// App icons seen in the window list, so the target button keeps one.
    @ObservationIgnored private var appIcons: [String: UIImage] = [:]
    @ObservationIgnored private var windowsTimeout: Task<Void, Never>?
    @ObservationIgnored private var windowNoticeTask: Task<Void, Never>?
    /// "jpeg", "video" (Chromium screen capture) or "video-jpeg" (video
    /// painted from the helper's screenshots).
    private(set) var mode = "jpeg"
    /// The Mac has a display and the helper app to drive it.
    private(set) var bound = false
    /// The socket is open.
    private(set) var connected = false
    private(set) var lastError: String?
    /// The Mac sits behind its lock screen: the picture is the lock screen
    /// and the password can unlock it from here.
    private(set) var locked = false
    /// Windows behind its lock screen (or a security prompt): nothing from
    /// here can see it or type into it, so the person is told to unlock it
    /// at the computer, and the picture comes back by itself once they have
    /// — the computer says so in every status while it lasts
    /// (X: @LinChristi58144).
    private(set) var unlockAtComputer = false
    static let unlockAtComputerText = String(localized: "Unlock it at the computer. The screen comes back here by itself.")
    /// A Linux computer's lock screen can't be shown, but it takes keys: the
    /// password typed blind on the keyboard here unlocks it (Discord: tangcuyu).
    private(set) var typeToUnlock = false
    static let typeToUnlockText = String(localized: "The lock screen can't be shown here. Type the password on the keyboard and press Return; the screen comes back by itself.")
    var unlockHint: String { typeToUnlock ? Self.typeToUnlockText : Self.unlockAtComputerText }
    var unlockStatus: String { typeToUnlock ? String(localized: "Locked — type the password to unlock") : String(localized: "Locked — unlock it at the computer") }
    private(set) var unlockState: ScreenUnlockState = .idle
    @ObservationIgnored private var rememberPending: String?
    @ObservationIgnored private var autoAttempt = false
    /// Gives up on an unlock the computer never answered (its reply went out
    /// on a socket that dropped, or an older desktop), so the card is never
    /// left spinning. Longer than the desktop's own 20s limit on the helper.
    @ObservationIgnored private var unlockWatchdog: Task<Void, Never>?
    /// The remembered password was tried for this lock already: a wrong one
    /// is not typed again and again.
    @ObservationIgnored private var autoUnlockTried = false
    /// Voice input, shared by the Screen tab and the full-screen page.
    let dictation = Dictation()
    /// True for a moment after the Mac's clipboard landed on the phone.
    private(set) var clipboardNotice = false
    @ObservationIgnored private var clipboardNoticeTask: Task<Void, Never>?

    private(set) var videoTrack: RTCVideoTrack?
    /// The Mac's sound, when the Mac sends it (older Macs don't).
    private(set) var audioTrack: RTCAudioTrack?

    static let soundMutedKey = "screen.soundMuted"
    /// Silence the Mac's sound on the phone. Kept across launches.
    var soundMuted = UserDefaults.standard.bool(forKey: ScreenLiveModel.soundMutedKey) {
        didSet {
            UserDefaults.standard.set(soundMuted, forKey: Self.soundMutedKey)
            audioTrack?.isEnabled = !soundMuted
        }
    }
    private(set) var rtcState = "idle"
    /// The video preset (Airhand's presets): a ceiling on pixels, frames
    /// and bits. Kept across launches; switched live.
    var quality = ScreenQuality.stored {
        didSet {
            guard quality != oldValue else { return }
            UserDefaults.standard.set(quality.rawValue, forKey: ScreenQuality.key)
            if quality != .saver { UserDefaults.standard.set(quality.rawValue, forKey: ScreenQuality.lastFullKey) }
            if !settingPicture { sendQuality(["quality": qualityJSON]) }
        }
    }
    /// The preset's size is held: a slow link costs frames, not sharpness
    /// (the session's HD and Native, Discord: Axel Burks).
    private(set) var qualityHold = UserDefaults.standard.bool(forKey: ScreenQuality.holdKey)
    @ObservationIgnored private var settingPicture = false
    var qualityJSON: JSONValue { quality.json(hold: qualityHold) }

    /// The session's Picture choice: a preset, held or left to the link.
    func setPicture(_ q: ScreenQuality, hold: Bool) {
        guard q != quality || hold != qualityHold else { return }
        settingPicture = true
        qualityHold = hold
        UserDefaults.standard.set(hold, forKey: ScreenQuality.holdKey)
        quality = q
        settingPicture = false
        sendQuality(["quality": qualityJSON])
    }
    /// The Mac encoder's own numbers, every couple of seconds while video streams.
    private(set) var link: ScreenLinkStats?
    var videoReady = false
    var rtcActive: Bool { rtcState == "connected" && videoTrack != nil && videoReady }
    /// Something to draw: a JPEG or the live track.
    var hasPicture: Bool { frame != nil || rtcActive }

    @ObservationIgnored private var rtc: BrowserRTC?
    @ObservationIgnored private var rtcAttempts = 0
    @ObservationIgnored private var rtcRetry: Task<Void, Never>?
    @ObservationIgnored private var videoWatchdog: Task<Void, Never>?
    @ObservationIgnored private var rtcConnectWatchdog: Task<Void, Never>?
    @ObservationIgnored private var rtcDisconnectWatchdog: Task<Void, Never>?
    @ObservationIgnored private var boundWatchdog: Task<Void, Never>?
    @ObservationIgnored private var rtcHealthyAt: Date?
    @ObservationIgnored private var socket: (any BackendSocket)?
    @ObservationIgnored private var socketLoop: Task<Void, Never>?
    @ObservationIgnored private var redialToken: UUID?
    @ObservationIgnored private var reconnectBackoff: Task<Void, Never>?
    @ObservationIgnored private var redialedAt: Date = .distantPast
    @ObservationIgnored private var lastForceReconnectAt: Date = .distantPast
    @ObservationIgnored private var inputWatch = ScreenInputWatch()
    @ObservationIgnored private var rtcInputFailures = 0
    @ObservationIgnored private var holders = 0
    @ObservationIgnored private var pendingDisconnect: Task<Void, Never>?
    /// The window list was asked for while the socket was down: ask again
    /// once it is back.
    @ObservationIgnored private var windowsPending = false
    @ObservationIgnored private var decoding = false
    @ObservationIgnored private var pendingFrame: String?
    @ObservationIgnored private var pendingFrameData: Data?
    @ObservationIgnored private var pendingSeq: Int?
    @ObservationIgnored private var scrollRemainder = CGVector(dx: 0, dy: 0)
    @ObservationIgnored private var lastFrameAt: Date?
    /// The still pictures' bytes over the last few seconds: the link's
    /// speed when no video reports one (a relay, Discord: Axel Burks).
    @ObservationIgnored private var stillBytes: [(at: Date, bytes: Int)] = []
    private(set) var stillKbps = 0
    /// The device pixels the picture is shown in, zoom included: the Mac
    /// sends no more than that (and refines the still picture after).
    @ObservationIgnored private var viewPixels: CGSize?
    @ObservationIgnored private var viewReport: Task<Void, Never>?
    /// Removed with the model: a block observer stays registered until
    /// removed, so every model ever made (one per chat opened) still ran its
    /// blocks on each settings write and keyboard move (postmortem/386).
    @ObservationIgnored private let lifeObservers = ObserverTokens()
    /// The picture stands still while the computer is still sending
    /// (ScreenFreezeWatch): shown on the picture, and rebuilt if it lasts.
    private(set) var frozen: ScreenFreezeWatch.State?
    @ObservationIgnored private var freeze = ScreenFreezeWatch()
    @ObservationIgnored private var freezeLoop: Task<Void, Never>?
    /// The video frames the stage put on screen (its surfaces count them).
    let videoCounter = ScreenVideoCounter()
    @ObservationIgnored private var videoCounted = 0
    @ObservationIgnored private var rebuiltAt: Date?
    /// The freeze the last rebuild was for, and how many it has had: the
    /// first rebuilds the video, the next the whole link.
    @ObservationIgnored private var rebuiltFor: (since: Date, count: Int)?
    /// Bumped by a rebuild: the stage makes its video surface anew, as
    /// leaving the Screen page and opening it again did.
    private(set) var surfaceEpoch = 0
    /// Bumped by each new video track.
    private(set) var videoTrackSerial = 0
    /// The video now and the surface it is to be drawn on: the stage shows
    /// the video over the still only once a frame of this one was drawn.
    var videoKey: String { "\(videoTrackSerial).\(surfaceEpoch)" }
    /// Lines for the computer's log said while no socket was up.
    @ObservationIgnored private var computerLog: [String] = []
    @ObservationIgnored private var reportedAt = Date.distantPast
    @ObservationIgnored private var reportedPictures = 0

    // Mouse mode: the phone is a trackpad driving a pointer drawn over the
    // picture, for a desktop too small to hit with a fingertip.

    static let mouseModeKey = "screen.mouseMode"
    /// Mouse mode's scroll direction; natural (the content follows the
    /// fingers) unless turned off.
    static let naturalScrollKey = "screen.naturalScroll"
    /// "Fit to phone screen" (Settings): the Mac shows the phone a display it
    /// makes at the phone's shape, an extra one beside its own, so the
    /// picture fills the phone instead of sitting in black bars. On by
    /// default, as Nimvo makes its display the moment the phone connects;
    /// the Mac takes the display away when it goes off or the phone leaves
    /// (electron/screen-phone-display.ts).
    static let fitPhoneKey = "screen.fitPhone"
    /// The trackpad under the picture (mouse mode, upright): on unless shut
    /// with its ×; the mode button's long press brings it back.
    static let padKey = "screen.trackpad"
    static let fitPhoneDefault = true
    /// Why the Mac couldn't, the last time it was asked (Settings shows it).
    static let fitPhoneErrorKey = "screen.fitPhoneError"
    /// Read as @AppStorage reads it (bool(forKey:)), so the page and the
    /// model agree: a launch argument's "NO" is a string, which `as? Bool`
    /// took for unset (fit on) while the page's toggle read it off.
    static var fitPhone: Bool {
        UserDefaults.standard.object(forKey: fitPhoneKey) == nil ? fitPhoneDefault : UserDefaults.standard.bool(forKey: fitPhoneKey)
    }
    /// How much room the phone's display gives (ScreenFitSize's raw value).
    static let fitSizeKey = "screen.fitPhoneSize"
    static var fitSize: ScreenFitSize { UserDefaults.standard.string(forKey: fitSizeKey).flatMap(ScreenFitSize.init) ?? .balanced }
    #if DEBUG
    private static var devFlipStarted = false
    #endif
    static var naturalScroll: Bool { UserDefaults.standard.object(forKey: naturalScrollKey) as? Bool ?? true }
    private static let mouseHintKey = "screen.mouseHintSeen"
    private static let touchHintKey = "screen.touchHintSeen"

    /// Fingers move a pointer rather than touching where they land. Kept
    /// across launches; touch is the default.
    var mouseMode = UserDefaults.standard.bool(forKey: ScreenLiveModel.mouseModeKey) || DevFlags.screenMouse == "1" || DevFlags.screenMouse == "cursor" {
        didSet {
            guard mouseMode != oldValue else { return }
            UserDefaults.standard.set(mouseMode, forKey: Self.mouseModeKey)
            // The phone draws the pointer now (or stops): the Mac hides
            // its own, so there is one pointer, the one under the finger.
            sendMouseMode()
            if mouseMode {
                centerCursor()
                if !UserDefaults.standard.bool(forKey: Self.mouseHintKey) { showMouseHint() } else { dismissMouseHint() }
            } else {
                dismissMouseHint()
                scrollInfo = nil
                offerHint()
            }
        }
    }
    // The phone's keyboard never comes up or goes away on its own when the
    // computer's focus moves — it is always opened and closed by hand.

    /// The full-screen page's bar is down over the picture (its handle
    /// tapped). Kept here, not in the page: the page is taken down and put
    /// back under a sheet it opened (jym's phone), and the bar must not
    /// go with it.
    var fullBarShown = DevFlags.screenChrome

    /// The phone's keyboard is up, typing on the computer directly.
    var keyboardShown = false {
        didSet { if keyboardShown && localInputShown { localInputShown = false } }
    }
    /// Bottom local text input bar is open for composing/editing before sending.
    static let localInputEnterKey = "screen.localInputSendEnter"
    var localInputShown = false {
        didSet { if localInputShown && keyboardShown { keyboardShown = false } }
    }
    /// Unsent draft held in the bottom local text input bar.
    var localInputDraft = ""
    /// True while either the direct keyboard or local text input bar is open.
    var anyKeyboardShown: Bool { keyboardShown || localInputShown }
    /// The keyboard over the picture's bottom: which end of the computer's
    /// screen shows above it. Its bottom, where a chat's or a terminal's
    /// field sits, unless the click that brought the keyboard was up top;
    /// the keys bar's button flips it, as Yosei's (recording, 2026-12-07).
    var keyboardShowsBottom = true
    /// The shown picture has part of it under the keyboard: the flip
    /// button is there only then.
    var keyboardCovers = false
    /// How much of the picture's height is in sight above the keyboard
    /// (0–1): the end switch's frame.
    var keyboardSeen: CGFloat = 1
    /// How far down the computer's screen (0–1) the last click landed:
    /// the field the keyboard most likely came up for.
    private(set) var lastClickY: CGFloat?
    /// The Mac's keyboard focus is in a password field.
    private(set) var focusSecure = false
    /// The keyboard bars on screen, newest last: only the frontmost one
    /// (the full-screen page over the Screen tab) holds the keyboard.
    private(set) var keyboardOwners: [UUID] = []

    func claimKeyboard(_ id: UUID) {
        keyboardOwners.removeAll { $0 == id }
        keyboardOwners.append(id)
    }

    func releaseKeyboard(_ id: UUID) {
        keyboardOwners.removeAll { $0 == id }
    }

    /// The keyboard button: open or close it by hand.
    func toggleKeyboard() {
        if !keyboardShown { localInputShown = false }
        keyboardShown.toggle()
    }

    /// Toggle the bottom local text input bar (mutually exclusive with direct typing).
    func toggleLocalInput() {
        if !localInputShown { keyboardShown = false }
        localInputShown.toggle()
    }

    private func noteFocus(_ json: JSONValue) {
        let editable = json["editable"]?.bool ?? false
        focusSecure = editable && (json["secure"]?.bool ?? false)
    }

    /// A screen this short (an iPhone turned sideways) has no room for the
    /// keyboard and the picture both: the keyboard took all of it and the
    /// picture shrank to nothing, a black screen (Discord: jym). There it
    /// comes up only by hand.
    static let keyboardMinHeight: CGFloat = 500
    private static var roomForKeyboard: Bool {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        guard let scene = scenes.first(where: { $0.activationState == .foregroundActive }) ?? scenes.first else { return true }
        let ok = scene.coordinateSpace.bounds.height >= keyboardMinHeight
        if !ok { Log.view.info("screen keyboard: not up by itself, the screen is too short for it and the picture") }
        return ok
    }

    /// The phone turned sideways under the keyboard: it goes away, whether
    /// it came up by itself or by hand, since there it covers all but a
    /// sliver of the picture (Discord: jym's video). Raised again by hand
    /// sideways, it stays.
    func screenResized() {
        guard anyKeyboardShown, !Self.roomForKeyboard else { return }
        keyboardShown = false
        localInputShown = false
    }

    private func sendMouseMode() {
        guard connected else { return }
        sendOnSocket(["type": "mouse_mode", "on": .bool(mouseMode)])
    }

    /// The pointer, in display points (the input space); always inside it.
    private(set) var cursor: CGPoint = .zero
    /// What the Mac's cursor looks like now (an I-beam over text, a hand
    /// over a link…), drawn as the pointer; nil until the Mac says.
    private(set) var cursorShape: ScreenCursorShape?
    /// The Mac says its picture has no cursor of its own (`pointer`
    /// {phone: true}): only then is the pointer drawn here, so there is
    /// never a second one. A Mac that never says (an older one, or a
    /// capture that can't leave it out) keeps its own as the pointer.
    /// The stand-in Mac of the UI tests leaves it out.
    private(set) var phoneDrawsPointer = DevFlags.screenMouse != ""
    /// The gestures card, the first time mouse mode comes on.
    private(set) var mouseHintShown = false
    @ObservationIgnored private var mouseHintTask: Task<Void, Never>?
    /// A pointer move not yet sent: moves go at most ~60 times a second,
    /// the latest position winning.
    @ObservationIgnored private var movePending = false
    @ObservationIgnored private var lastMoveSent: CFTimeInterval = 0
    @ObservationIgnored private var inputSeq = 0
    @ObservationIgnored private var buttonHeld = false
    /// The scrollbar under the pointer on the computer (mouse mode), for
    /// the edge strip to mirror; nil while none is known, and the strip is
    /// a trackpad's edge. Only the strip reads it.
    private(set) var scrollInfo: ScreenScrollInfo?
    /// Scrolling not yet sent: like moves, at most one message a frame
    /// (~60 a second), the steps between added up and the last target kept.
    @ObservationIgnored private var scrollAt: CGPoint?
    @ObservationIgnored private var scrollTarget: Double?
    @ObservationIgnored private var lastScrollSent: CFTimeInterval = 0
    @ObservationIgnored private var scrollFlush: Task<Void, Never>?
    @ObservationIgnored private var moveFlush: Task<Void, Never>?

    init(app: AppModel, computer: String? = nil) {
        self.app = app
        otherPairing = computer
        otherBackend = computer.flatMap { app.backend(on: $0) }
        // In the background the picture is not seen: the Mac drops to a
        // few frames a second instead of streaming at full rate.
        let center = NotificationCenter.default
        lifeObservers.tokens = [
            center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.sendQuality(["background": .bool(true)]) }
            },
            center.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.handleForeground() }
            },
            // "Fit to phone screen" switched in Settings while the screen is open.
            center.addObserver(forName: UserDefaults.didChangeNotification, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.syncPhoneDisplay() }
            },
            // The software keyboard up or down (see ScreenPhoneFit.keyboardUp).
            center.addObserver(forName: UIResponder.keyboardWillChangeFrameNotification, object: nil, queue: .main) { [weak self] n in
                let end = (n.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue
                MainActor.assumeIsolated { self?.noteSoftKeyboard(end) }
            },
            center.addObserver(forName: UIResponder.keyboardWillHideNotification, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.noteSoftKeyboard(nil) }
            },
        ]
        #if DEBUG
        if DevFlags.screenMouse == "1" { showMouseHint() }
        // BINY_DEV_FIT_PHONE_FLIP=<seconds>: "Fit to phone screen" switched
        // every so often while the screen shows (a recording of the switch).
        // Once per process: the app holds more than one model, and each
        // flipping it would switch it straight back.
        if let s = ProcessInfo.processInfo.environment["BINY_DEV_FIT_PHONE_FLIP"].flatMap(Double.init), s > 0, !Self.devFlipStarted {
            Self.devFlipStarted = true
            Task { @MainActor in
                for _ in 0..<4 {
                    try? await Task.sleep(for: .seconds(s))
                    UserDefaults.standard.set(!Self.fitPhone, forKey: Self.fitPhoneKey)
                }
            }
        }
        #endif
    }

    /// The status line's word on the picture: the display's size, and once
    /// video streams the rate it arrives at; `detail` spells out codec,
    /// frame rate, quantizer and whether the link went through a relay.
    func pictureStatus(detail: Bool) -> String {
        let size = displaySize
        let dims = size.width > 0 ? "\(Int(size.width)) × \(Int(size.height))" : String(localized: "Display")
        guard rtcActive else {
            guard stillKbps > 0, let at = stillBytes.last?.at, Date().timeIntervalSince(at) < 5 else { return dims }
            return "\(dims) · \(ScreenLinkStats.rate(stillKbps))"
        }
        guard let link else { return String(localized: "\(dims) · Live") }
        return detail ? link.detail : "\(dims) · \(link.brief)"
    }

    // MARK: - Lifetime

    /// A view that shows the screen came up; the first one opens the socket.
    func retain() {
        holders += 1
        pendingDisconnect?.cancel()
        pendingDisconnect = nil
        if holders == 1 {
            connect()
            ScreenAwake.hold(true)
        }
    }

    /// …and went away; the last one closes it — a moment later, so a view
    /// that steps aside for a sheet (the window picker, on iPad) and comes
    /// straight back keeps the picture and the socket instead of
    /// reconnecting under the sheet.
    func release() {
        let had = holders
        holders = max(0, holders - 1)
        guard holders == 0 else { return }
        // Watching a build or a log with no hand on the phone: it must not
        // dim and lock under the computer's screen.
        if had == 1 { ScreenAwake.hold(false) }
        pendingDisconnect?.cancel()
        pendingDisconnect = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(1.5))
            guard let self, !Task.isCancelled, holders == 0 else { return }
            pendingDisconnect = nil
            // No page has held it for a while: the computer's page is gone.
            disconnect(leaving: true)
        }
    }

    func reconnect(leaving: Bool = false) {
        disconnect(leaving: leaving)
        #if DEBUG
        if DevFlags.screenWindows != "" { debugReconnect(); return }
        #endif
        if holders > 0 { connect() }
    }

    /// What is shown, picked again in Control: a new link for it. A picture
    /// that had stopped coming used to stay stuck however often its window
    /// was picked (Discord: jym).
    private func restartPicture(_ what: String) {
        Log.view.info("screen: \(what) picked again; starting its picture over")
        reconnect()
    }

    /// Show another of the computer's monitors: leaves any virtual phone
    /// display immediately and reopens on the chosen physical display (Discord: 思维怪怪).
    func choose(display id: Int) {
        let wasFit = Self.fitPhone || phoneDisplayShown
        if wasFit {
            UserDefaults.standard.set(false, forKey: Self.fitPhoneKey)
        }
        guard wasFit || id != displayId else { restartPicture("display \(id)"); return }
        chosenDisplayId = id
        displayId = id
        displaySize = .zero
        reconnect(leaving: wasFit)
    }

    /// Watch and drive one window: the socket reopens on it.
    func choose(window choice: ScreenWindowChoice) {
        guard choice.id != windowTarget else { restartPicture("window \(choice.id)"); return }
        windowTarget = choice.id
        if let icon = choice.icon { appIcons[choice.bundleId ?? choice.app] = icon }
        currentWindow = nil
        displaySize = choice.width > 0 && choice.height > 0
            ? CGSize(width: choice.width, height: choice.height) : .zero
        reconnect()
    }

    /// A link the Mac is opening in its browser for this sheet; nil once
    /// the Mac has answered.
    private(set) var openingLink: URL?

    enum OpenLinkResult { case opened, unsupported, failed(String) }

    /// The tab of the computer's Chrome the link opened in, when its Chrome
    /// Relay is connected: the sheet then shows that tab alone, driven like
    /// a browser of this device's own (the Remote Browser), not the screen.
    private(set) var chromeTab: Int?

    /// Opens link in the Mac's own browser, where its sign-ins and its
    /// localhost are, and once the Mac names the window the link landed in,
    /// the picture is that window alone (the whole desktop when it can't
    /// tell). `.unsupported`: the Mac's Biny predates it.
    func openOnComputer(_ link: URL) async -> OpenLinkResult {
        guard let backend else { return .failed(String(localized: "Not connected to the computer.")) }
        openingLink = link
        defer { if openingLink == link { openingLink = nil } }
        let r: HTTPResponse
        do {
            r = try await backend.post("/api/herdr/open-url", json: ["url": .string(link.absoluteString), "chrome": .bool(true)])
        } catch {
            return .failed(error.localizedDescription)
        }
        guard r.status != 404, let json = r.json, json.object != nil else { return .unsupported }
        guard r.isOK else { return .failed(json["error"]?["message"]?.string ?? "HTTP \(r.status)") }
        guard openingLink == link else { return .opened } // the sheet moved on
        if let tab = json["chrome"]?["tabId"]?.double, tab > 0 {
            chromeTab = Int(tab)
            return .opened
        }
        if let w = json["window"].flatMap(ScreenWindowInfo.init), w.id > 0 {
            if w.id != windowTarget {
                windowTarget = w.id
                currentWindow = w
                displaySize = .zero
                reconnect()
            }
        }
        return .opened
    }

    /// Back to a whole display (this one, or the one shown now).
    func chooseDesktop(display id: Int? = nil) {
        let wasFit = Self.fitPhone || phoneDisplayShown
        if wasFit {
            UserDefaults.standard.set(false, forKey: Self.fitPhoneKey)
        }
        guard wasFit || windowTarget != nil || (id != nil && id != displayId) else { restartPicture("the desktop"); return }
        windowTarget = nil
        currentWindow = nil
        if let id {
            chosenDisplayId = id
            displayId = id
            displaySize = .zero
        } else {
            chosenDisplayId = nil
            displaySize = wasFit ? .zero : desktopSize
        }
        reconnect(leaving: wasFit)
    }

    /// Switch to the Mac's virtual display shaped to this device (Discord: 思维怪怪).
    func chooseFitPhone() {
        let wasWindow = windowTarget != nil
        let wasOff = !Self.fitPhone
        UserDefaults.standard.set(true, forKey: Self.fitPhoneKey)
        chosenDisplayId = nil
        if wasWindow {
            windowTarget = nil
            currentWindow = nil
            displaySize = .zero
            reconnect()
            return
        }
        if wasOff || !phoneDisplayShown {
            phoneFit.sent = nil
            syncPhoneDisplay()
        }
    }

    /// The app icon for a window the picture may show (from the last list).
    func icon(forWindow id: Int) -> UIImage? {
        if let choice = windowChoices.first(where: { $0.id == id }), let icon = choice.icon { return icon }
        guard let w = currentWindow, w.id == id else { return nil }
        return appIcons[w.bundleId ?? w.app]
    }

    /// The window being shown or asked for, by app and title.
    var targetWindowName: (app: String, title: String)? {
        guard let id = windowTarget else { return nil }
        if let w = currentWindow, w.id == id { return (w.app, w.title) }
        if let c = windowChoices.first(where: { $0.id == id }) { return (c.app, c.title) }
        return (String(localized: "Window"), "")
    }

    /// The Control picker is up. Kept here, not in a view's @State, and
    /// drawn as a panel inside the page rather than presented as a sheet:
    /// a sheet hangs off a chain of UIKit presentations (the chats list's
    /// page sheet or cover, the full-screen cover, the picker), and any
    /// rebuild or size-class flip along it tore the picker down a moment
    /// after it came up, again and again (Discord: jym; postmortem 350).
    /// A panel in the page's own tree has nothing above it to take it away.
    /// Which page it is up on: the Screen page and the full-screen page
    /// over it share this model, and each draws its own panel. Never closed
    /// by a page's onDisappear, which a re-render fires too.
    private(set) var targetPickerOn: ScreenPickerHost?

    func openTargetPicker(on host: ScreenPickerHost) {
        guard targetPickerOn != host else { return }
        Log.view.info("screen: Control picker shown (\(host))")
        targetPickerOn = host
        // The picker covers the keys; the phone's keyboard goes with them.
        keyboardShown = false
        localInputShown = false
        requestWindows()
    }

    func closeTargetPicker() {
        guard let host = targetPickerOn else { return }
        Log.view.info("screen: Control picker gone (\(host))")
        targetPickerOn = nil
    }

    /// Ask the Mac for its windows; the answer arrives as `windows`.
    func requestWindows() {
        guard windowsSupported || DevFlags.screenWindows != "" else { return }
        #if DEBUG
        if DevFlags.screenWindows != "" || (DevFlags.screenMouse != "" && socket == nil) { debugDeliverWindows(); return }
        #endif
        windowsLoading = true
        windowsError = nil
        windowsTimeout?.cancel()
        if socket != nil, connected {
            windowsPending = false
            sendOnSocket(["type": "windows"])
        } else {
            // Reconnecting: ask as soon as the socket is back rather than
            // leaving the picker with "Not connected".
            windowsPending = true
        }
        windowsTimeout = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(8))
            guard let self, !Task.isCancelled, windowsLoading else { return }
            windowsLoading = false
            let unsent = windowsPending
            windowsPending = false
            if windowChoices.isEmpty {
                windowsError = unsent
                    ? String(localized: "Not connected to the computer.")
                    : String(localized: "The computer didn't answer.")
            }
        }
    }

    /// The window orb's list: icons only, quick to make; asked again while
    /// the orb is up, so its two apps follow what happens on the Mac. Icons
    /// come only while an app is missing one. Pass `fresh: true` after an
    /// optimistic reorder so the server never answers `unchanged: true`.
    func requestOrbWindows(fresh: Bool = false) {
        guard windowOrbSupported, windowTarget == nil else { return }
        #if DEBUG
        if DevFlags.screenWindows != "" { if windowChoices.isEmpty { debugDeliverWindows() }; return }
        #endif
        guard socket != nil, connected else { return }
        let icons = windowChoices.isEmpty || windowChoices.contains { $0.icon == nil && appIcons[$0.appKey] == nil }
        var msg: [String: JSONValue] = ["type": "windows", "light": .bool(true), "icons": .bool(icons)]
        if fresh { msg["fresh"] = .bool(true) }
        sendOnSocket(.object(msg))
    }

    /// The orb's lower half: the app the focus was in before comes back.
    func focusPrevious() {
        guard let prev = ScreenWindowOrb.previous(windowChoices) else { return }
        Log.view.info("screen: back to the previous window (\(prev.app))")
        #if DEBUG
        if DevFlags.screenWindows != "" { debugBringForward(prev.id); return }
        #endif
        sendOnSocket(["type": "focus_previous"])
        // Shown at once; the Mac's list after it says how it really is.
        bringForward(prev.id)
    }

    /// One of the wall's windows comes forward.
    func bringForward(window id: Int) {
        #if DEBUG
        if DevFlags.screenWindows != "" { debugBringForward(id); return }
        #endif
        focus(window: id)
        bringForward(id)
        Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(450))
            self?.requestOrbWindows(fresh: true)
        }
    }

    /// An app chosen in the laptop's dock. Then the Mac's list says whether
    /// its window really came to the front where the phone looks: a Mac on
    /// a Biny from before the dock ignores the ask, and one before 0.4.1491
    /// raised the window on its own display, out of the phone's picture
    /// ("我滑动并点击了…它并没有切换到对应的应用啊", 2026-12-03).
    func open(dockApp c: ScreenWindowChoice) {
        Log.view.info("screen: dock opens \(c.app)")
        dockCheck?.cancel()
        dockNotice = nil
        if windowTarget != nil {
            choose(window: c)
            return
        }
        #if DEBUG
        if DevFlags.screenWindows != "" {
            debugBringForward(c.id)
            if ProcessInfo.processInfo.environment["BINY_DEV_DOCK_FAIL"] != nil { noteDock(Self.dockMiss(app: c.app, supported: false)) }
            return
        }
        #endif
        focus(window: c.id)
        bringForward(c.id)
        let id = c.id, app = c.app
        // A Mac that can't list its windows for the orb is on a Biny from
        // before 0.4.1468: at best it raises the window on its own display.
        guard windowOrbSupported else {
            if !windowFocusSupported { noteDock(Self.dockMiss(app: app, supported: false)) }
            return
        }
        dockCheck = Task { @MainActor [weak self] in
            for wait in [600, 900, 1500] {
                try? await Task.sleep(for: .milliseconds(wait))
                guard let self, !Task.isCancelled else { return }
                let seen = orbListsSeen
                requestOrbWindows(fresh: true)
                for _ in 0..<20 where orbListsSeen == seen {
                    try? await Task.sleep(for: .milliseconds(50))
                }
                guard !Task.isCancelled, orbListsSeen != seen else { continue }
                guard let w = windowChoices.first(where: { $0.id == id }) else { return }
                if Self.dockLanded(w, phoneDisplay: phoneDisplayShown ? displayId : nil) { return }
            }
            guard let self, !Task.isCancelled, orbListsSeen > 0 else { return }
            noteDock(Self.dockMiss(app: app, supported: windowFocusSupported))
        }
    }

    /// The window is in front, and on the display the phone shows.
    nonisolated static func dockLanded(_ w: ScreenWindowChoice, phoneDisplay: Int?) -> Bool {
        guard w.focused else { return false }
        guard let want = phoneDisplay, let on = w.displayId else { return true }
        return on == want
    }

    nonisolated static func dockMiss(app: String, supported: Bool) -> String {
        supported
            ? String(localized: "Couldn't bring \(app) here")
            : String(localized: "Update Biny on the computer to open apps from here")
    }

    private func noteDock(_ text: String) {
        Log.view.info("screen: dock: \(text)")
        dockNotice = text
        Haptics.notify(.warning)
        dockCheck = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(3200))
            guard !Task.isCancelled else { return }
            self?.dockNotice = nil
        }
    }

    /// A window's x: the computer closes it as its own close button would
    /// (Discord: Been). It leaves the list at once; the computer's list a
    /// moment later says how it really went (a document asking to save
    /// keeps its window, and it comes back).
    func close(window id: Int) {
        guard windowCloseKind != nil else { return }
        Log.view.info("screen: close window \(id)")
        withAnimation(Motion.settle) { windowChoices.removeAll { $0.id == id } }
        #if DEBUG
        if DevFlags.screenWindows != "" { return }
        #endif
        sendOnSocket(["type": "close_window", "id": .number(Double(id))])
        Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(700))
            guard let self else { return }
            if windowWallOn || targetPickerOn != nil { requestWindows() } else { requestOrbWindows(fresh: true) }
        }
    }

    /// The list as it will be once `id` is in front: it first, focused.
    private func bringForward(_ id: Int) {
        guard let i = windowChoices.firstIndex(where: { $0.id == id }) else { return }
        windowChoices = ScreenWindowOrb.forward(windowChoices, at: i)
    }

    #if DEBUG
    private func debugBringForward(_ id: Int) { bringForward(id) }
    #endif

    func openWindowWall() {
        guard !windowWallOn else { return }
        Log.view.info("screen: window wall shown")
        windowWallOn = true
        keyboardShown = false
        localInputShown = false
        requestWindows()
    }

    func closeWindowWall() {
        guard windowWallOn else { return }
        Log.view.info("screen: window wall gone")
        windowWallOn = false
    }

    /// Pull to refresh: ask, and wait for the answer (or give up).
    func refreshWindows() async {
        requestWindows()
        for _ in 0..<90 where windowsLoading {
            try? await Task.sleep(for: .milliseconds(100))
        }
    }

    private func receiveWindows(_ json: JSONValue) {
        let light = json["light"]?.bool == true
        if light && json["unchanged"]?.bool == true {
            Task { @MainActor [weak self] in
                self?.orbListsSeen += 1
            }
            return
        }
        let list = json["windows"]?.array ?? []
        let error = json["error"]?.string
        Task { @MainActor [weak self] in
            let choices = await Task.detached(priority: .userInitiated) {
                list.compactMap(ScreenWindowChoice.init(decoding:))
            }.value
            guard let self else { return }
            if light {
                // The orb's list: the order and the front window, with the
                // snapshots and icons already here kept.
                guard error == nil else { return }
                orbListsSeen += 1
                let old = Dictionary(windowChoices.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
                let merged = choices.map { c in
                    c.with(icon: c.icon ?? old[c.id]?.icon ?? appIcons[c.appKey], thumb: old[c.id]?.thumb)
                }
                for c in merged { if let icon = c.icon { appIcons[c.appKey] = icon } }
                if merged != windowChoices { windowChoices = merged }
                return
            }
            windowsTimeout?.cancel()
            windowChoices = choices
            for c in choices { if let icon = c.icon { appIcons[c.bundleId ?? c.app] = icon } }
            windowsError = choices.isEmpty ? error : nil
            windowsLoading = false
        }
    }

    private func noteWindowClosed() {
        windowTarget = nil
        currentWindow = nil
        windowClosedNotice = true
        Haptics.notify(.warning)
        windowNoticeTask?.cancel()
        windowNoticeTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(2800))
            guard !Task.isCancelled else { return }
            self?.windowClosedNotice = false
        }
    }

    private var socketPath: String {
        // ack=1: each JPEG drawn is acked, so the computer sends only the
        // newest frames (screen-frame-flow.ts), and says it is alive (pulse).
        // bin=1: raw JPEG frames prefixed with 9-byte binary header (no base64).
        var query: [String] = ["ack=1", "bin=1"]
        if let id = chosenDisplayId { query.append("display=\(id)") }
        if let id = windowTarget { query.append("window=\(id)") }
        if let fit = fitQuery { query.append(fit) }
        return "/ws/screen?" + query.joined(separator: "&")
    }

    /// "Fit to phone screen" asked with the socket itself (`?fit=WxH`): the
    /// Mac makes the phone's display before its first status and picture
    /// (screen-live.ts FIT_FIRST_WAIT_MS), so the screen opens fitted
    /// instead of showing the Mac's own display in black bars for the 3–5 s
    /// the display takes, then jumping. The stage's room, else the one a
    /// stage last had in a window of this size. The ask after the status
    /// still goes (a Mac that doesn't know `fit` makes it then).
    private var fitQuery: String? {
        guard Self.fitPhone, windowTarget == nil else { return nil }
        let window = ScreenFullView.keyWindow?.bounds.size
        guard let canvas = phoneFit.canvas ?? window.flatMap({ Self.rememberedCanvas(window: $0) }) else { return nil }
        let p = Self.fitSize.points(for: canvas)
        return "fit=\(Int(p.width))x\(Int(p.height))"
    }

    private static let fitCanvasKey = "screen.fitPhoneCanvas"

    /// The stage's room last noted in a window of `window`'s size ("WxH@WxH").
    static func rememberedCanvas(window: CGSize, in d: UserDefaults = .standard) -> CGSize? {
        guard let v = d.string(forKey: fitCanvasKey) else { return nil }
        let parts = v.split(separator: "@").map { $0.split(separator: "x").compactMap { Double($0) } }
        guard parts.count == 2, parts[0].count == 2, parts[1].count == 2,
              abs(parts[1][0] - Double(window.width.rounded())) < 1, abs(parts[1][1] - Double(window.height.rounded())) < 1,
              parts[0][0] >= 100, parts[0][1] >= 100 else { return nil }
        return CGSize(width: parts[0][0], height: parts[0][1])
    }

    static func rememberCanvas(_ canvas: CGSize, window: CGSize, in d: UserDefaults = .standard) {
        d.set("\(Int(canvas.width))x\(Int(canvas.height))@\(Int(window.width.rounded()))x\(Int(window.height.rounded()))", forKey: fitCanvasKey)
    }

    /// The tunnel came back or switched between relay and LAN: wake any
    /// reconnect backoff immediately instead of waiting up to 8s.
    private func tunnelMoved() {
        redialedAt = Date()
        reconnectBackoff?.cancel()
        if holders > 0, socketLoop == nil { connect() }
    }

    /// Returning from background: resume full frame rate, request an immediate
    /// keyframe, wake any stalled reconnect, and probe liveness so a dead
    /// DataChannel or half-open socket recovers automatically before a click.
    private func handleForeground() {
        guard holders > 0 else { return }
        if socket == nil || !connected {
            tunnelMoved()
            return
        }
        sendQuality(["background": .bool(false), "refresh": .bool(true)])
        if bound {
            probeInput(viaRTC: rtcState == "connected" && !inputWatch.rtcInputBypassed)
        }
    }

    private func watchBound() {
        boundWatchdog?.cancel()
        boundWatchdog = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(6))
            guard let self, !Task.isCancelled, connected, !bound, holders > 0 else { return }
            forceReconnect(reason: "no initial status after 6s")
        }
    }

    private func connect() {
        guard socketLoop == nil, let backend else { return }
        lastError = nil
        unlockAtComputer = false
        typeToUnlock = false
        if redialToken == nil {
            redialToken = app.onRedial { [weak self] in self?.tunnelMoved() }
        }
        socketLoop = Task { [weak self] in
            var attempt = 0
            while !Task.isCancelled {
                guard let self else { return }
                var connectedAt: Date?
                do {
                    let s = try await backend.socket(path: socketPath)
                    socket = s
                    connected = true
                    connectedAt = Date()
                    buttonHeld = false
                    inputWatch.resetForSocket()
                    rtcInputFailures = 0
                    phoneFit.sent = nil
                    macChromeAsked = false
                    privacy.reconnected()
                    lastError = nil
                    attempt = 0
                    freeze.reset(now: Date())
                    watchFreezes()
                    watchBound()
                    flushComputerLog()
                    for await m in s.messages {
                        switch m {
                        case .text(let text):
                            if let json = JSONValue.parse(text) { handle(json) }
                        case .data(let data):
                            // [0x01][seq u32 BE][width u16 BE][height u16 BE][jpeg]
                            guard data.count > 9, data[data.startIndex] == 0x01 else { continue }
                            let p = data.startIndex
                            let seq = (Int(data[p + 1]) << 24) | (Int(data[p + 2]) << 16) | (Int(data[p + 3]) << 8) | Int(data[p + 4])
                            enqueue(data: data.subdata(in: (p + 9)..<data.endIndex), seq: seq)
                        }
                    }
                } catch {
                    lastError = error.localizedDescription
                }
                guard !Task.isCancelled else { return }
                boundWatchdog?.cancel()
                boundWatchdog = nil
                connected = false
                bound = false
                buttonHeld = false
                inputWatch.resetForSocket()
                // An unlock in flight was answered on the socket that just
                // dropped, if at all: the next socket's status says whether
                // the computer is still locked, and the card starts over.
                abandonUnlock()
                stopRTC(state: "closed")
                rtcAttempts = 0
                // Redial immediately after a tunnel move or healthy session (>= 5s).
                if Date().timeIntervalSince(redialedAt) < 3.0 {
                    redialedAt = .distantPast
                    attempt = 0
                    continue
                }
                if let connectedAt, Date().timeIntervalSince(connectedAt) >= 5.0 {
                    attempt = 0
                    continue
                }
                attempt += 1
                let delay = min(8.0, 1.0 * pow(1.6, Double(attempt - 1)))
                let wait = Task { _ = try? await Task.sleep(for: .seconds(delay)) }
                reconnectBackoff = wait
                await wait.value
                reconnectBackoff = nil
            }
        }
    }

    /// `leaving`: the page closed for good, so the computer locks itself
    /// again at once if the phone unlocked it, rather than waiting 30s for a
    /// socket that may come back (Discord: lucas).
    private func disconnect(leaving: Bool = false) {
        if let redialToken { app.removeRedial(redialToken) }
        redialToken = nil
        reconnectBackoff?.cancel()
        reconnectBackoff = nil
        boundWatchdog?.cancel()
        boundWatchdog = nil
        socketLoop?.cancel()
        socketLoop = nil
        freezeLoop?.cancel()
        freezeLoop = nil
        frozen = nil
        buttonHeld = false
        inputWatch.resetForSocket()
        rtcInputFailures = 0
        stopRTC(state: "closed")
        rtcAttempts = 0
        if let s = socket {
            var bye: String?
            if leaving && bound {
                let msg: JSONValue = ["type": "leave"]
                bye = msg.text
            }
            Task { [bye] in
                if let bye { try? await s.send(text: bye) }
                await s.close()
            }
        }
        socket = nil
        connected = false
        bound = false
        phoneDrawsPointer = DevFlags.screenMouse != ""
        frame = nil
        locked = false
        abandonUnlock()
        autoUnlockTried = false
        dictation.cancel()
        keyboardShown = false
        localInputShown = false
        focusSecure = false
    }

    #if DEBUG
    /// A drawn stand-in desktop for headless runs with no Mac picture.
    private func seedFakeFrame() {
        let size = CGSize(width: 1920, height: 1080)
        let light = ProcessInfo.processInfo.environment["BINY_DEV_SCREEN_LIGHT_BG"] == "1"
        let image = UIGraphicsImageRenderer(size: CGSize(width: 960, height: 540)).image { ctx in
            (light ? UIColor(red: 0.96, green: 0.96, blue: 0.97, alpha: 1)
                   : UIColor(red: 0.16, green: 0.18, blue: 0.24, alpha: 1)).setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 960, height: 540))
            UIColor(white: light ? 0.99 : 1, alpha: 0.95).setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 960, height: 24))
            UIColor(white: light ? 0.0 : 1.0, alpha: light ? 0.04 : 0.12).setFill()
            ctx.fill(CGRect(x: 120, y: 80, width: 560, height: 380))
            ctx.fill(CGRect(x: 700, y: 140, width: 220, height: 300))
        }
        frame = image
        if displaySize == .zero { displaySize = size }
    }
    #else
    private func seedFakeFrame() {}
    #endif

    #if DEBUG
    /// The stand-in Mac's picture as live video (BINY_DEV_SCREEN_VIDEO):
    /// a local track drawn by the same RTCMTLVideoView a real stream uses.
    /// "static" sends one frame and then nothing, as ScreenCaptureKit does
    /// for a window whose content is not changing; "live" keeps sending, as
    /// a display stream does; "WxH" (e.g. "2400x1400") sends a frame of
    /// that size whatever the picture's own, as a stream sized before its
    /// window changed shape.
    @ObservationIgnored private var debugVideo: (source: RTCVideoSource, task: Task<Void, Never>?)?
    /// Sends frames of a picture on the stand-in track (BINY_DEV_SCREEN_TAP_RED).
    @ObservationIgnored private var debugVideoSend: ((CVPixelBuffer, Int) -> Void)?
    @ObservationIgnored private var debugVideoSize: CGSize = .zero
    /// Stand-in video links made so far, shown as the stage's value for
    /// UI tests ("video link N").
    private(set) var debugVideoLinks = 0
    private static let debugFactory = RTCPeerConnectionFactory()

    private func debugFeedVideo(_ image: UIImage) {
        let mode = ProcessInfo.processInfo.environment["BINY_DEV_SCREEN_VIDEO"] ?? ""
        guard !mode.isEmpty else { return }
        debugVideo?.task?.cancel()
        var px = CGSize(width: image.size.width * image.scale, height: image.size.height * image.scale)
        let dims = mode.split(separator: "x").compactMap { Double($0) }
        if dims.count == 2 { px = CGSize(width: dims[0], height: dims[1]) }
        guard let buffer = Self.debugPixelBuffer(image, size: px) else { return }
        let source = Self.debugFactory.videoSource()
        let track = Self.debugFactory.videoTrack(with: source, trackId: "debug-screen")
        let capturer = RTCVideoCapturer(delegate: source)
        let send = {
            let frame = RTCVideoFrame(buffer: RTCCVPixelBuffer(pixelBuffer: buffer), rotation: ._0,
                                      timeStampNs: Int64(CACurrentMediaTime() * 1_000_000_000))
            source.capturer(capturer, didCapture: frame)
        }
        debugVideoLinks += 1
        // "live" keeps sending, as a changing desktop does; "static" sends
        // for a moment and then stops, as ScreenCaptureKit does for a
        // window that sits still.
        let task = Task { @MainActor in
            var sent = 0
            while !Task.isCancelled, mode == "live" || sent < 20 {
                send()
                sent += 1
                try? await Task.sleep(for: .milliseconds(50))
            }
        }
        debugVideo = (source, task)
        debugVideoSize = px
        debugVideoSend = { [weak self] buffer, count in
            guard let self else { return }
            self.debugVideo?.task?.cancel()
            self.debugVideo?.task = Task { @MainActor in
                for _ in 0..<count where !Task.isCancelled {
                    let frame = RTCVideoFrame(buffer: RTCCVPixelBuffer(pixelBuffer: buffer), rotation: ._0,
                                              timeStampNs: Int64(CACurrentMediaTime() * 1_000_000_000))
                    source.capturer(capturer, didCapture: frame)
                    try? await Task.sleep(for: .milliseconds(50))
                }
            }
        }
        videoTrackSerial += 1
        videoTrack = track
        rtcState = "connected"
    }

    /// Clicks sent, for a UI test to read (the Computer page's stand-in).
    private(set) var debugClicks = 0
    /// Scroll steps sent (`scroll` and `scroll_to`), the same way.
    private(set) var debugScrolls = 0
    /// Where the last click went, as the fraction of the display sent and
    /// the display's size then: a UI test taps the picture's corners and
    /// middle and checks each lands within 2 of the Mac's pixels.
    private(set) var debugLastClick = ""

    /// BINY_DEV_SCREEN_TAP_RED=1: a tap turns the stand-in Mac's picture
    /// red, sent as a few frames and then nothing, as a still Mac does
    /// after a click.
    private func debugTapped() {
        debugClicks += 1
        guard ProcessInfo.processInfo.environment["BINY_DEV_SCREEN_TAP_RED"] == "1", let send = debugVideoSend,
              debugVideoSize.width >= 2 else { return }
        let size = debugVideoSize
        let red = UIGraphicsImageRenderer(size: size, format: { let f = UIGraphicsImageRendererFormat(); f.scale = 1; return f }()).image { ctx in
            UIColor.red.setFill()
            ctx.fill(CGRect(origin: .zero, size: size))
        }
        guard let buffer = Self.debugPixelBuffer(red, size: size) else { return }
        // BINY_DEV_SCREEN_TAP_FRAMES: how many (a long run is a screen that
        // keeps moving after the tap).
        send(buffer, Int(ProcessInfo.processInfo.environment["BINY_DEV_SCREEN_TAP_FRAMES"] ?? "") ?? 4)
    }

    private static func debugPixelBuffer(_ image: UIImage, size: CGSize) -> CVPixelBuffer? {
        var pb: CVPixelBuffer?
        let attrs = [kCVPixelBufferCGImageCompatibilityKey: true, kCVPixelBufferCGBitmapContextCompatibilityKey: true,
                     kCVPixelBufferMetalCompatibilityKey: true, kCVPixelBufferIOSurfacePropertiesKey: [String: Any]()] as CFDictionary
        guard CVPixelBufferCreate(nil, Int(size.width), Int(size.height), kCVPixelFormatType_32BGRA, attrs, &pb) == kCVReturnSuccess,
              let pb, let cg = image.cgImage else { return nil }
        CVPixelBufferLockBaseAddress(pb, [])
        defer { CVPixelBufferUnlockBaseAddress(pb, []) }
        guard let ctx = CGContext(data: CVPixelBufferGetBaseAddress(pb), width: Int(size.width), height: Int(size.height),
                                  bitsPerComponent: 8, bytesPerRow: CVPixelBufferGetBytesPerRow(pb),
                                  space: CGColorSpaceCreateDeviceRGB(),
                                  bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)
        else { return nil }
        // The picture at its own size, top-left, as ScreenCaptureKit lays
        // a window into a stream sized for another shape; black elsewhere.
        let own = CGSize(width: image.size.width * image.scale, height: image.size.height * image.scale)
        let k = min(size.width / own.width, size.height / own.height)
        let w = own.width * k, h = own.height * k
        ctx.setFillColor(UIColor.black.cgColor)
        ctx.fill(CGRect(origin: .zero, size: size))
        ctx.draw(cg, in: CGRect(x: 0, y: size.height - h, width: w, height: h))
        return pb
    }

    private func debugScrolled() { debugScrolls += 1 }
    #else
    private func debugTapped() {}
    private func debugScrolled() {}
    #endif

    private func debugClicked(_ p: CGPoint) {
        #if DEBUG
        if let f = Self.fraction(p, of: displaySize) {
            debugLastClick = String(format: "%.4f,%.4f in %.0fx%.0f #%d", f.x, f.y, displaySize.width, displaySize.height, debugClicks + 1)
        }
        #endif
    }

    #if DEBUG
    /// Feed a message as if the Mac had sent it (screenshot runs).
    func debugReceive(_ json: JSONValue) { handle(json) }

    /// A stand-in Mac that offers window targets (BINY_DEV_SCREEN_WINDOWS):
    /// connected, bound, two displays, and a drawn desktop behind.
    func debugSeedWindows(targeting: Bool) {
        connected = true
        var status: JSONValue = [
            "type": "status", "bound": true, "width": 1512, "height": 982, "displayId": 1,
            "windows": true, "mode": "jpeg", "mediaKeys": true,
            "displays": [
                ["id": 1, "name": "Built-in Retina Display", "width": 1512, "height": 982, "primary": true],
                ["id": 2, "name": "Studio Display", "width": 2560, "height": 1440],
            ],
        ]
        // BINY_DEV_SCREEN_PHONE_DISPLAY=1: a Mac that can make a display at
        // the phone's shape (and keeps its own, as one with no screen does).
        if ProcessInfo.processInfo.environment["BINY_DEV_SCREEN_PHONE_DISPLAY"] == "1", case .object(var o) = status {
            o["phoneDisplay"] = .bool(false)
            status = .object(o)
        }
        handle(status)
        seedFakeFrame()
        if ProcessInfo.processInfo.environment["BINY_DEV_SCREEN_CURSOR_SHAPE"] == "1" { debugSendCursorShape() }
        // BINY_DEV_SCREEN_SCROLL_INFO=1: the pointer rests over a scroll
        // area, as it does over nearly every window on a real Mac.
        if ProcessInfo.processInfo.environment["BINY_DEV_SCREEN_SCROLL_INFO"] == "1" {
            handle(["type": "scroll_info", "value": .number(0.3), "visible": .number(0.4)])
        }
        // "settings": a tall window, as System Settings is (Discord: Been).
        let settings = DevFlags.screenWindows == "settings"
        guard targeting, let first = Self.debugWindows().first(where: { !settings || $0.app == "System Settings" }) else {
            if let frame { debugFeedVideo(frame) }
            return
        }
        windowChoices = Self.debugWindows()
        windowTarget = first.id
        status = [
            "type": "status", "bound": true, "width": .number(Double(first.width)), "height": .number(Double(first.height)),
            "displayId": 1, "windows": true, "mode": "jpeg",
            "window": ["id": .number(Double(first.id)), "app": .string(first.app), "title": .string(first.title)],
        ]
        handle(status)
    }

    /// BINY_DEV_SCREEN_PHONE_DISPLAY=1 with no Mac: the stand-in Mac makes
    /// the display at the shape asked (or goes back to its own), as
    /// screen-live.ts does, and its picture is drawn at that shape, edged so
    /// a shot shows where it ends.
    private func debugAnswerPhoneDisplay(_ want: CGSize?) {
        guard socket == nil, ProcessInfo.processInfo.environment["BINY_DEV_SCREEN_PHONE_DISPLAY"] == "1" else { return }
        Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(300))
            guard let self else { return }
            let size = want.map(Self.macDisplaySize) ?? CGSize(width: 1512, height: 982)
            handle(["type": "status", "bound": true, "width": .number(Double(size.width)), "height": .number(Double(size.height)),
                    "displayId": 1, "windows": true, "mode": "jpeg", "phoneDisplay": .bool(want != nil)])
            frame = Self.debugDesktop(size)
        }
    }

    /// The display a Mac makes for a phone room `canvas` (points), as
    /// desktop-native's SlVDSize does: the short side twice the phone's,
    /// 720 to 1200, the long one at the phone's ratio, no edge over 2048,
    /// both even. The stand-in Mac answers with it, so a UI test sees the
    /// rounding a real one has.
    nonisolated static func macDisplaySize(_ canvas: CGSize) -> CGSize {
        guard canvas.width > 0, canvas.height > 0 else { return .zero }
        let short = min(canvas.width, canvas.height), long = max(canvas.width, canvas.height)
        let ratio = long / short
        var s = min(max(short * 2, 720), 1200), l = s * ratio
        if l > 2048 { s = 2048 / ratio; l = 2048 }
        func even(_ v: CGFloat) -> CGFloat { CGFloat(max(2, Int(v + 0.5) & ~1)) }
        return canvas.width <= canvas.height ? CGSize(width: even(s), height: even(l)) : CGSize(width: even(l), height: even(s))
    }

    /// A stand-in desktop `size` points: a menu bar across the top, two
    /// windows, and an orange edge round the whole.
    private static func debugDesktop(_ size: CGSize) -> UIImage {
        let light = ProcessInfo.processInfo.environment["BINY_DEV_SCREEN_LIGHT_BG"] == "1"
        return UIGraphicsImageRenderer(size: size).image { ctx in
            let w = size.width, h = size.height
            (light ? UIColor(red: 0.96, green: 0.96, blue: 0.97, alpha: 1)
                   : UIColor(red: 0.16, green: 0.18, blue: 0.24, alpha: 1)).setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
            UIColor(white: light ? 0.99 : 1, alpha: 0.95).setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: w, height: 24))
            UIColor(white: light ? 0.0 : 1.0, alpha: light ? 0.04 : 0.12).setFill()
            ctx.fill(CGRect(x: w * 0.08, y: h * 0.2, width: w * 0.55, height: h * 0.6))
            ctx.fill(CGRect(x: w * 0.68, y: h * 0.3, width: w * 0.26, height: h * 0.5))
            if !light {
                UIColor.orange.setStroke()
                let edge = UIBezierPath(rect: CGRect(x: 2, y: 2, width: w - 4, height: h - 4))
                edge.lineWidth = 4
                edge.stroke()
            }
        }
    }

    /// The stand-in Mac's cursor turning into an I-beam (9×18 pt, hotspot
    /// in the middle), sent as screen-live.ts sends the real one.
    private func debugSendCursorShape() {
        let image = UIGraphicsImageRenderer(size: CGSize(width: 18, height: 36)).image { ctx in
            UIColor.black.setFill()
            ctx.fill(CGRect(x: 7, y: 0, width: 4, height: 36))
            ctx.fill(CGRect(x: 0, y: 0, width: 18, height: 3))
            ctx.fill(CGRect(x: 0, y: 33, width: 18, height: 3))
        }
        guard let png = image.pngData() else { return }
        handle([
            "type": "cursor", "id": "debug-ibeam", "png": .string(png.base64EncodedString()),
            "width": .number(9), "height": .number(18), "hot_x": .number(4.5), "hot_y": .number(9),
        ])
    }

    /// The stand-in Mac answering a reopened socket as screen-live.ts
    /// does: a status before the window has been captured (the display's
    /// size, no window), then the first shot of the window with its
    /// status (its size in points) and the shot's own pixel size.
    private func debugReconnect() {
        Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(300))
            guard let self else { return }
            connected = true
            handle(["type": "status", "bound": true, "width": 1512, "height": 982, "displayId": 1, "windows": true, "mode": "jpeg"])
            guard let id = windowTarget else { seedFakeFrame(); return }
            let w = Self.debugWindows().first { $0.id == id } ?? Self.debugWindows()[0]
            try? await Task.sleep(for: .milliseconds(200))
            handle(["type": "status", "bound": true, "width": .number(Double(w.width)), "height": .number(Double(w.height)),
                    "displayId": 1, "windows": true, "mode": "jpeg",
                    "window": ["id": .number(Double(w.id)), "app": .string(w.app), "title": .string(w.title)]])
            frame = w.thumb
            handle(["type": "viewport", "width": .number(Double(w.width * 2)), "height": .number(Double(w.height * 2))])
            if let thumb = w.thumb { debugFeedVideo(thumb) }
        }
    }

    /// The fake list, after a beat (or never, for a loading screenshot).
    private func debugDeliverWindows() {
        if windowChoices.isEmpty { windowsLoading = true }
        windowsError = nil
        guard DevFlags.screenWindows != "loading" else { return }
        Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(900))
            guard let self else { return }
            if DevFlags.screenWindows == "empty" {
                windowChoices = []
            } else {
                windowChoices = Self.debugWindows()
            }
            windowsLoading = false
        }
    }

    private static func debugWindows() -> [ScreenWindowChoice] {
        let apps: [(String, String, Int, Int, UInt32, String)] = [
            ("Safari", "Apple Developer Documentation", 1280, 820, 0x2f80ed, "safari"),
            ("Xcode", "Biny — ScreenLiveView.swift", 1440, 900, 0x1c7cf4, "hammer.fill"),
            ("Terminal", "", 760, 480, 0x2b2b2b, "apple.terminal"),
            ("Notes", "Release checklist", 900, 640, 0xf5c242, "note.text"),
            ("Messages", "Mia", 820, 620, 0x34c759, "message.fill"),
            ("Finder", "Downloads", 980, 600, 0x4aa3f0, "folder.fill"),
            ("System Settings", "Wi-Fi", 716, 800, 0x8e8e93, "gearshape.fill"),
        ] + (DevFlags.screenManyApps ? [
            ("Mail", "Inbox", 1100, 760, 0x1e90ff, "envelope.fill"),
            ("Calendar", "December", 1000, 720, 0xff3b30, "calendar"),
            ("Music", "", 980, 640, 0xfa2d48, "music.note"),
            ("Photos", "Library", 1200, 800, 0xffcc00, "photo.fill"),
            ("Preview", "invoice.pdf", 760, 900, 0x5ac8fa, "doc.richtext"),
            ("Maps", "", 1100, 760, 0x34c759, "map.fill"),
        ] : [])
        return apps.enumerated().map { i, a in
            ScreenWindowChoice(id: 4100 + i, app: a.0, title: a.1, width: a.2, height: a.3, focused: i == 0,
                               icon: debugIcon(a.4, symbol: a.5), thumb: debugThumb(a.4, width: a.2, height: a.3, dark: a.0 == "Terminal" || a.0 == "Xcode"))
        }
    }

    private static func debugIcon(_ hex: UInt32, symbol: String) -> UIImage {
        UIGraphicsImageRenderer(size: CGSize(width: 64, height: 64)).image { _ in
            let rect = CGRect(x: 4, y: 4, width: 56, height: 56)
            UIColor(hex: hex).setFill()
            UIBezierPath(roundedRect: rect, cornerRadius: 13).fill()
            let config = UIImage.SymbolConfiguration(pointSize: 28, weight: .semibold)
            if let glyph = UIImage(systemName: symbol, withConfiguration: config)?.withTintColor(.white, renderingMode: .alwaysOriginal) {
                glyph.draw(in: CGRect(x: 32 - glyph.size.width / 2, y: 32 - glyph.size.height / 2, width: glyph.size.width, height: glyph.size.height))
            }
        }
    }

    private static func debugThumb(_ hex: UInt32, width: Int, height: Int, dark: Bool) -> UIImage {
        let w: CGFloat = 400, h = w * CGFloat(height) / CGFloat(width)
        return UIGraphicsImageRenderer(size: CGSize(width: w, height: h)).image { ctx in
            (dark ? UIColor(white: 0.13, alpha: 1) : UIColor(white: 0.98, alpha: 1)).setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
            (dark ? UIColor(white: 0.2, alpha: 1) : UIColor(white: 0.92, alpha: 1)).setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: w, height: 22))
            for (i, c) in [UIColor.systemRed, .systemYellow, .systemGreen].enumerated() {
                c.setFill()
                UIBezierPath(ovalIn: CGRect(x: 8 + CGFloat(i) * 12, y: 7, width: 8, height: 8)).fill()
            }
            UIColor(hex: hex).withAlphaComponent(0.85).setFill()
            ctx.fill(CGRect(x: 0, y: 22, width: w * 0.24, height: h - 22))
            (dark ? UIColor(white: 1, alpha: 0.16) : UIColor(white: 0, alpha: 0.09)).setFill()
            var y: CGFloat = 40
            var i = 0
            while y < h - 14 {
                let lw = (w * 0.66) * [0.9, 0.7, 0.82, 0.5, 0.76][i % 5]
                UIBezierPath(roundedRect: CGRect(x: w * 0.29, y: y, width: lw, height: 7), cornerRadius: 3.5).fill()
                y += 16
                i += 1
            }
        }
    }
    #endif

    private func handle(_ json: JSONValue) {
        switch json["type"]?.string {
        case "status":
            bound = json["bound"]?.bool ?? false
            let before = displaySize
            let wasShown = phoneDisplayShown
            phoneDisplayOffered = json["phoneDisplay"]?.bool != nil
            phoneDisplayShown = json["phoneDisplay"]?.bool ?? false
            mediaKeysOffered = json["mediaKeys"]?.bool ?? false
            if let w = json["width"]?.double, let h = json["height"]?.double, w > 0, h > 0 {
                displaySize = CGSize(width: w, height: h)
            }
            if wasShown != phoneDisplayShown { holdShape(before) }
            if bound { notePhoneDisplayError(json["phoneDisplayError"]?.string) }
            phoneDisplayMacError = json["phoneDisplayError"]?.string
            checkPhoneShape()
            if let id = json["displayId"]?.double { displayId = Int(id) }
            if let list = json["displays"]?.array {
                displays = list.compactMap(ScreenDisplayChoice.init)
            }
            if let m = json["mode"]?.string { mode = m }
            if let p = json["platform"]?.string, !p.isEmpty { hostPlatform = p }
            if let d = json["desktop"]?.string, !d.isEmpty { hostDesktop = d }
            else if json["platform"] != nil { hostDesktop = nil }
            unlockAtComputer = bound && (json["unlockAtComputer"]?.bool ?? false)
            typeToUnlock = unlockAtComputer && (json["typeToUnlock"]?.bool ?? false)
            // A Linux lock screen the computer types the password into
            // (`typeUnlock`, newer desktops): the same password card as a
            // Mac's, remembered and tried by itself (Discord: tangcuyu).
            setLocked((json["locked"]?.bool ?? false) || (typeToUnlock && json["typeUnlock"]?.bool == true) || DevFlags.screenLocked)
            windowsSupported = json["windows"]?.bool ?? false
            windowOrbSupported = json["windowOrb"]?.bool ?? (DevFlags.screenWindows != "")
            windowCloseKind = json["windowClose"]?.string ?? DevFlags.screenWindowClose
            windowFocusSupported = json["windowFocus"]?.bool ?? (DevFlags.screenWindows != "")
            if windowsPending, windowsSupported, socket != nil, connected {
                windowsPending = false
                sendOnSocket(["type": "windows"])
            }
            if let w = json["window"].flatMap(ScreenWindowInfo.init) {
                currentWindow = w
            } else if json["windowClosed"]?.bool == true {
                noteWindowClosed()
            } else if !locked {
                // Locked, the picture is the lock screen and the window
                // comes back after unlocking: keep the choice until then.
                currentWindow = nil
            }
            if currentWindow == nil, !locked, bound, displaySize != .zero { desktopSize = displaySize }
            // A clean status clears a complaint from before, such as the
            // ask to approve sharing, so it isn't shown as a failure later.
            lastError = json["error"]?.string ?? (bound ? nil : lastError)
            // `waiting`: the computer is asking its user to allow this phone, which
            // can take half a minute; redialling meanwhile would ask again.
            if bound || json["waiting"]?.bool == true { boundWatchdog?.cancel(); boundWatchdog = nil }
            if !bound { frame = nil; scrollInfo = nil }
            if bound { requestRTC() }
            if bound { sendMouseMode() }
            if bound { syncPhoneDisplay() }
            if let c = json["macChrome"].flatMap(ScreenMacChrome.init) { macChrome = c }
            if bound { syncMacChrome() }
            if privacy.status(json["privacyScreen"]?.string, choice: Self.privacyScreenChoice) {
                sendOnSocket(["type": "privacy_screen", "on": true])
            }
            if bound, frame == nil, DevFlags.screenFakeFrame { seedFakeFrame() }
        case "frame":
            guard let b64 = json["data"]?.string, !b64.isEmpty else { return }
            if !bound { bound = true; requestRTC() }
            if unlockAtComputer { unlockAtComputer = false; typeToUnlock = false }
            enqueue(b64, seq: json["seq"]?.double.map { Int($0) })
        case "viewport":
            // The frames' pixel size: smaller than the display when the
            // picture is sent at the phone's size (portrait). The status's
            // size is the one input is aimed in; this only stands in before
            // it (Discord: Been, the pointer pulled back to the middle).
            if displaySize == .zero, let w = json["width"]?.double, let h = json["height"]?.double, w > 0, h > 0 {
                displaySize = CGSize(width: w, height: h)
            }
        case "rtc_offer":
            guard let sdp = json["sdp"]?.string, let rtc else { return }
            rtc.accept(offer: sdp, iceServers: json["iceServers"], relayOnly: DevFlags.rtcRelayOnly, motion: json["motion"]?.bool == true)
        case "rtc_ice":
            if let c = json["candidate"] { rtc?.add(ice: c) }
        case "rtc":
            let state = json["state"]?.string ?? ""
            if state == "failed" || state == "closed" || state == "unavailable" { stopRTC(state: state) }
            if json["retry"]?.bool == true {
                // The computer dropped a video that stopped (its watchdog):
                // the stills carry the picture while a new one starts.
                Log.view.info("screen video: the computer dropped a stopped video; starting a new one")
                rtcAttempts = 0
                scheduleRTCRetry()
            }
        case "pulse":
            if let ack = json["inputSeq"]?.double {
                inputWatch.noteServerSupported()
                handleInputAck(seq: Int(ack))
            }
            freeze.pulse(mode: json["mode"]?.string ?? "jpeg",
                         seq: Int(json["seq"]?.double ?? 0),
                         frames: json["frames"]?.double.map { Int($0) },
                         now: Date())
        case "input_ack":
            if let ack = json["seq"]?.double { handleInputAck(seq: Int(ack)) }
        case "rtc_stats":
            guard rtc != nil else { return }
            link = ScreenLinkStats(json)
        case "windows":
            receiveWindows(json)
        case "workspaces":
            let list = json["workspaces"]?.array?.compactMap(ScreenWorkspace.init) ?? []
            if list != workspaces { workspaces = list }
        case "unlock_result":
            finishUnlock(json)
        case "focus":
            noteFocus(json)
        case "pointer":
            phoneDrawsPointer = json["phone"]?.bool ?? false
        case "scroll_info":
            let info = ScreenScrollInfo(json)
            if info != scrollInfo { scrollInfo = info }
        case "cursor":
            if let shape = ScreenCursorShape(json), shape.id != cursorShape?.id { cursorShape = shape }
        case "error":
            lastError = json["code"]?.string == "locked" ? Self.unlockAtComputerText : json["message"]?.string
        case "clipboard":
            // Copied on the Mac while we watch: it is the phone's now too.
            guard let text = json["text"]?.string, !text.isEmpty else { return }
            UIPasteboard.general.string = text
            clipboardNotice = true
            clipboardNoticeTask?.cancel()
            clipboardNoticeTask = Task { @MainActor [weak self] in
                try? await Task.sleep(for: .milliseconds(2400))
                guard !Task.isCancelled else { return }
                self?.clipboardNotice = false
            }
        default:
            break
        }
    }

    // MARK: - Lock screen

    /// The Keychain entry for this computer's login password, if the user
    /// chose to remember it. It stays on this phone and travels to the Mac
    /// only over the paired, end-to-end encrypted link.
    private var passwordKey: String? {
        (otherPairing ?? app.pairing?.id).map { "screen-unlock.\($0)" }
    }

    var hasRememberedPassword: Bool {
        passwordKey.flatMap(Keychain.get) != nil
    }

    /// Consecutive auto-unlock `still_locked` outcomes before forgetting a
    /// remembered password, so a single slow wake or transient lock-screen
    /// miss does not wipe the saved Keychain entry.
    nonisolated static let autoUnlockForgetThreshold = 3

    nonisolated static func recordAutoUnlockFailure(prior: Int) -> (count: Int, shouldForget: Bool) {
        let next = max(0, prior) + 1
        return next >= autoUnlockForgetThreshold ? (0, true) : (next, false)
    }

    private var autoUnlockFailuresKey: String? {
        passwordKey.map { "screen-unlock-fails.\($0)" }
    }

    private func resetAutoUnlockFailures() {
        if let k = autoUnlockFailuresKey { UserDefaults.standard.removeObject(forKey: k) }
    }

    func forgetPassword() {
        if let key = passwordKey { Keychain.remove(key) }
        resetAutoUnlockFailures()
    }

    func unlock(password: String, remember: Bool) {
        guard locked, !password.isEmpty, unlockState != .unlocking else { return }
        rememberPending = remember ? password : nil
        autoAttempt = false
        if !remember { forgetPassword() }
        sendUnlock(password)
    }

    /// Lock the computer from the phone.
    func lockComputer() {
        guard bound else { return }
        autoUnlockTried = true
        sendOnSocket(["type": "lock"])
    }

    private func setLocked(_ now: Bool) {
        guard now != locked else { return }
        locked = now
        // The Mac renegotiates video around the lock screen: allow it.
        rtcAttempts = 0
        if now {
            unlockState = .idle
            tryRememberedPassword()
        } else {
            unlockState = .idle
            autoUnlockTried = false
        }
    }

    /// Unlock with the remembered password once per lock, as remote-desktop
    /// apps do, so the phone lands on the desktop rather than the lock screen.
    private func tryRememberedPassword() {
        guard locked, !autoUnlockTried, let key = passwordKey, let password = Keychain.get(key) else { return }
        autoUnlockTried = true
        rememberPending = nil
        autoAttempt = true
        sendUnlock(password)
    }

    private func sendUnlock(_ password: String) {
        unlockWatchdog?.cancel()
        guard socket != nil, connected else {
            unlockState = .failed(String(localized: "Not connected to the computer."))
            return
        }
        unlockState = .unlocking
        sendOnSocket(["type": "unlock", "password": .string(password)])
        unlockWatchdog = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(30))
            guard let self, !Task.isCancelled, unlockState == .unlocking else { return }
            rememberPending = nil
            unlockState = .failed(String(localized: "The computer didn't answer."))
        }
    }

    private func abandonUnlock() {
        unlockWatchdog?.cancel()
        unlockWatchdog = nil
        rememberPending = nil
        unlockState = .idle
    }

    private func finishUnlock(_ json: JSONValue) {
        unlockWatchdog?.cancel()
        unlockWatchdog = nil
        let outcome = json["outcome"]?.string ?? "error"
        let pending = rememberPending
        rememberPending = nil
        switch outcome {
        case "unlocked", "not_locked":
            if let pending, let key = passwordKey { try? Keychain.set(pending, for: key) }
            resetAutoUnlockFailures()
            unlockState = .idle
            Haptics.notify(.success)
        case "still_locked":
            // Only drop a remembered password after repeated consecutive
            // auto-unlock misses across separate locks, never on one hiccup.
            if autoAttempt, let failKey = autoUnlockFailuresKey {
                let step = Self.recordAutoUnlockFailure(prior: UserDefaults.standard.integer(forKey: failKey))
                if step.shouldForget {
                    forgetPassword()
                } else {
                    UserDefaults.standard.set(step.count, forKey: failKey)
                }
            }
            unlockState = .failed(String(localized: "That password didn't unlock the computer."))
            Haptics.notify(.error)
        default:
            unlockState = .failed(json["error"]?.string ?? String(localized: "Couldn't unlock the computer."))
            Haptics.notify(.error)
        }
    }

    // MARK: - WebRTC upgrade

    private func requestRTC() {
        guard !DevFlags.rtcDisabled, rtc == nil, rtcRetry == nil, connected, socket != nil else { return }
        guard rtcAttempts < 3 else { return }
        rtcAttempts += 1
        videoReady = false
        videoPixels = .zero
        rtcState = "connecting"
        weak var peerRef: BrowserRTC?
        let peer = BrowserRTC { [weak self] event in
            guard let self else { return }
            switch event {
            case .answer(let sdp):
                sendOnSocket(["type": "rtc_answer", "sdp": .string(sdp)])
            case .ice(let c):
                sendOnSocket(["type": "rtc_ice", "candidate": c])
            case .state(let state):
                NSLog("[ScreenLive] rtc %@", state)
                Log.view.info("screen video: rtc \(state)")
                rtcState = state
                if state == "connected" {
                    rtcConnectWatchdog?.cancel()
                    rtcConnectWatchdog = nil
                    rtcDisconnectWatchdog?.cancel()
                    rtcDisconnectWatchdog = nil
                    watchForVideo()
                } else if state == "disconnected" {
                    rtcHealthyAt = nil
                    if let peerRef { watchDisconnected(peerRef) }
                } else if state == "failed" || state == "closed" {
                    stopRTC(state: state)
                    scheduleRTCRetry()
                }
            case .track(let track):
                videoTrackSerial += 1
                videoTrack = track
                videoCounted = videoCounter.count
            case .audio(let track):
                track.isEnabled = !soundMuted
                audioTrack = track
            case .inputChannelOpen(let open):
                if open, bound, inputWatch.supported, !inputWatch.rtcInputBypassed {
                    probeInput(viaRTC: true)
                }
            }
        }
        peerRef = peer
        rtc = peer
        watchConnecting(peer)
        var start: [String: JSONValue] = ["type": "rtc_start", "relayOnly": .bool(DevFlags.rtcRelayOnly), "audio": .bool(true), "quality": qualityJSON]
        if let view = viewJSON { start["view"] = view }
        sendOnSocket(.object(start))
    }

    /// The Mac stops sending stills once the link connects, so a video the
    /// phone cannot draw (a decoder that refuses the stream, packets that
    /// never arrive) would leave the picture empty for good. With no first
    /// frame soon after connecting, fall back to stills for this session.
    private func watchForVideo() {
        videoWatchdog?.cancel()
        videoWatchdog = Task { [weak self] in
            try? await Task.sleep(for: .seconds(5))
            guard let self, !Task.isCancelled, rtcState == "connected", !videoReady else { return }
            NSLog("[ScreenLive] no video frame 5s after connecting; retrying video")
            Log.view.info("screen video: no frame 5s after connecting; retrying video (attempt \(rtcAttempts))")
            stopRTC(state: "failed")
            scheduleRTCRetry()
        }
    }

    /// ICE entered `disconnected` and did not bounce back quickly: drop the
    /// wedged peer and start a fresh one rather than freezing on a stale still.
    private func watchDisconnected(_ peer: BrowserRTC) {
        rtcDisconnectWatchdog?.cancel()
        rtcDisconnectWatchdog = Task { [weak self] in
            try? await Task.sleep(for: .seconds(4))
            guard let self, !Task.isCancelled, rtc === peer, rtcState == "disconnected" else { return }
            Log.view.info("screen video: still disconnected 4s later; rebuilding video")
            stopRTC(state: "failed")
            rtcAttempts = 0
            scheduleRTCRetry()
        }
    }

    /// A link that never gets past connecting (the tunnel under it reset
    /// mid-handshake) is dropped and tried again, the stills carrying the
    /// picture meanwhile, rather than left hanging (Discord: jym).
    private func watchConnecting(_ peer: BrowserRTC) {
        rtcConnectWatchdog?.cancel()
        rtcConnectWatchdog = Task { [weak self] in
            try? await Task.sleep(for: .seconds(12))
            guard let self, !Task.isCancelled, rtc === peer, rtcState != "connected" else { return }
            Log.view.info("screen video: still \(rtcState) 12s after asking; trying again")
            stopRTC(state: "failed")
            scheduleRTCRetry()
        }
    }

    private func scheduleRTCRetry() {
        guard rtcRetry == nil, rtcAttempts < 3 else { return }
        rtcRetry = Task { [weak self] in
            try? await Task.sleep(for: .seconds(max(1, 6 * Double(self?.rtcAttempts ?? 1))))
            guard let self, !Task.isCancelled else { return }
            rtcRetry = nil
            if bound { requestRTC() }
        }
    }

    // MARK: - Fit to phone screen

    /// A stage's room, in points (its steady size: the keyboard coming up
    /// doesn't reshape the Mac's display). The first is told at once, a
    /// change once it has held still (a turn, a fold, a resize).
    func notePhoneCanvas(_ size: CGSize, from stage: UUID) {
        let first = phoneFit.canvas == nil, back = phoneFit.rooms.isEmpty
        // A stage telling again after none did holds too, even at the shape
        // it had: that shape's hold went with the room.
        guard phoneFit.note(size, from: stage) != nil || (back && !phoneFit.rooms.isEmpty) else { return }
        if let canvas = phoneFit.canvas, !phoneFit.keyboardUp, let window = ScreenFullView.keyWindow?.bounds.size {
            Self.rememberCanvas(canvas, window: window)
        }
        reportPhoneCanvas(first: first)
    }

    /// The software keyboard's frame (screen space) as it will be; nil: gone.
    /// A hardware keyboard's shortcut bar is no keyboard taking the room.
    func noteSoftKeyboard(_ end: CGRect?) {
        let bottom = ScreenFullView.keyWindow?.screen.bounds.maxY ?? .infinity
        let up = end.map { $0.height > 120 && $0.minY < bottom - 1 } ?? false
        guard up != phoneFit.keyboardUp else { return }
        phoneFit.keyboardUp = up
        Log.view.info("screen: software keyboard \(up ? "up: the Mac's display keeps its shape" : "down")")
        // A shape that waited for it, if it is still another.
        if !up { syncPhoneDisplay() }
    }

    /// A stage went, or stopped telling its room (one under the full page).
    func dropPhoneCanvas(_ stage: UUID) {
        let next = phoneFit.drop(stage)
        // None left telling (the fold on its way between the page and the
        // lid): a shape still waiting is one the hand already left.
        if phoneFit.rooms.isEmpty { phoneReport?.cancel(); phoneReport = nil; return }
        guard next != nil else { return }
        reportPhoneCanvas(first: false)
    }

    private func reportPhoneCanvas(first: Bool) {
        phoneReport?.cancel()
        phoneReport = nil
        if first { syncPhoneDisplay(); return }
        let hold = phoneFit.hold(now: Date())
        phoneReport = Task { @MainActor [weak self] in
            try? await Task.sleep(for: hold)
            guard let self, !Task.isCancelled else { return }
            phoneReport = nil
            syncPhoneDisplay()
        }
    }

    /// Tells the Mac what the setting wants, if it changed since it was last told.
    func syncPhoneDisplay() {
        // A shape waiting out its hold is told when the hold ends. Told now,
        // by the Mac's answer to the shape before (a status) or by any
        // setting written, the hold would hold nothing: the e2e on the Duo
        // sent each fold's shape a third of a second after the last.
        // Nor while no stage tells its room (the fold between the page and
        // the lid): the shape left is one the hand already left.
        // Connected first: any settings write calls this, and reading the
        // defaults right after a write is not cheap.
        guard connected, bound, phoneReport == nil, !(Self.fitPhone && phoneFit.rooms.isEmpty), case .some(let want) = phoneFit.ask(on: Self.fitPhone, offered: phoneDisplayOffered, size: Self.fitSize) else { return }
        var msg: [String: JSONValue] = ["type": "phone_display"]
        if let want {
            msg["size"] = ["w": .number(Double(want.width)), "h": .number(Double(want.height))]
        }
        phoneCanvasTold = want
        Log.view.info("screen: fit to phone \(want.map { "\(Int($0.width))×\(Int($0.height))" } ?? "off")")
        sendOnSocket(.object(msg))
        #if DEBUG
        debugAnswerPhoneDisplay(want)
        #endif
    }

    /// The Mac's display is not of the shape told it, and still isn't a
    /// while later (a display remade takes 3–5 s): the ask went missing or
    /// the reshape failed there and the old display stayed, so the picture
    /// sat in black bars on an opened-out Duo (photo, 2026-12-10 19:59).
    /// Asked once more, once per shape: a Mac that can't, or a phone whose
    /// display another phone took, isn't asked over and over.
    private func checkPhoneShape() {
        guard mismatchedPhoneShape() != nil else {
            phoneShapeCheck?.cancel()
            phoneShapeCheck = nil
            return
        }
        guard phoneShapeCheck == nil else { return }
        phoneShapeCheck = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(6))
            guard let self, !Task.isCancelled else { return }
            phoneShapeCheck = nil
            guard phoneReport == nil, let told = mismatchedPhoneShape() else { return }
            phoneShapeRetried = told
            Log.view.info("screen: the Mac's display is still \(VideoLog.text(displaySize)), not the \(VideoLog.text(told)) told: asked again")
            phoneFit.sent = nil
            syncPhoneDisplay()
        }
    }

    /// The shape told the Mac, while its display is of another and that
    /// shape hasn't been asked again for.
    private func mismatchedPhoneShape() -> CGSize? {
        guard Self.fitPhone, connected, bound, phoneDisplayOffered, currentWindow == nil,
              let told = phoneCanvasTold, told != phoneShapeRetried, displaySize != .zero,
              !["Another phone", "unsupported", "headless"].contains(where: { phoneDisplayMacError?.hasPrefix($0) == true }),
              !ScreenPhoneFit.drawn(displaySize, fits: told) else { return nil }
        return told
    }

    /// Keeps Settings' reason up to date: the Mac's, or that it can't at all.
    private func notePhoneDisplayError(_ error: String?) {
        let why: String?
        if !phoneDisplayOffered {
            why = Self.fitPhone ? String(localized: "This computer can't make a display at the phone's shape. It needs a Mac with the latest Biny.") : nil
        } else {
            why = error.map(Self.phoneDisplayReason)
        }
        let d = UserDefaults.standard
        if d.string(forKey: Self.fitPhoneErrorKey) != why { d.set(why, forKey: Self.fitPhoneErrorKey) }
    }

    /// The Mac's reason, in the phone's words where it is one we know.
    nonisolated static func phoneDisplayReason(_ error: String) -> String {
        if error.hasPrefix("Another phone") {
            return String(localized: "Another phone is using it. Turn this off and on again to take it back.")
        }
        if error.hasPrefix("unsupported") {
            return String(localized: "This computer can't make a display at the phone's shape. It needs a Mac with the latest Biny.")
        }
        if error.hasPrefix("headless") {
            return String(localized: "The Mac has no screen of its own to put the display beside.")
        }
        // Biny 0.4.1252–0.4.1256 on the Mac refused beside another app's
        // virtual display; later ones put the display beside it.
        if error.contains("another app's virtual display") {
            return String(localized: "The Mac's Biny is too old to put the display beside another app's virtual display (a remote-desktop app's). Update Biny on the Mac.")
        }
        if error.contains("its main one") {
            return String(localized: "Something on the Mac kept making the phone's display its main one (a remote-desktop app, perhaps). Biny put it back 3 times, then stopped, so the Mac's own display is shown.")
        }
        return String(localized: "The Mac couldn't make the display: \(error)")
    }

    /// The picture's shape is about to change (onto or off the phone's
    /// display): keep the old one until a frame of the new one is drawn,
    /// for a second and a half at most.
    private func holdShape(_ old: CGSize) {
        guard frame != nil || videoTrack != nil, ScreenPhoneFit.reshapes(from: old, to: displaySize) else { return }
        if shapeHold == nil { shapeHold = old }
        shapeHoldEnd?.cancel()
        shapeHoldEnd = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(1500))
            guard let self, !Task.isCancelled else { return }
            releaseShape()
        }
    }

    /// A video frame of `size` pixels was drawn: one at the new shape ends the hold.
    func noteDrawn(_ size: CGSize) {
        videoPixels = size
        if shapeHold == nil, !ScreenPhoneFit.drawn(size, fits: displaySize) {
            Log.view.info("screen video: frames \(VideoLog.text(size)) are not the \(VideoLog.text(displaySize)) display's shape; laid out and aimed at as drawn")
        }
        guard shapeHold != nil, ScreenPhoneFit.drawn(size, fits: displaySize) else { return }
        releaseShape()
    }

    /// A still JPEG frame of `size` pixels was decoded: releases `shapeHold`
    /// without overwriting `videoPixels`.
    private func noteFrameDrawn(_ size: CGSize) {
        guard shapeHold != nil, ScreenPhoneFit.drawn(size, fits: displaySize) else { return }
        releaseShape()
    }

    /// The size of the video's frames as drawn (pixels), zero before one.
    private(set) var videoPixels: CGSize = .zero

    /// The picture's own size as it is drawn: the video's frames while
    /// they show, else the still's. (Its shape is what the stage lays out
    /// and aims touches at: the 2026-11-30 Duo showed a 16:9 Mac in a box
    /// laid out at a 1200×1268 display the Mac's status still named.)
    var drawnPictureSize: CGSize? {
        if rtcActive, videoPixels.width > 0, videoPixels.height > 0 { return videoPixels }
        return frame?.size
    }

    private func releaseShape() {
        shapeHoldEnd?.cancel()
        shapeHoldEnd = nil
        guard shapeHold != nil else { return }
        if UIAccessibility.isReduceMotionEnabled {
            shapeHold = nil
        } else {
            withAnimation(ScreenStage.morph) { shapeHold = nil }
        }
    }

    /// The stage shows the picture at `size` device pixels (its 1× fit
    /// times the zoom); told to the Mac once it has held still a moment.
    func noteView(_ size: CGSize) {
        guard size.width >= 1, size.height >= 1 else { return }
        let rounded = CGSize(width: size.width.rounded(), height: size.height.rounded())
        guard rounded != viewPixels else { return }
        viewPixels = rounded
        viewReport?.cancel()
        viewReport = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(300))
            guard let self, !Task.isCancelled, let view = viewJSON else { return }
            Log.view.info("screen video: asked the computer for \(Int(rounded.width))×\(Int(rounded.height)) px")
            // The preset goes with it: a picture the JPEG carries (no
            // video) is held to it too, and no rtc_start told it (X: @heyiwei5).
            sendQuality(["view": view, "quality": self.qualityJSON])
        }
    }

    private var viewJSON: JSONValue? {
        guard let v = viewPixels else { return nil }
        return ["w": .number(Double(v.width)), "h": .number(Double(v.height))]
    }

    private func sendQuality(_ fields: [String: JSONValue]) {
        guard socket != nil else { return }
        var msg = fields
        msg["type"] = "rtc_quality"
        sendOnSocket(.object(msg))
    }

    private func stopRTC(state: String) {
        rtcRetry?.cancel()
        rtcRetry = nil
        videoWatchdog?.cancel()
        videoWatchdog = nil
        rtcConnectWatchdog?.cancel()
        rtcConnectWatchdog = nil
        rtcDisconnectWatchdog?.cancel()
        rtcDisconnectWatchdog = nil
        rtcHealthyAt = nil
        let had = rtc != nil
        rtc?.close()
        rtc = nil
        videoTrack = nil
        audioTrack = nil
        videoReady = false
        videoPixels = .zero
        link = nil
        buttonHeld = false
        inputWatch.resetForRTC()
        rtcState = had ? state : "idle"
        if had { sendOnSocket(["type": "rtc_stop"]) }
    }

    // MARK: - Freezes

    /// Looks at the picture twice a second while the socket is up.
    private func watchFreezes() {
        freezeLoop?.cancel()
        freezeLoop = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(500))
                guard let self, !Task.isCancelled else { return }
                checkFreeze(now: Date())
            }
        }
    }

    private func checkFreeze(now: Date) {
        let n = videoCounter.count
        if n != videoCounted {
            videoCounted = n
            freeze.drew(seq: nil, now: now)
        } else if rtcActive, videoCounter.surfacesUp == 0 {
            // No stage on screen (the page under another, a sheet over it):
            // nothing frozen for anyone to see.
            freeze.drew(seq: nil, now: now)
        }
        let was = frozen
        let state = (connected && bound && !unlockAtComputer && !DevFlags.screenFakeFrame) ? freeze.check(now: now) : nil
        if state != was {
            frozen = state
            if let state {
                tellComputer("picture frozen (\(state.cause.rawValue), \(rtcActive ? "video" : "stills"))")
            } else if let was {
                tellComputer("picture moving again after \(String(format: "%.1f", now.timeIntervalSince(was.since)))s (\(was.cause.rawValue))")
                rebuiltFor = nil
            }
        }
        if rtcActive {
            if let healthyAt = rtcHealthyAt {
                if rtcAttempts > 0, now.timeIntervalSince(healthyAt) >= 5 { rtcAttempts = 0 }
            } else {
                rtcHealthyAt = now
            }
        } else {
            rtcHealthyAt = nil
        }
        if connected && bound && !DevFlags.screenFakeFrame, let action = inputWatch.check(now: now) {
            switch action {
            case .bypassAndRebuildRTC:
                rtcInputFailures += 1
                tellComputer("input: data channel unacked (#\(rtcInputFailures)); falling back to socket")
                if rtcInputFailures == 1, rtc != nil {
                    stopRTC(state: "failed")
                    rtcAttempts = 0
                    scheduleRTCRetry()
                }
            case .reconnectSocket:
                forceReconnect(reason: "input unacked on socket")
                return
            }
        }
        if let state, freeze.frozenFor(now: now) >= ScreenFreezeWatch.rebuildAfter,
           rebuiltAt.map({ now.timeIntervalSince($0) >= 10 }) ?? true {
            rebuiltAt = now
            rebuild(state, now: now)
        }
        if now.timeIntervalSince(reportedAt) >= 5 { reportViewer(now: now) }
    }

    /// Tears down a wedged socket and dials a fresh one while keeping the last
    /// picture on screen so recovery is seamless.
    private func forceReconnect(reason: String) {
        let now = Date()
        guard now.timeIntervalSince(lastForceReconnectAt) >= 2 else { return }
        lastForceReconnectAt = now
        tellComputer("\(reason); reconnecting")
        boundWatchdog?.cancel()
        boundWatchdog = nil
        reconnectBackoff?.cancel()
        reconnectBackoff = nil
        socketLoop?.cancel()
        socketLoop = nil
        freezeLoop?.cancel()
        freezeLoop = nil
        if let s = socket { Task { await s.close() } }
        socket = nil
        connected = false
        bound = false
        buttonHeld = false
        inputWatch.resetForSocket()
        stopRTC(state: "closed")
        rtcAttempts = 0
        if holders > 0 { connect() }
    }

    /// A freeze that lasted: rebuild what carries the picture, and the
    /// surface that shows it. A freeze the first rebuild did not end gets
    /// the whole link anew, which is what leaving the page and coming back
    /// did by hand.
    private func rebuild(_ state: ScreenFreezeWatch.State, now: Date) {
        let secs = String(format: "%.1f", now.timeIntervalSince(state.since))
        let count = rebuiltFor.map { $0.since == state.since ? $0.count + 1 : 1 } ?? 1
        rebuiltFor = (state.since, count)
        surfaceEpoch += 1
        if state.cause == .videoLost, rtc != nil, count == 1 {
            tellComputer("picture frozen \(secs)s with the video sending; starting a new video")
            stopRTC(state: "failed")
            rtcAttempts = 0
            scheduleRTCRetry()
            return
        }
        // The socket itself is stuck (no pulse, or stills sent and never
        // here), or a new video did not help: a new link. The last picture
        // stays up meanwhile.
        forceReconnect(reason: "picture frozen \(secs)s (\(state.cause.rawValue)\(count > 1 ? ", rebuild \(count)" : ""))")
    }

    /// A line for the phone's log and the computer's (`viewer_log`, which
    /// the computer writes to its own log), so a freeze in the wild leaves
    /// its trace where it can be read. Said with no socket up, it waits
    /// for the next one.
    private func tellComputer(_ line: String) {
        Log.view.info("screen: \(line)")
        computerLog.append(line)
        if computerLog.count > 12 { computerLog.removeFirst(computerLog.count - 12) }
        flushComputerLog()
    }

    private func flushComputerLog() {
        guard connected, socket != nil, !computerLog.isEmpty else { return }
        for line in computerLog {
            sendOnSocket(["type": "viewer_log", "line": .string(String(line.prefix(240)))])
        }
        computerLog.removeAll()
    }

    /// What the phone drew, for the computer's log and diagnostics.
    private func reportViewer(now: Date) {
        let span = now.timeIntervalSince(reportedAt)
        let drawn = freeze.pictures - reportedPictures
        reportedAt = now
        reportedPictures = freeze.pictures
        guard connected, socket != nil, span < 60 else { return }
        var msg: [String: JSONValue] = [
            "type": "viewer_stats",
            "mode": .string(rtcActive ? "video" : "jpeg"),
            "fps": .number((Double(drawn) / span * 10).rounded() / 10),
            "frames": .number(Double(freeze.pictures)),
            "freezes": .number(Double(freeze.freezes)),
            "worstFreezeMs": .number((max(freeze.worstFreeze, freeze.frozenFor(now: now)) * 1000).rounded()),
        ]
        if let frozen { msg["frozenMs"] = .number((now.timeIntervalSince(frozen.since) * 1000).rounded()) }
        sendOnSocket(.object(msg))
    }

    // MARK: - Frames

    private func enqueue(_ base64: String, seq: Int? = nil) {
        noteStill(bytes: base64.utf8.count * 3 / 4)
        pendingFrame = base64
        pendingFrameData = nil
        pendingSeq = seq
        guard !decoding else { return }
        decoding = true
        Task { await drainFrames() }
    }

    private func enqueue(data: Data, seq: Int? = nil) {
        noteStill(bytes: data.count)
        pendingFrameData = data
        pendingFrame = nil
        pendingSeq = seq
        guard !decoding else { return }
        decoding = true
        Task { await drainFrames() }
    }

    /// Counts a still picture's bytes into `stillKbps`, the rate over the
    /// last four seconds, published when it moves by a tenth.
    private func noteStill(bytes: Int) {
        let now = Date()
        stillBytes.append((now, bytes))
        stillBytes.removeAll { now.timeIntervalSince($0.at) > 4 }
        guard let first = stillBytes.first else { return }
        let span = max(1, now.timeIntervalSince(first.at))
        let kbps = Int(Double(stillBytes.reduce(0) { $0 + $1.bytes }) * 8 / 1000 / span)
        if stillKbps == 0 || abs(kbps - stillKbps) * 10 > stillKbps || stillBytes.count == 1 {
            stillKbps = kbps
        }
    }

    private func drainFrames() async {
        while pendingFrame != nil || pendingFrameData != nil {
            let rawData = pendingFrameData
            let b64 = pendingFrame
            pendingFrameData = nil
            pendingFrame = nil
            let seq = pendingSeq
            let image = await Task.detached(priority: .userInitiated) { () -> UIImage? in
                guard let data = rawData ?? b64.flatMap({ Data(base64Encoded: $0) }),
                      let img = UIImage(data: data) else { return nil }
                return img.preparingForDisplay() ?? img
            }.value
            if let image {
                frame = image
                lastFrameAt = Date()
                noteFrameDrawn(image.size)
                if displaySize == .zero { displaySize = image.size }
                if let seq {
                    // Drawn: the computer may send the next one.
                    // `frame`, not `seq`: an older computer reads any seq as the
                    // numbering of the input and would drop moves behind it.
                    sendOnSocket(["type": "frame_ack", "frame": .number(Double(seq))])
                    // Only the stills carry the picture while no video shows.
                    if !rtcActive { freeze.drew(seq: seq, now: Date()) }
                }
            }
        }
        decoding = false
    }

    // MARK: - Input (display points → fractions)

    private func handleInputAck(seq: Int) {
        let wasRTC = inputWatch.pending?.viaRTC == true && seq >= (inputWatch.pending?.seq ?? Int.max)
        inputWatch.noteAck(seq: seq)
        if wasRTC { rtcInputFailures = 0 }
    }

    private func probeInput(viaRTC: Bool) {
        let (msg, seq) = numberedWithSeq(["type": "input_ping"])
        if viaRTC, let rtc, rtcState == "connected", !inputWatch.rtcInputBypassed, rtc.send(msg) {
            inputWatch.noteSent(seq: seq, viaRTC: true, now: Date())
            return
        }
        inputWatch.noteSent(seq: seq, viaRTC: false, now: Date())
        sendOnSocket(msg)
    }

    private func shouldTrackAck(_ msg: JSONValue) -> Bool {
        guard let t = msg["type"]?.string else { return false }
        switch t {
        case "scroll", "scroll_to", "text", "key", "input_ping": return true
        case "pointer": return msg["action"]?.string != "move"
        default: return false
        }
    }

    private func send(_ msg: JSONValue) {
        let track = shouldTrackAck(msg)
        let (msg, seq) = numberedWithSeq(msg)
        if let rtc, rtcState == "connected", !inputWatch.rtcInputBypassed, rtc.send(msg) {
            if track { inputWatch.noteSent(seq: seq, viaRTC: true, now: Date()) }
            return
        }
        if track { inputWatch.noteSent(seq: seq, viaRTC: false, now: Date()) }
        sendOnSocket(msg)
    }

    /// A pointer move goes on the motion channel when the Mac opened one
    /// (UU Remote's split: a lost packet never holds the cursor up), else
    /// as any other input.
    private func sendMove(_ msg: JSONValue) {
        let (msg, _) = numberedWithSeq(msg)
        // While a button is held the moves are a drag: they go in order
        // after the press, on the reliable channel, so none goes missing.
        if let rtc, rtcState == "connected", !inputWatch.rtcInputBypassed, (!buttonHeld && rtc.sendMotion(msg)) || rtc.send(msg) { return }
        sendOnSocket(msg)
    }

    /// Every input message carries a rising seq: the Mac drops a move that
    /// arrives after a newer message (the motion channel is unordered).
    private func numberedWithSeq(_ msg: JSONValue) -> (JSONValue, Int) {
        guard case .object(var o) = msg else { return (msg, inputSeq) }
        if o["type"]?.string == "pointer", let a = o["action"]?.string, a != "move" { buttonHeld = a == "down" }
        inputSeq += 1
        o["seq"] = .number(Double(inputSeq))
        return (.object(o), inputSeq)
    }

    private func sendOnSocket(_ msg: JSONValue) {
        guard let s = socket else { return }
        let text = msg.text
        Task { @MainActor [weak self] in
            do {
                try await s.send(text: text)
            } catch {
                guard let self, self.socket === s, self.holders > 0 else { return }
                self.forceReconnect(reason: "socket send failed: \(error.localizedDescription)")
            }
        }
    }

    private func fraction(_ p: CGPoint) -> (JSONValue, JSONValue)? {
        Self.fraction(p, of: displaySize).map { (.number($0.x), .number($0.y)) }
    }

    /// `p` (display points) as the 0…1 fraction of the display the Mac
    /// takes, to four places (a fifth of a pixel on a 2048-wide display).
    nonisolated static func fraction(_ p: CGPoint, of display: CGSize) -> CGPoint? {
        guard display.width > 0, display.height > 0 else { return nil }
        let fx = min(max(p.x / display.width, 0), 1)
        let fy = min(max(p.y / display.height, 0), 1)
        return CGPoint(x: (fx * 10_000).rounded() / 10_000, y: (fy * 10_000).rounded() / 10_000)
    }

    /// A tap lands as a left click (two quick ones make a double click on
    /// the Mac, which counts them itself).
    func click(at p: CGPoint) {
        flushScroll()
        dropPendingMove()
        guard let (x, y) = fraction(p) else { return }
        lastClickY = Self.fraction(p, of: displaySize)?.y
        send(["type": "pointer", "action": "click", "x": x, "y": y])
        debugClicked(p)
        debugTapped()
    }

    func rightClick(at p: CGPoint) {
        flushScroll()
        dropPendingMove()
        guard let (x, y) = fraction(p) else { return }
        send(["type": "pointer", "action": "right", "x": x, "y": y])
    }

    // MARK: - Pointer (mouse mode)

    private func centerCursor() {
        cursor = CGPoint(x: displaySize.width / 2, y: displaySize.height / 2)
    }

    /// The first picture in a mode never used before: its gestures, once.
    func offerHint() {
        #if DEBUG
        // A test that chose the mode reads the page without a card over it.
        if !DevFlags.screenMouse.isEmpty { return }
        #endif
        guard !mouseHintShown,
              !UserDefaults.standard.bool(forKey: mouseMode ? Self.mouseHintKey : Self.touchHintKey) else { return }
        showMouseHint()
    }

    /// The gestures of the mode in use (`ScreenMouseHint`), for a while.
    func showMouseHint() {
        UserDefaults.standard.set(true, forKey: mouseMode ? Self.mouseHintKey : Self.touchHintKey)
        mouseHintShown = true
        mouseHintTask?.cancel()
        #if DEBUG
        if DevFlags.screenMouse != "" { return }
        #endif
        mouseHintTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(10))
            guard !Task.isCancelled else { return }
            self?.mouseHintShown = false
        }
    }

    func dismissMouseHint() {
        mouseHintTask?.cancel()
        mouseHintShown = false
    }

    /// Put the pointer at `p` (clamped to the target). The Mac hears about
    /// it at most every 1/60 s; with the button held, it is a drag there.
    func move(to p: CGPoint) {
        guard displaySize.width > 0, displaySize.height > 0 else { return }
        cursor = CGPoint(x: min(max(p.x, 0), displaySize.width), y: min(max(p.y, 0), displaySize.height))
        movePending = true
        let wait = lastMoveSent + 1.0 / 60 - CACurrentMediaTime()
        if wait <= 0 {
            flushMove()
        } else if moveFlush == nil {
            moveFlush = Task { @MainActor [weak self] in
                try? await Task.sleep(for: .seconds(wait))
                guard !Task.isCancelled else { return }
                self?.flushMove()
            }
        }
    }

    private func flushMove() {
        moveFlush?.cancel()
        moveFlush = nil
        guard movePending, let (x, y) = fraction(cursor) else { return }
        movePending = false
        lastMoveSent = CACurrentMediaTime()
        sendMove(["type": "pointer", "action": "move", "x": x, "y": y])
    }

    /// A click carries its own position: a move still waiting is moot.
    private func dropPendingMove() {
        moveFlush?.cancel()
        moveFlush = nil
        movePending = false
    }

    /// The button goes down at `p` (a drag starting).
    /// `fresh`: a single click's press, never the next of a double — a
    /// tap-and-drag selects by character, not by word.
    func pointerDown(at p: CGPoint, fresh: Bool = false) {
        flushScroll()
        dropPendingMove()
        guard let (x, y) = fraction(p) else { return }
        lastClickY = Self.fraction(p, of: displaySize)?.y
        var msg: [String: JSONValue] = ["type": "pointer", "action": "down", "x": x, "y": y]
        if fresh { msg["fresh"] = .bool(true) }
        send(.object(msg))
    }

    /// …and up: the last stretch of the drag goes first, so the Mac sees
    /// the drop where the pointer is.
    func pointerUp(at p: CGPoint) {
        flushMove()
        guard let (x, y) = fraction(p) else { return }
        send(["type": "pointer", "action": "up", "x": x, "y": y])
    }

    /// A finger dragging the picture by `d` (display points) moves the
    /// content the same way: the Mac scrolls naturally.
    ///
    /// In mouse mode the direction is the reader's (Settings → Advanced →
    /// Natural scrolling): off, the content moves against the fingers, as a
    /// mouse wheel's does. Touch mode always drags the picture directly.
    ///
    /// Steps add up and go at most once a frame: one message per finger
    /// update (up to 120 a second) used to queue up on the computer and
    /// keep it scrolling after the finger had stopped.
    func scroll(at p: CGPoint, by d: CGVector) {
        guard displaySize.width > 0, displaySize.height > 0 else { return }
        let sign: CGFloat = mouseMode && !Self.naturalScroll ? -1 : 1
        // `d` arrives as the page's scroll delta (finger drag reversed);
        // the Mac wants the finger's own movement.
        scrollRemainder.dx -= d.dx * sign
        scrollRemainder.dy -= d.dy * sign
        scrollAt = p
        scheduleScrollFlush()
    }

    /// The mirrored scrollbar: the scroll area under the pointer to
    /// `value` (0 top … 1 bottom). The latest target of a frame wins.
    func scroll(to value: Double) {
        guard displaySize.width > 0, displaySize.height > 0 else { return }
        scrollTarget = min(max(value, 0), 1)
        scrollAt = cursor
        scheduleScrollFlush()
    }

    private func scheduleScrollFlush() {
        let wait = lastScrollSent + 1.0 / 60 - CACurrentMediaTime()
        if wait <= 0 {
            flushScroll()
        } else if scrollFlush == nil {
            scrollFlush = Task { @MainActor [weak self] in
                try? await Task.sleep(for: .seconds(wait))
                guard !Task.isCancelled else { return }
                self?.flushScroll()
            }
        }
    }

    private func flushScroll() {
        scrollFlush?.cancel()
        scrollFlush = nil
        guard let p = scrollAt, let (x, y) = fraction(p) else { return }
        if let target = scrollTarget {
            scrollTarget = nil
            lastScrollSent = CACurrentMediaTime()
            send(["type": "scroll_to", "x": x, "y": y, "value": .number((target * 100_000).rounded() / 100_000)])
            debugScrolled()
        }
        let dx = scrollRemainder.dx.rounded(.towardZero)
        let dy = scrollRemainder.dy.rounded(.towardZero)
        guard dx != 0 || dy != 0 else { return }
        scrollRemainder.dx -= dx
        scrollRemainder.dy -= dy
        lastScrollSent = CACurrentMediaTime()
        send(["type": "scroll", "x": x, "y": y, "dx": .number(dx), "dy": .number(dy)])
        debugScrolled()
    }

    /// ⌘ ⌃ ⌥ ⇧ held from the keyboard bar, applied to the next key or
    /// character (or every one, while locked).
    var modifiers = ScreenModifiers()

    /// Text the phone's keyboard composed. With a modifier held from the
    /// bar, each character is a key press instead, so ⌃ then "c" is ⌃C.
    func type(_ text: String) {
        guard !text.isEmpty else { return }
        if modifiers.isActive {
            for ch in text {
                if let combo = RemoteKeyMap.combo(forCharacter: ch, adding: modifiers.held) {
                    send(["type": "key", "key": .string(combo)])
                } else {
                    send(["type": "text", "text": .string(String(ch))])
                }
            }
            modifiers.consume()
            return
        }
        send(["type": "text", "text": .string(text)])
    }

    /// Sends composed text from the bottom local input bar cleanly, bypassing
    /// any held bar modifiers and translating line breaks into Enter presses.
    func sendLocalText(_ text: String, pressEnter: Bool) {
        let actions = ScreenLocalInput.actions(for: text, pressEnter: pressEnter)
        guard !actions.isEmpty else { return }
        for action in actions {
            switch action {
            case .text(let s):
                send(["type": "text", "text": .string(s)])
            case .enter:
                send(["type": "key", "key": "Enter"])
            }
        }
    }

    /// A key or combo in the helper's spelling: "Enter", "Escape", "cmd+c", "up".
    /// Modifiers held from the bar join it.
    func key(_ name: String) {
        let combo = modifiers.isActive ? RemoteKeyMap.join(name, adding: modifiers.held) : name
        modifiers.consume()
        send(["type": "key", "key": .string(combo)])
    }

    /// One half of a key held as long as a finger stays on it (the game
    /// pad): "down" as it lands, "up" as it lifts.
    func keyPhase(_ name: String, down: Bool) {
        send(["type": "key", "key": .string(name), "phase": .string(down ? "down" : "up")])
    }

    // MARK: Menu bar and Dock

    static let macMenuBarKey = "screen.macMenuBar"
    static let macDockKey = "screen.macDock"

    /// Shows or auto-hides the Mac's menu bar or Dock; the choice is kept
    /// and asked for again each time the phone comes back (the Mac puts
    /// its own back once the phone has been gone a while).
    func setMacChrome(menuBar: Bool? = nil, dock: Bool? = nil) {
        var msg: [String: JSONValue] = ["type": "mac_chrome"]
        if let menuBar {
            UserDefaults.standard.set(menuBar, forKey: Self.macMenuBarKey)
            msg["menuBar"] = .bool(menuBar)
        }
        if let dock {
            UserDefaults.standard.set(dock, forKey: Self.macDockKey)
            msg["dock"] = .bool(dock)
        }
        if var c = macChrome {
            if let menuBar { c.menuBar = menuBar }
            if let dock { c.dock = dock }
            macChrome = c
        }
        sendOnSocket(.object(msg))
    }

    /// The phone's choice, once a connection: only what the user switched.
    private func syncMacChrome() {
        guard !macChromeAsked, let c = macChrome else { return }
        macChromeAsked = true
        let d = UserDefaults.standard
        let menuBar = d.object(forKey: Self.macMenuBarKey) == nil ? nil : d.bool(forKey: Self.macMenuBarKey)
        let dock = d.object(forKey: Self.macDockKey) == nil ? nil : d.bool(forKey: Self.macDockKey)
        let wantMenu = menuBar.flatMap { $0 == c.menuBar ? nil : $0 }
        let wantDock = dock.flatMap { $0 == c.dock ? nil : $0 }
        guard wantMenu != nil || wantDock != nil else { return }
        var msg: [String: JSONValue] = ["type": "mac_chrome"]
        if let wantMenu { msg["menuBar"] = .bool(wantMenu) }
        if let wantDock { msg["dock"] = .bool(wantDock) }
        sendOnSocket(.object(msg))
    }

    // MARK: Privacy screen

    static let privacyScreenKey = "screen.privacyScreen"
    static var privacyScreenChoice: Bool { UserDefaults.standard.bool(forKey: privacyScreenKey) }

    /// Blacks out, or brings back, the computer's own monitors; the choice
    /// is kept and asked for again each time the phone comes back. On while
    /// it was lifted at the computer puts it back up.
    func setPrivacyScreen(_ on: Bool) {
        UserDefaults.standard.set(on, forKey: Self.privacyScreenKey)
        privacy.flipped(on)
        sendOnSocket(["type": "privacy_screen", "on": .bool(on)])
    }

    // MARK: The Session sheet's facts

    /// The computer's name, as its pairing has it.
    var computerName: String { backend?.displayName ?? "" }
    /// The link to the computer is end-to-end encrypted.
    var linkEncrypted: Bool { backend?.isEncrypted ?? false }

    /// Bring an app's window to the front, the whole desktop shown (the
    /// laptop's dock of apps).
    func focus(window id: Int) {
        sendOnSocket(["type": "focus_window", "id": .number(Double(id))])
    }

    /// Show another of the monitor's workspaces (Hyprland, Sway).
    func show(workspace id: String) {
        sendOnSocket(["type": "workspace", "id": .string(id)])
    }

    /// A combo exactly as given, bar modifiers aside: auto-repeat of a held
    /// hardware key.
    func rawKey(_ combo: String) {
        send(["type": "key", "key": .string(combo)])
    }

    /// Put the phone's clipboard on the Mac's and paste it there. Reading
    /// the pasteboard is what shows the system's paste notice, so this
    /// only happens on an explicit tap.
    @discardableResult
    func pastePhoneClipboard() -> Bool {
        guard let text = UIPasteboard.general.string, !text.isEmpty else { return false }
        send(["type": "clipboard", "text": .string(text), "paste": .bool(true)])
        return true
    }
}

/// The Mac's menu bar and Dock: shown (true) or auto-hidden.
struct ScreenMacChrome: Equatable {
    var menuBar: Bool
    var dock: Bool

    init(menuBar: Bool, dock: Bool) {
        self.menuBar = menuBar
        self.dock = dock
    }

    init?(_ json: JSONValue) {
        guard let m = json["menuBar"]?.bool, let d = json["dock"]?.bool else { return nil }
        menuBar = m
        dock = d
    }
}

/// What the Mac's encoder reported for the video link (see `rtc_stats` in
/// screen-live.ts). The numbers explain a soft picture: a low rate with
/// `limit == "bandwidth"` is the network, a high quantizer is the encoder
/// starved of bits, `relay` in the path means TURN carried it.
struct ScreenLinkStats: Equatable {
    var width = 0
    var height = 0
    var fps = 0
    var kbps = 0
    var targetKbps = 0
    var qp = 0
    var rttMs = 0
    var codec = ""
    var profile = ""
    var encoder = ""
    var path = ""
    var limit = ""

    init(_ json: JSONValue) {
        width = json["width"]?.int ?? 0
        height = json["height"]?.int ?? 0
        fps = json["fps"]?.int ?? 0
        kbps = json["kbps"]?.int ?? 0
        targetKbps = json["targetKbps"]?.int ?? 0
        qp = json["qp"]?.int ?? 0
        rttMs = json["rttMs"]?.int ?? 0
        codec = json["codec"]?.string ?? ""
        profile = json["profile"]?.string ?? ""
        encoder = json["encoder"]?.string ?? ""
        path = json["path"]?.string ?? ""
        limit = json["limit"]?.string ?? ""
    }

    /// "4.2 Mbit/s" (what is actually arriving right now).
    var brief: String { Self.rate(kbps) }

    static func rate(_ kbps: Int) -> String {
        kbps >= 1000 ? String(format: "%.1f Mbit/s", Double(kbps) / 1000) : "\(kbps) kbit/s"
    }

    private var codecName: String {
        let name = codec.isEmpty ? "video" : codec
        guard name.lowercased() == "h264", profile.count == 6 else { return name }
        switch profile.prefix(2) {
        case "64": return "H.264 High"
        case "4d": return "H.264 Main"
        default: return "H.264 Baseline"
        }
    }

    /// The road the picture takes, in words: the local network, straight
    /// across the internet, or through the relay.
    var route: ScreenLinkRoute? {
        if path.contains("relay") { return .relay }
        if path.contains("srflx") || path.contains("prflx") { return .internet }
        return path.isEmpty || path.contains("?") ? nil : .local
    }

    private var pathName: String {
        if path.contains("relay") { return "relay" }
        if path.contains("srflx") || path.contains("prflx") { return "direct" }
        return path.isEmpty || path.contains("?") ? "" : "local"
    }

    /// "H.264 High · 1920×1080 · 24 fps · 4.2 Mbit/s · QP 24 · direct"
    var detail: String {
        var parts = [codecName]
        if width > 0 { parts.append("\(width)×\(height)") }
        parts.append("\(fps) fps")
        parts.append(brief)
        if qp > 0 { parts.append("QP \(qp)") }
        if !pathName.isEmpty { parts.append(pathName) }
        if rttMs > 0 { parts.append("\(rttMs) ms") }
        if limit == "bandwidth" || limit == "cpu" { parts.append("\(limit)-limited") }
        return parts.joined(separator: " · ")
    }
}

enum ScreenUnlockState: Equatable {
    case idle
    case unlocking
    case failed(String)
}

/// Keeps the phone from dimming and locking while a computer's screen is
/// in view. Counted, so two screens open at once don't undo each other.
@MainActor
enum ScreenAwake {
    private static var count = 0

    static func hold(_ on: Bool) {
        count = max(0, count + (on ? 1 : -1))
        UIApplication.shared.isIdleTimerDisabled = count > 0
    }
}

enum ScreenLinkRoute {
    case local, internet, relay

    var title: LocalizedStringResource {
        switch self {
        case .local: "Local Network"
        case .internet: "Internet"
        case .relay: "Relay"
        }
    }

    var symbol: String {
        switch self {
        case .local: "wifi"
        case .internet: "globe"
        case .relay: "point.3.connected.trianglepath.dotted"
        }
    }
}

/// Notification observers that go when their holder does.
final class ObserverTokens: @unchecked Sendable {
    var tokens: [NSObjectProtocol] = []
    deinit { for t in tokens { NotificationCenter.default.removeObserver(t) } }
}
