// The Mac's screen filling the phone: the one page that turns with it. A
// desktop is wider than it is tall, so the phone on its side shows it at
// about twice the size the portrait tab can. Flat, it is a real full
// screen (as Yosei's, which the user held up as the one to follow,
// 2026-12-06): no status bar, no band of buttons, the picture edge to
// edge, the camera over it as over any full-screen picture. The bar
// (close, status, rotate, mouse mode, mic, keys) waits behind a small handle at the top
// and comes down over the picture when it is tapped or pulled; a tap
// anywhere else puts it away. A keyboard button sits in the bottom-left
// corner; the keys and the phone's keyboard it brings up float over the
// picture, which keeps its size (drag to see what they cover).

import SwiftUI

struct ScreenFullView: View {
    let live: ScreenLiveModel
    /// The Screen tab's reading of the hinge, when the tab presented this
    /// page: one reader for both, so the tab and this page never disagree.
    var hostFolded: Bool? = nil
    /// Folding on the Screen tab opened this page. It came up with no
    /// motion of its own and nothing behind it yet: the picture goes up
    /// from the tab's into the lid as the black comes in behind it.
    var openedByFold = false
    /// Where the tab's picture is (global), for the fold to start from.
    var dock: CGRect? = nil
    /// Opened by the hand folding the phone, this far into the fold: the
    /// fold counts on from there, the picture still at the tab's.
    var handStart: Double? = nil
    let onClose: () -> Void
    /// Opened by the fold, which went back flat before it got there: the
    /// tab takes over again, nothing moving.
    var onDocked: () -> Void = {}

    init(live: ScreenLiveModel, hostFolded: Bool? = nil, openedByFold: Bool = false, dock: CGRect? = nil,
         handStart: Double? = nil, onClose: @escaping () -> Void, onDocked: @escaping () -> Void = {}) {
        (self.live, self.hostFolded, self.openedByFold, self.dock, self.handStart, self.onClose, self.onDocked)
            = (live, hostFolded, openedByFold, dock, handStart, onClose, onDocked)
        if openedByFold {
            _deckShown = State(initialValue: true)
            _origin = State(initialValue: dock)
            _reach = State(initialValue: ScreenLaptopMotion.backdropReach)
            _handBase = State(initialValue: min(handStart ?? 0, 0.9))
        } else {
            // Already folded: the page opens as the laptop, not the plain
            // page turning into one.
            let folded = DevFlags.screenLaptop || hostFolded == true
            _shownLaptop = State(initialValue: folded)
            _deckShown = State(initialValue: folded)
            _lit = State(initialValue: folded)
            _progress = State(initialValue: folded ? 1 : 0)
        }
    }

    @Environment(\.verticalSizeClass) private var vertical
    /// Regular width (an iPad, an open iPhone Duo): the window turns
    /// with the device and has room either way, so no rotate button.
    @Environment(\.horizontalSizeClass) private var horizontal
    @State private var zoom = PageZoom()
    @State private var sessionShown = false
    @AppStorage(ScreenGameMode.key) private var gameRaw = ScreenGameMode.off.rawValue
    @State private var gameController = ScreenGameController()
    /// The key bar as it was last left: shut until it is first opened.
    @AppStorage("screen.keysShown") private var keysShown = false
    /// Tap the status pill: codec, frame rate and path instead of just the rate.
    @State private var linkDetail = false
    /// The device is half folded with its hinge across (iPhone Duo on the
    /// table like a laptop).
    @State private var laptopPosture = false
    /// The laptop layout forced on or off by hand; nil follows the posture.
    /// A change of posture hands the choice back.
    @State private var laptopChoice: Bool? = DevFlags.screenLaptop ? true : nil
    /// Mouse mode as it was before the laptop layout turned it on.
    @State private var mouseBeforeLaptop: Bool?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    // The fold (see Folding): how far into the lid the picture is drawn,
    // whether the page is laid out as the laptop (only at rest there), the
    // keys there and lit, and where the picture started.
    @State private var progress: Double = 0
    @State private var shownLaptop = false
    @State private var deckShown = false
    /// The bar is down over the picture (the handle tapped or pulled).
    private var chromeShown: Bool {
        get { live.fullBarShown }
        nonmutating set { live.fullBarShown = newValue }
    }
    /// The camera's housing (global insets of the window): the one part of
    /// the screen the picture keeps clear of, flat.
    @State private var housing = ScreenHousing()

    /// Flat, neither folded nor folding: the picture has the whole screen
    /// and the bar hides behind its handle.
    private var flat: Bool { !shownLaptop && !deckShown }
    /// The bar is over the picture: put down by hand, or while there is no
    /// picture to cover (connecting, an error: the status and Close matter).
    private var chromeUp: Bool { chromeShown || !live.hasPicture }
    /// A folded iPhone Duo's outer display: the system's status stands in
    /// a column down the right edge, and the controls go down it under the
    /// status, Yosei's way (ScreenRail). Upright only: sideways a phone's
    /// camera makes a column of its own, too narrow a room for them.
    private var railed: Bool { live.hasPicture && railColumn > 0 }
    /// The rail's column down the right edge: a folded Duo's status
    /// column, or on a Duo opened out, where the system keeps none, one of
    /// the rail's own that the picture keeps clear of. Opened out upright
    /// there was no rail, so no way to leave the page or reach its keys
    /// (photo, 2026-12-10 20:52).
    private var railColumn: CGFloat {
        guard flat, !landscape else { return 0 }
        if housing.right >= ScreenRailMetrics.minColumn { return housing.right }
        return OrientationLock.isDuo ? ScreenRailMetrics.ownColumn : 0
    }
    /// Whether the bottom keys bar is laid out from the screen's own right
    /// edge rather than inside the trailing safe area: always while the rail
    /// is there, the way the rail itself is (`.ignoresSafeArea()`), so the
    /// two are measured from the same edge. Left to the safe area, the bar
    /// ran under the rail wherever the system did not inset it by the
    /// column (an opened-out Duo, Discord: EC). Landscape camera cutouts
    /// keep `railed == false` so they stay respected.
    nonisolated static func keysBarIgnoresTrailingSafeArea(railed: Bool, anyKeyboardShown: Bool) -> Bool {
        railed
    }

    /// Trailing padding for `screen.keysBar`, from the screen's edge while
    /// railed (see above):
    /// - With the keyboard or local input up, the rail is hidden and the bar
    ///   uses the full width above the keyboard (`8 pt` margin).
    /// - With the rail visible beside the picture, the whole rail column
    ///   plus the margin, whatever the system's own trailing inset is.
    nonisolated static func keysBarTrailingPadding(
        railed: Bool,
        anyKeyboardShown: Bool,
        railColumn: CGFloat,
        housingRight: CGFloat
    ) -> CGFloat {
        guard railed, !anyKeyboardShown else { return 8 }
        return railColumn + 8
    }

    private var keysBarSpansRightColumn: Bool {
        Self.keysBarIgnoresTrailingSafeArea(railed: railed, anyKeyboardShown: live.anyKeyboardShown)
    }

    private var keysBarTrailing: CGFloat {
        Self.keysBarTrailingPadding(
            railed: railed,
            anyKeyboardShown: live.anyKeyboardShown,
            railColumn: railColumn,
            housingRight: housing.right
        )
    }

    /// The window orb is up: on the whole desktop of a Mac that takes its
    /// asks, the picture flat and unlocked.
    private var orbShown: Bool {
        live.windowOrbSupported && live.windowTarget == nil && live.hasPicture && !live.locked
            && !shownLaptop && !deckShown
            && !railed // the rail's app button is the orb's: one is enough
    }
    /// The hinge says how far it is folded: the keys are built ahead.
    @State private var deckReady = false
    @State private var lit = false
    @State private var origin: CGRect?
    /// The black behind and the top bar come in with the fold, opaque from
    /// this far in (0: always), while the Screen tab shows underneath.
    @State private var reach: Double = 0
    /// Reduce Motion, opened by the fold: the black fades in instead.
    @State private var veil: Double = 1
    @State private var pictureOpacity: Double = 1
    @State private var rooms = ScreenLaptopRooms()
    /// Counts each run to an end, so a newer one calls off the one before.
    @State private var motion = 0
    @State private var running = false
    /// The hand on the hinge: when it last moved and where to, the most it
    /// has had the keys lit at, and each move (`handTick`), to notice it
    /// let go.
    @State private var handLast = Date.distantPast
    @State private var handRaw: Double = 0
    @State private var handTick = 0
    @State private var handIdle = 0
    @State private var restTick = 0
    @State private var restEnd: Double = 0
    @State private var handSeen = false
    @State private var handPeak: Double = 0
    /// How far the hand had folded when the tab opened this page.
    @State private var handBase: Double = 0
    /// The hinge reports too seldom to follow: the fold runs on its own.
    @State private var coarseSteps = 0
    @State private var coarseHand = false
    @State private var landedOnce = false
    @State private var settled = false
    /// Where the floating keyboard bar starts (global); nil when it is not up.
    @State private var barTop: CGFloat?
    /// The floating keyboard bar's height, its padding in.
    @State private var barHeight: CGFloat = 0
    /// The top safe inset where the top bar sits; 0 sideways on a phone.
    @State private var barTopInset: CGFloat = 1

    private var landscape: Bool { vertical == .compact }
    /// The page is wider than tall, whatever the size class: an open Duo
    /// or an iPad on its side is regular both ways, and read as upright.
    @State private var wide = false
    private var posture: Bool { hostFolded ?? laptopPosture }
    /// The laptop layout: the screen above the hinge, keys and trackpad below.
    private var laptop: Bool { laptopChoice ?? posture }
    /// As last left, every way up (shut at first): the picture is the
    /// page, and the keys stood across the bottom of an iPad's screen
    /// unasked; who types a lot opens them once, not on every visit.
    /// The keys bar, put out by hand, or with the keyboard: the keyboard's
    /// field is in it, so one that came up by itself (a click into a field
    /// on the Mac) brought nothing up while the bar was put away.
    private var showsKeys: Bool { keysShown || (flat && live.anyKeyboardShown) }
    private var aspect: CGFloat { ScreenStage.aspect(of: live) }
    /// Mouse mode with the phone upright: the picture goes to the top and
    /// the room under it, down to the keys, is a trackpad of its own.
    /// Fitting the phone, a zoom stays in the split: leaving it for the
    /// whole page would make the Mac's display again at the page's shape.
    /// Never on a page wider than tall: an open Duo on its side (regular
    /// both ways) made the Mac's display a strip across the top and left a
    /// third of the screen an empty pad under it; there the picture itself
    /// is the trackpad, as sideways on a phone.
    private var padWanted: Bool {
        padOn && live.mouseMode && !landscape && !wide && !shownLaptop && !deckShown
            && (fitsPhone || (zoom.scale <= 1.001 && live.scaleMode == .fit))
    }
    /// Shut, the picture takes the pad's room and is itself the trackpad.
    @AppStorage(ScreenLiveModel.padKey) private var padOn = true
    @AppStorage(ScreenLiveModel.fitPhoneKey) private var fitPhone = ScreenLiveModel.fitPhoneDefault
    /// "Fit to phone screen" is on and the Mac can make the display.
    private var fitsPhone: Bool { fitPhone && live.phoneDisplayOffered }

    /// The page in steps: as one chain Xcode 26 gives up type-checking it.
    var body: some View { onShow(bars(following(controls(stage)))) }

    private var stage: some View {
        ZStack {
            Color.black.ignoresSafeArea()
                .modifier(ScreenLaptopReach(progress: progress, reach: reach))
                .opacity(veil)
            // Two bands, the bar's above the picture's, whatever the safe
            // area: the bar keeps to the top (only the status bar and the
            // camera above it) and the picture, the lid and the keys start
            // at its bottom edge. Floating over the picture, the bar sat
            // under a Duo's tall status bar, 70 points down, right over the
            // Mac's menu bar and Chrome's tabs (photo, 2026-11-29 21:45).
            // Folded with the keys lit, the bar is a band across the lid's
            // top edge instead (the layout's), in the black the status bar
            // leaves there; the deck keeps only the keys and the trackpad
            // (photo, a Duo half folded, 2026-11-30 15:25).
            VStack(spacing: 0) {
                // Folding, folded: the bar keeps a band of its own above the
                // lid (a Duo's tall status bar put a floating bar right over
                // the Mac's menu bar, 2026-11-29 21:45), or the lid's band.
                if !barOnLid, !flat {
                    topBar
                        .modifier(ScreenLaptopReach(progress: progress, reach: reach))
                        .opacity(veil)
                        .transition(.opacity)
                        .zIndex(1)
                }
                ScreenLaptopLayout(live: live, folded: shownLaptop, progress: progress, origin: origin,
                                   deckShown: deckShown, deckReady: deckReady, lit: lit, zoom: $zoom,
                                   fills: !(shownLaptop || deckShown), underTop: barTop,
                                   restBottom: nil,
                                   barInLid: barOnLid,
                                   onRooms: { rooms = $0 },
                                   onLeave: { Haptics.selection(); laptopChoice = false },
                                   onClose: close) {
                    content.opacity(pictureOpacity)
                } bar: { lidBar }
            }
            .animation(M.enter.animation(barOnLid ? M.darkOut : M.lightIn), value: barOnLid)
        }
        // The bar floats over the picture's top (the handle while it is
        // put away). Folded with the keys lit, it is the lid's band instead.
        .overlay {
            if flat, chromeShown, live.hasPicture {
                // A tap beside the bar puts it away, as any menu's would.
                Color.black.opacity(0.001)
                    .ignoresSafeArea()
                    .onTapGesture { hideChrome() }
                    .accessibilityHidden(true)
            }
        }
        .overlay(alignment: .top) {
            VStack(spacing: 0) {
                // The handle stays over the bar while it is down: the same
                // tap puts it back. With no picture yet the bar is simply
                // there (the status and Close matter), no handle to it.
                if flat, live.hasPicture { handle }
                if flat, chromeUp {
                    topBar
                        .modifier(ScreenLaptopReach(progress: progress, reach: reach))
                        .opacity(veil)
                        .gesture(DragGesture(minimumDistance: 10).onEnded { v in
                            if v.translation.height < -10 { hideChrome() }
                        })
                        .transition(.move(edge: .top).combined(with: .opacity))
                }
            }
            .animation(.timingCurve(0.23, 1, 0.32, 1, duration: chromeUp ? 0.26 : 0.2), value: chromeUp)
        }
    }

    private func controls(_ page: some View) -> some View {
        page
        .overlay(alignment: .bottomLeading) {
            VStack(alignment: .leading, spacing: 8) {
                if floatingCloseShown {
                    floatingCloseButton
                        .transition(.opacity.combined(with: .scale(scale: 0.92, anchor: .bottomLeading)))
                }
                if keyboardButtonShown {
                    floatingKeyboardButton
                        .transition(.opacity.combined(with: .scale(scale: 0.92, anchor: .bottomLeading)))
                }
            }
            .padding(.leading, housing.left > 0 ? 8 : 14)
            .padding(.bottom, 8)
        }
        .animation(.timingCurve(0.23, 1, 0.32, 1, duration: 0.2), value: keyboardButtonShown)
        .animation(.timingCurve(0.23, 1, 0.32, 1, duration: 0.2), value: floatingCloseShown)
        .overlay {
            // The phone's keyboard up, the row over it has the same
            // buttons: the rail would stand half under the keyboard.
            if railed, !live.anyKeyboardShown {
                ScreenRail(live: live, keysUp: showsKeys, onKeyboard: railKeyboard, onClose: close) { moreMenu(rail: true) }
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomTrailing)
                    .padding(.trailing, max(0, (railColumn - ScreenRailMetrics.width) / 2))
                    // Its room: the apps' column scrolls in it, never runs
                    // off the top of the screen.
                    .padding(.top, housing.top + 18)
                    .padding(.bottom, 18)
                    .ignoresSafeArea()
                    .transition(.opacity)
            }
        }
        .animation(.timingCurve(0.23, 1, 0.32, 1, duration: 0.2), value: railed)
        // Games: held keys over the picture, or a controller's note while
        // none is connected. Out of the way of typing.
        .overlay {
            if live.bound, live.hasPicture, !live.anyKeyboardShown, !showsKeys {
                switch game {
                case .keys:
                    ScreenGamePad(live: live)
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
                        .padding(.trailing, railed ? ScreenRailMetrics.width + 12 : 0)
                        .transition(.opacity)
                case .controller where gameController.connected == nil:
                    ScreenGameControllerChip(controller: gameController)
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
                        .padding(.bottom, 28)
                        .padding(.trailing, railed ? ScreenRailMetrics.width + 12 : 0)
                        .allowsHitTesting(false)
                        .transition(.opacity)
                default:
                    EmptyView()
                }
            }
        }
        .animation(.timingCurve(0.23, 1, 0.32, 1, duration: 0.2), value: gameRaw)
        .onChange(of: game == .controller && live.bound, initial: true) { _, on in
            if on { gameController.start(live) } else { gameController.stop() }
        }
        .onDisappear { gameController.stop() }
        .animation(.timingCurve(0.23, 1, 0.32, 1, duration: 0.2), value: live.keyboardShown)
    }

    private func following(_ page: some View) -> some View {
        page
        .onGeometryChange(for: Bool.self) { $0.size.width > $0.size.height } action: { wide = $0 }
        .background {
            // The window's insets change with the status bar going and the
            // phone turning; the housing is read from the window each time.
            Color.clear.ignoresSafeArea()
                .onGeometryChange(for: [CGFloat].self) { g in
                    [g.size.width, g.size.height, g.safeAreaInsets.top, g.safeAreaInsets.leading, g.safeAreaInsets.trailing]
                } action: { _ in housing = ScreenHousing.read(Self.keyWindow) }
        }
        .onChange(of: flat) { _, now in if !now { chromeShown = false } }
        // The Control picker covers the page: the bar goes away under it,
        // not left standing over the dimmed picture when it closes.
        .onChange(of: live.targetPickerOn) { _, on in
            if on != nil, flat, live.hasPicture { withAnimation(Motion.snappy) { chromeShown = false } }
        }
        .onScreenLaptopPosture { now in
            guard hostFolded == nil else { return }
            laptopPosture = now
            laptopChoice = DevFlags.screenLaptop ? true : nil
        } hand: { follow($0) }
        .task(id: handTick) {
            guard handTick > 0 else { return }
            try? await Task.sleep(for: M.handIdle)
            guard !Task.isCancelled else { return }
            // Through a state change: this closure's copy of the page is as
            // it was at the hand's last move (an older posture).
            handIdle += 1
        }
        .onChange(of: handIdle) { letGo() }
        .onChange(of: restTick) { rest(restEnd) }
        .onChange(of: hostFolded) { _, now in
            if now != nil { laptopChoice = DevFlags.screenLaptop ? true : nil }
        }
        .onChange(of: laptop, initial: true) { old, on in
            enterLaptop(on, changed: old != on)
            guard old != on else { return }
            if settled { postureChanged(on) } else { snap(on) }
        }
    }

    private func bars(_ page: some View) -> some View {
        page
        // The keys bar floats over the page's bottom, below the picture
        // (ScreenStage.restBottom): one taking a row in the stack pushed
        // the picture's bottom under the keys.
        .overlay(alignment: .bottom) {
            VStack(spacing: 0) {
                Group {
                    if live.locked, live.connected {
                        ScreenUnlockCard(live: live)
                            .transition(.opacity.combined(with: .move(edge: .bottom)))
                    } else if live.unlockAtComputer, live.connected, live.hasPicture {
                        ScreenUnlockAtComputerCard(hint: live.unlockHint)
                            .transition(.opacity.combined(with: .move(edge: .bottom)))
                    } else if live.mouseHintShown, live.hasPicture, !shownLaptop {
                        ScreenMouseHint(live: live)
                            .transition(.opacity.combined(with: .move(edge: .bottom)))
                    }
                }
                // Measured from the screen's edge while railed: the cards
                // keep clear of the rail's column, as the keys bar does.
                .padding(.trailing, railed && !live.anyKeyboardShown ? railColumn : 0)
                bottomBar
            }
            .ignoresSafeArea(.container, edges: keysBarSpansRightColumn ? .trailing : [])
        }
        .animation(Motion.snappy, value: live.locked)
        .animation(Motion.snappy, value: live.unlockAtComputer)
        .animation(Motion.snappy, value: live.mouseHintShown)
        .onChange(of: live.hasPicture, initial: true) { _, has in if has { live.offerHint() } }
        .animation(Motion.snappy, value: live.dictation.state != .idle)
        // The Control picker, drawn over the page (see ScreenTargetPanel),
        // above both bars.
        .overlay { ScreenTargetPanel(live: live, host: .fullScreen) }
        .overlay { ScreenWindowWallPanel(live: live) }
    }

    private func onShow(_ page: some View) -> some View {
        page
        // Flat, nothing of the phone's own over the picture: no status bar,
        // the home indicator fading, and every edge the picture reaches
        // answers the picture first: a pull from the top (the Mac's menu
        // bar) only shows the system's tab, a swipe up from the bottom
        // (its Dock) only the home indicator, and a tap there clicks.
        .statusBarHidden(landscape || flat)
        .persistentSystemOverlays(flat ? .hidden : .automatic)
        .defersSystemGestures(on: flat ? .all : [])
        .preferredColorScheme(.dark)
        .onAppear {
            arrive()
            live.retain()
            OrientationLock.screenPagesShown += 1
            Log.view.info("screen page: appeared (mask \(OrientationLock.describe(OrientationLock.mask)), sideways \(OrientationLock.isSideways))")
            // A page the rotate button pinned sideways keeps the pin when it
            // comes back on show: on a phone a sheet (the Control picker) or
            // a re-render can take it off screen and put it back, and an
            // unpinned mask then turned it upright under a phone held upright
            // within a second (Discord: jym). Only a pin some other page left
            // (upright-only) is handed back.
            if OrientationLock.mask != .landscape {
                OrientationLock.allow(OrientationLock.base)
            }
            #if DEBUG
            if DevFlags.screenLandscape {
                Task { @MainActor in
                    try? await Task.sleep(for: .milliseconds(1200))
                    OrientationLock.request(.landscapeRight)
                }
            }
            if DevFlags.dictationSample {
                Task { @MainActor in
                    try? await Task.sleep(for: .milliseconds(2500))
                    live.dictation.startSample()
                }
            }
            if DevFlags.clipboardSample {
                Task { @MainActor in
                    try? await Task.sleep(for: .milliseconds(3000))
                    live.debugReceive(["type": "clipboard", "text": "Copied on the Mac, now on the phone"])
                }
            }
            #endif
        }
        .onDisappear {
            live.release()
            OrientationLock.screenPagesShown -= 1
            Log.view.info("screen page: disappeared")
            // Fallback for a dismissal that did not come through close():
            // pinned sideways by the rotate button, the chat beneath must
            // turn upright too, or it stays on its side under a phone whose
            // rotation lock keeps it from turning back (Discord: jym).
            // close() asks before the cover goes, and that ask can be lost
            // to the dismissal: ask again once it is gone, whenever the
            // window is still sideways while the phone is not held so.
            // Not for a disappear that a re-render follows with an appear:
            // the half-second wait and the count of pages shown see to it.
            Task { @MainActor in
                try? await Task.sleep(for: .milliseconds(500))
                guard OrientationLock.screenPagesShown <= 0 else { return }
                let pinned = OrientationLock.mask == .landscape
                OrientationLock.allow(OrientationLock.base)
                if pinned || (OrientationLock.isSideways && !UIDevice.current.orientation.isLandscape) {
                    OrientationLock.request(.portrait)
                }
            }
        }
    }

    /// The rotate button, for a phone with its rotation lock on (it never
    /// turns by itself then). Sideways pins landscape until it is pressed
    /// again; upright hands the choice back to the phone, so one held on its
    /// side with the lock off simply turns back.
    private func turn() {
        Haptics.selection()
        if OrientationLock.isSideways {
            OrientationLock.allow(OrientationLock.base)
            OrientationLock.request(.portrait)
        } else {
            OrientationLock.allow(.landscape)
            OrientationLock.request(.landscapeRight)
        }
    }

    /// The laptop's trackpad drives the pointer, so mouse mode comes on with
    /// it, and goes back to what it was after. A zoom measured in the other
    /// layout's room no longer lines up.
    private func enterLaptop(_ on: Bool, changed: Bool) {
        if changed { zoom = PageZoom() }
        if on {
            guard mouseBeforeLaptop == nil else { return }
            mouseBeforeLaptop = live.mouseMode
            live.mouseMode = true
            live.dismissMouseHint()
        } else if let before = mouseBeforeLaptop {
            mouseBeforeLaptop = nil
            live.mouseMode = before
        }
    }

    // MARK: - Folding

    private typealias M = ScreenLaptopMotion
    private typealias P = ScreenLaptopPosture

    private static var still: Transaction {
        var t = Transaction(animation: nil)
        t.disablesAnimations = true
        return t
    }

    /// The page came up. Opened by the fold, the picture goes on from the
    /// tab's: on its own when the hinge only says it is folded, with the
    /// hand when it says how far (if the hand has let go already, the rest
    /// on its own). Otherwise the posture's first reading (just after) only
    /// sets the layout.
    private func arrive() {
        guard openedByFold else {
            Task { @MainActor in
                try? await Task.sleep(for: .milliseconds(300))
                settled = true
            }
            return
        }
        settled = true
        DispatchQueue.main.async {
            if reduceMotion {
                veil = 0
                crossfade(true)
                withAnimation(M.enter.animation(M.fade)) { veil = 1 }
            } else if handStart == nil || laptop {
                timed(true)
            } else {
                handTick += 1
            }
        }
    }

    /// The posture's first reading: the layout as it is, no motion.
    private func snap(_ on: Bool) {
        motion += 1
        running = false
        withTransaction(Self.still) {
            shownLaptop = on
            deckShown = on
            lit = on
            progress = on ? 1 : 0
            origin = nil
        }
        if on { landedOnce = true }
    }

    /// The posture changed: the fold goes to its end, unless the hand is
    /// still on the hinge (letting go finishes it).
    private func postureChanged(_ on: Bool) {
        let end: Double = on ? 1 : 0
        if !running, abs(progress - end) < 0.001 { rest(end); return }
        if laptopChoice != nil || reduceMotion || coarseHand || !handSeen { timed(on); return }
        if Date().timeIntervalSince(handLast) < 0.2 { return }
        finish(to: end)
    }

    /// The hinge moved: the picture goes where the hand has the lid, the
    /// keys light once it has cleared them and go dark as soon as the lid
    /// starts back down.
    private func follow(_ raw: Double) {
        // Laid out as the laptop, the lid's angle moves nothing, as on a
        // laptop tilting its lid back or forward: only the posture going
        // (the hinge most of the way back to flat) unfolds it. Followed
        // after landing, a lid tilted past the angle it landed at (122°)
        // drew the picture back toward the flat page, the keys went dark,
        // and letting go put it all back, over and over as the lid moved
        // (screen recording, 2026-12-03 02:40).
        if shownLaptop, laptop, !running {
            handRaw = raw
            return
        }
        let now = Date()
        let dt = now.timeIntervalSince(handLast)
        // Too far apart to draw a hand from (a hinge that reports only
        // now and then): the fold runs on its own from the posture.
        if !deckReady, !reduceMotion { deckReady = true }
        if dt < 0.05 {
            // Fine-grained after all: a gap was this page's own stall.
            coarseSteps = 0
        } else if dt > 0.09, dt < 1, abs(raw - handRaw) > 0.12 {
            coarseSteps += 1
            if coarseSteps >= 3, !coarseHand {
                coarseHand = true
                Log.view.info("hinge angle too coarse to follow: the fold runs on its own")
            }
        }
        handLast = now
        handRaw = raw
        guard !coarseHand, !reduceMotion, laptopChoice == nil else { return }
        let p = handBase > 0 ? max(0, (raw - handBase) / (1 - handBase)) : raw
        guard deckShown || p > 0.001 else { return }
        handSeen = true
        motion += 1
        running = false
        handTick += 1
        withTransaction(Self.still) {
            if !deckShown {
                origin = origin ?? rooms.full
                deckShown = true
            }
            if shownLaptop, p < 0.999 { shownLaptop = false }
        }
        let rising = p >= progress
        // Sample to sample, as the hand goes; after a stall (the page just
        // put up), a short ease catches up rather than a jump.
        let step = abs(p - progress) > 0.08
            ? M.enter.animation(0.12) : .linear(duration: min(max(dt, 0), 0.034))
        withAnimation(step) { progress = p }
        if lit {
            handPeak = max(handPeak, p)
            if p < handPeak - 0.06 || p < rooms.clearAt { lit = false }
        } else if rising, p >= rooms.clearAt + 0.04 {
            handPeak = p
            lit = true
        }
    }

    /// The hand let go: on to the nearer end, quickly, from where it is.
    private func letGo() {
        guard !running, laptopChoice == nil, !coarseHand, !reduceMotion else { return }
        let p = progress
        let end: Double = p >= P.enterAt ? 1 : p <= P.leaveAt ? 0 : (laptop ? 1 : 0)
        finish(to: end)
    }

    /// From where the fold is to `end`, strong ease-out.
    private func finish(to end: Double) {
        let from = progress
        if abs(from - end) < 0.001 { rest(end); return }
        motion += 1
        let run = motion
        running = true
        let duration = M.finish(abs(end - from))
        if end == 1 {
            if from >= rooms.clearAt {
                lit = true
            } else {
                lightUp(after: M.enter.time(at: (rooms.clearAt - from) / (1 - from)) * duration, run: run)
            }
        } else {
            lit = false
            // Leaving the laptop it still lay in (the hand never drew it
            // out while it was laid out as one).
            withTransaction(Self.still) { shownLaptop = false }
        }
        withAnimation(M.enter.animation(duration)) { progress = end } completion: {
            guard run == motion else { return }
            running = false
            restLater(end)
        }
    }

    /// The fold on its own (the hinge says only where it ended up, or the
    /// layout was chosen by hand): the picture rises into the lid, the keys
    /// lighting as it clears them; or the keys go dark together and then
    /// the picture grows back. Strong ease-in-out.
    /// A motion's completion runs on the page as it was when the motion
    /// began: the posture may have moved since, so the rest goes through
    /// a state change and runs on the page as it is.
    private func restLater(_ end: Double) {
        restEnd = end
        restTick += 1
    }

    private func timed(_ on: Bool) {
        if reduceMotion { crossfade(on); return }
        motion += 1
        let run = motion
        running = true
        if on {
            withTransaction(Self.still) {
                if !deckShown {
                    origin = origin ?? rooms.full
                    deckShown = true
                }
            }
            let from = progress
            let duration = M.fold * max(1 - from, 0.4)
            lightUp(after: M.move.time(at: (rooms.clearAt - from) / max(1 - from, 0.001)) * duration, run: run)
            withAnimation(M.move.animation(duration)) { progress = 1 } completion: {
                guard run == motion else { return }
                running = false
                restLater(1)
            }
        } else {
            lit = false
            withTransaction(Self.still) { shownLaptop = false }
            withAnimation(M.move.animation(M.unfold * max(progress, 0.4), delay: M.unfoldDelay)) { progress = 0 } completion: {
                guard run == motion else { return }
                running = false
                restLater(0)
            }
        }
    }

    private func lightUp(after delay: Double, run: Int) {
        guard delay > 0.005 else { lit = true; return }
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(Int(delay * 1000)))
            guard run == motion else { return }
            lit = true
        }
    }

    /// Reduce Motion: nothing moves; the picture fades in at its new place.
    private func crossfade(_ on: Bool) {
        motion += 1
        running = false
        withTransaction(Self.still) {
            pictureOpacity = 0
            progress = on ? 1 : 0
            origin = nil
            if on {
                deckShown = true
            } else {
                shownLaptop = false
                deckShown = false
            }
        }
        lit = on
        if on { land() } else if openedByFold, !landedOnce { onDocked(); return }
        DispatchQueue.main.async {
            withAnimation(M.enter.animation(M.fade)) { pictureOpacity = 1 }
        }
    }

    /// The fold came to rest at an end. In the lid, once the posture agrees,
    /// the page lays out as the laptop; flat, the keys go, and the keyboard
    /// bar comes back under the picture, which stays where it is. Flat
    /// again before ever getting there, a page the fold opened goes.
    private func rest(_ end: Double) {
        if end == 1 {
            if laptop { land() }
            return
        }
        if openedByFold, !landedOnce { onDocked(); return }
        withTransaction(Self.still) {
            lit = false
            deckShown = false
            origin = nil
        }
    }

    /// The laptop is in place: laid out as one (drawn just where it was),
    /// with one soft tap, as a lid settling would.
    private func land() {
        guard !shownLaptop else { return }
        withTransaction(Self.still) {
            shownLaptop = true
            origin = nil
            reach = 0
            handBase = 0
        }
        if !lit { lit = true }
        landedOnce = true
        UIImpactFeedbackGenerator(style: .soft).impactOccurred(intensity: 0.7)
    }

    /// Hand the orientation back before the cover goes. Pinned sideways by
    /// the rotate button, the phone may well be upright under its rotation
    /// lock: the chat beneath turns upright during the dismissal rather than
    /// staying on its side. Otherwise it simply follows the phone.
    private func close() {
        Haptics.selection()
        let pinned = OrientationLock.mask == .landscape
        OrientationLock.allow(OrientationLock.base)
        if pinned { OrientationLock.request(.portrait) }
        if live.targetPickerOn == .fullScreen { live.closeTargetPicker() }
        live.localInputShown = false
        live.fullBarShown = false
        onClose()
    }

    // MARK: - Top bar

    /// Every button here wears still glass (`interactive: false`) and gives
    /// its own press. Interactive glass tracks the finger by itself, beside
    /// the button: on an iPhone a thumb's tap pressed the glass and never
    /// reached the button, so Control would not open full screen, upright or
    /// sideways, while the Screen tab's (no glass) always did (Discord: jym).
    private var topBar: some View {
        HStack(spacing: 8) {
            closeButton

            Spacer(minLength: 0)

            // Whole or not at all: upright, the bar's buttons leave it a few
            // letters, and a glass bead holding only the dot read as a
            // button squashed to a point (Discord: SayaGoodBye, on Android).
            // The session sheet keeps the link; zoomed in, the bead keeps
            // its 1×.
            ViewThatFits(in: .horizontal) {
                statusPill(words: true)
                if zoom.scale > 1 { statusPill(words: false) } else { Color.clear.frame(width: 0, height: 0) }
            }

            Spacer(minLength: 0)

            targetControl
            toggleButtons
        }
        // With nothing above it (sideways, the status bar hidden), the bar
        // met the screen's top edge 6 points down and the end buttons sat in
        // its rounded corners: inset them as the corner curves away.
        .padding(.horizontal, barTopInset == 0 ? 24 : Theme.Spacing.gutter)
        .padding(.top, flat && live.hasPicture ? 0 : barTopInset == 0 ? 12 : 6)
        .padding(.bottom, 6)
        .onGeometryChange(for: CGFloat.self) { $0.safeAreaInsets.top } action: { barTopInset = $0 }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("screen.topBar")
    }

    private func showChrome() {
        guard !chromeShown else { return }
        Haptics.selection()
        chromeShown = true
    }

    private func hideChrome() {
        guard chromeShown else { return }
        chromeShown = false
    }

    /// Where the bar waits, put away: a small grabber at the top's middle,
    /// over the picture. A tap, or a pull down, brings the bar down.
    private var handle: some View {
        Button { chromeShown ? hideChrome() : showChrome() } label: {
            Capsule()
                .fill(Color.white.opacity(0.55))
                .overlay(Capsule().strokeBorder(Color.black.opacity(0.18), lineWidth: 0.5))
                .frame(width: 38, height: 5)
                .shadow(color: .black.opacity(0.25), radius: 2, y: 0.5)
                .frame(width: 120, height: 26)
                .contentShape(Rectangle())
        }
        .buttonStyle(.pressable)
        .simultaneousGesture(DragGesture(minimumDistance: 6).onEnded { v in
            if v.translation.height > 6 { showChrome() } else if v.translation.height < -6 { hideChrome() }
        })
        .padding(.top, housing.top > 0 ? 0 : 2)
        .accessibilityLabel(chromeShown ? "Hide Controls" : "Show Controls")
        .accessibilityIdentifier("screen.controlsHandle")
    }

    /// The keyboard button in the bottom-left corner, flat with the keys
    /// put away: the keys and the phone's keyboard come up together.
    private var keyboardButtonShown: Bool {
        flat && live.bound && live.hasPicture && !showsKeys && !chromeShown && !railed
            && live.dictation.state == .idle && !live.locked && !live.unlockAtComputer && !live.mouseHintShown
            && game != .keys // the D-pad has the corner; the bar keeps the keys
    }

    private var floatingKeyboardButton: some View {
        Button {
            Haptics.selection()
            withAnimation(Motion.snappy) { keysShown = true }
            live.keyboardShown = true
        } label: {
            Image(systemName: "keyboard")
                .font(.footnote.weight(.semibold))
                .frame(width: 36, height: 36)
                .contentShape(Circle())
        }
        .buttonStyle(.pressable)
        .foregroundStyle(Theme.Text.primary)
        .floatingChrome(Circle(), interactive: false)
        .accessibilityLabel("Keyboard")
        .accessibilityIdentifier("screen.keyboardButton")
    }

    /// A way out that is always in sight, flat with the bar put away: the
    /// bar's Close waits behind the handle, and an open Duo (no rail, so no
    /// close at a rail's head) showed the picture with no exit to be seen
    /// (photo, 2026-12-10 19:59). Folded, the rail has its own.
    private var floatingCloseShown: Bool {
        flat && live.hasPicture && !showsKeys && !chromeShown && !railed && !live.anyKeyboardShown
            && game != .keys
    }

    private var floatingCloseButton: some View {
        Button(action: close) {
            Image(systemName: "xmark")
                .font(.footnote.weight(.semibold))
                .frame(width: 36, height: 36)
                .contentShape(Circle())
        }
        .buttonStyle(.pressable)
        .foregroundStyle(Theme.Text.primary)
        .floatingChrome(Circle(), interactive: false)
        .accessibilityLabel("Close")
        .accessibilityIdentifier("screen.floatingClose")
    }

    /// The bar in the lid's top band, folded: close and the status at the
    /// left, Control and the toggles at the right, one row, vertically
    /// centred in the band (ScreenLaptopLayout sizes and places it).
    private var lidBar: some View {
        HStack(spacing: 8) {
            HStack(spacing: 8) {
                closeButton
                // The size and rate whole before the gap takes its share.
                deckStatus.layoutPriority(1)
            }
            Spacer(minLength: 8)
            // The deck has the rest: the trackpad, the mic, settings.
            HStack(spacing: 6) {
                targetControlCompact
                keysButton
            }
        }
    }

    /// The bar is in the lid's top band: folded, the keys lit (or lighting
    /// as the fold that opened the page lands).
    private var barOnLid: Bool {
        shownLaptop && deckShown && (lit || (openedByFold && !landedOnce))
    }

    private var closeButton: some View {
        Button(action: close) {
            Image(systemName: "xmark")
                .font(.footnote.weight(.semibold))
                .frame(width: 30, height: 30)
                .contentShape(Circle())
        }
        .buttonStyle(.pressable)
        .foregroundStyle(Theme.Text.primary)
        .floatingChrome(Circle(), interactive: false)
        .accessibilityLabel("Close")
    }

    private func statusPill(words: Bool) -> some View {
        HStack(spacing: 6) {
            Circle()
                .fill(live.bound ? Theme.accent : Theme.Text.tertiary)
                .frame(width: 6, height: 6)
            if words {
                Text(statusText)
                    .font(.footnote)
                    .foregroundStyle(Theme.Text.secondary)
                    .lineLimit(1)
                    .contentTransition(.opacity)
                    .animation(Motion.snappy, value: live.clipboardNotice)
                    .animation(Motion.snappy, value: live.windowClosedNotice)
                    .contentShape(Rectangle())
                    .onTapGesture {
                        guard live.link != nil else { return }
                        Haptics.selection()
                        withAnimation(Motion.snappy) { linkDetail.toggle() }
                    }
                    .accessibilityAddTraits(live.link != nil ? .isButton : [])
                    .fixedSize()
            }
            if zoom.scale > 1 {
                Button {
                    Haptics.selection()
                    withAnimation(Motion.snappy) {
                        if live.scaleMode == .fit { zoom = PageZoom() } else { live.resetZoom() }
                    }
                } label: { Text("1×").font(.footnote.weight(.medium)) }
                    .buttonStyle(.plain)
                    .foregroundStyle(Theme.Text.primary)
                    .fixedSize()
                    .accessibilityIdentifier("screen.zoomReset")
            }
        }
        .padding(.horizontal, 12)
        .frame(height: 30)
        .floatingChrome(Capsule(), interactive: false)
    }

    /// The status under the close button: its parts a line each, to fit
    /// the narrow room ("1920 × 1080", "417 kbit/s"); the detail, longer,
    /// is the bar's.
    private var deckStatus: some View {
        HStack(alignment: .firstTextBaseline, spacing: 5) {
            Circle()
                .fill(live.bound ? Theme.accent : Theme.Text.tertiary)
                .frame(width: 6, height: 6)
            // One line per part: a size shrinks to fit, it never wraps.
            VStack(alignment: .leading, spacing: 1) {
                ForEach(Array(statusText.components(separatedBy: " · ").enumerated()), id: \.offset) { _, part in
                    Text(part)
                        .lineLimit(1)
                        .minimumScaleFactor(0.7)
                }
            }
            .font(.caption2.monospacedDigit())
            .foregroundStyle(Theme.Text.secondary)
            .contentTransition(.opacity)
        }
        .padding(.leading, 4)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(statusText)
    }

    @ViewBuilder private var targetControl: some View {
        if live.windowsSupported {
            ScreenTargetButton(live: live, floating: true) { live.openTargetPicker(on: .fullScreen) }
                .layoutPriority(1)
        } else if live.displays.count > 1 {
            ScreenDisplayMenu(live: live, side: 30)
                .floatingChrome(Circle(), interactive: false)
        }
        workspaceControl
    }

    @ViewBuilder private var workspaceControl: some View {
        if live.bound, live.workspaces.count > 1 {
            ScreenWorkspaceMenu(live: live, side: 30, floating: true)
                .floatingChrome(Capsule(), interactive: false)
        }
    }

    @ViewBuilder private var targetControlCompact: some View {
        if live.windowsSupported {
            ScreenTargetButton(live: live, floating: true, compact: true) { live.openTargetPicker(on: .fullScreen) }
        } else if live.displays.count > 1 {
            ScreenDisplayMenu(live: live, side: 30)
                .floatingChrome(Circle(), interactive: false)
        }
        workspaceControl
    }

    @ViewBuilder private var toggleButtons: some View {
        if horizontal != .regular, !laptop {
            Button(action: turn) {
                Image(systemName: landscape ? "rectangle.portrait.rotate" : "rectangle.landscape.rotate")
                    .font(.footnote.weight(.semibold))
                    .frame(width: 30, height: 30)
                    .contentShape(Circle())
            }
            .buttonStyle(.pressable)
            .foregroundStyle(Theme.Text.primary)
            .floatingChrome(Circle(), interactive: false)
            .accessibilityLabel(landscape ? "Turn upright" : "Turn sideways")
        }

        if !railed {
            if live.bound {
                ScreenMouseModeButton(live: live, floating: true)
            }
            if live.hasPicture {
                ScreenScaleModeButton(live: live, floating: true)
            }

            micButton
            keysButton
            if moreShown { moreMenu(rail: false) }
        }
    }

    /// The rail's keyboard button: keys and keyboard come up together, and
    /// go down together.
    private func railKeyboard() {
        if showsKeys {
            live.keyboardShown = false
            live.localInputShown = false
            withAnimation(Motion.snappy) { keysShown = false }
        } else {
            withAnimation(Motion.snappy) { keysShown = true }
            live.keyboardShown = true
        }
    }

    /// What the Computer page's status line had besides (it is gone: the
    /// full page is the only one): the quality, the sound, the lock.
    private var game: ScreenGameMode { ScreenGameMode(rawValue: gameRaw) ?? .off }

    private var moreShown: Bool {
        live.connected || live.bound || live.rtcActive
    }

    /// The session's sheet (Yosei's): the computer and its road, the
    /// microphone, settings and disconnect, then display size, the Mac's
    /// menu bar and Dock, touch, picture, audio and games. A popover from
    /// the button on an iPad, a sheet on a phone. On the rail it is also
    /// where leaving is: Disconnect at the top.
    private func moreMenu(rail: Bool) -> some View {
        Button {
            Haptics.selection()
            sessionShown = true
        } label: {
            Image(systemName: "ellipsis")
                .font(rail ? .body.weight(.semibold) : .footnote.weight(.semibold))
                .frame(width: rail ? ScreenRailMetrics.width : 30, height: rail ? ScreenRailMetrics.button : 30)
                .contentShape(Rectangle())
        }
        .buttonStyle(.pressable)
        .foregroundStyle(Theme.Text.primary)
        .floatingChrome(Circle(), interactive: false, when: !rail)
        .popover(isPresented: $sessionShown, arrowEdge: rail ? .trailing : .top) {
            ScreenSessionSheet(live: live, onDisconnect: close)
        }
        .accessibilityLabel("Session")
        .accessibilityIdentifier("screen.more")
    }

    /// Shuts the pad under the picture; the mode button's long press has it back.
    private var padClose: some View {
        Button {
            Haptics.selection()
            withAnimation(Motion.snappy) { padOn = false }
        } label: {
            Image(systemName: "xmark")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(Theme.Deck.hint)
                .frame(width: 36, height: 36)
                .contentShape(Rectangle())
        }
        .buttonStyle(.pressable)
        .accessibilityLabel("Hide trackpad")
        .accessibilityIdentifier("screen.trackpadClose")
    }

    private var micButton: some View {
        ScreenMicButton(live: live, prominent: true)
            .floatingChrome(Circle(), interactive: false)
    }

    private var keysButton: some View {
        Button {
            Haptics.selection()
            if laptop {
                laptopChoice = false
            } else {
                let shown = !showsKeys
                if !shown {
                    live.keyboardShown = false
                    live.localInputShown = false
                }
                withAnimation(Motion.snappy) { keysShown = shown }
            }
        } label: {
            Image(systemName: showsKeys || laptop ? "keyboard.chevron.compact.down" : "keyboard")
                .font(.footnote.weight(.semibold))
                .frame(width: 30, height: 30)
                .contentShape(Circle())
        }
        .buttonStyle(.pressable)
        .foregroundStyle(Theme.Text.primary)
        .floatingChrome(Circle(), interactive: false)
        .disabled(!live.bound && !laptop)
        .accessibilityLabel(showsKeys || laptop ? "Hide keys" : "Show keys")
        // Long press: local text input bar or laptop layout.
        .contextMenu {
            if live.bound, !laptop {
                Button {
                    withAnimation(Motion.snappy) {
                        keysShown = true
                        live.toggleLocalInput()
                    }
                } label: {
                    Label(live.localInputShown ? "Hide Local Input" : "Local Input", systemImage: "text.cursor")
                }
            }
            Toggle(isOn: Binding(get: { laptop }, set: { laptopChoice = $0 })) {
                Label("Laptop layout", systemImage: "laptopcomputer")
            }
        }
    }

    @ViewBuilder private var bottomBar: some View {
        // The keys below take over from the bar as the fold begins.
        if shownLaptop || deckShown {
            EmptyView()
        } else if live.bound, showsKeys {
            ScreenKeyboardBar(live: live, floating: true) {
                // Keys and keyboard go together, back to the corner button.
                live.keyboardShown = false
                live.localInputShown = false
                withAnimation(Motion.snappy) { keysShown = false }
            }
                .padding(.leading, 8)
                .padding(.trailing, keysBarTrailing)
                .padding(.bottom, 4)
                .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { barTop = $0.minY; barHeight = $0.height }
                .onDisappear { barTop = nil }
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("screen.keysBar")
                .transition(.opacity.animation(M.enter.animation(M.darkOut)))
        } else if live.bound, live.dictation.state != .idle {
            // Keys hidden (landscape): the words float over the picture.
            DictationPill(dictation: live.dictation, onSend: { live.type($0) }, prominent: true)
                .floatingChrome(Capsule(), interactive: false)
                .padding(.horizontal, Theme.Spacing.gutter)
                .padding(.bottom, 8)
                .transition(.opacity.combined(with: .move(edge: .bottom)))
        }
    }

    private var statusText: String {
        if !live.connected { return live.lastError ?? String(localized: "Connecting…") }
        guard live.bound else { return live.lastError ?? String(localized: "No display") }
        if live.unlockAtComputer { return live.unlockStatus }
        if live.windowClosedNotice { return String(localized: "The window was closed") }
        if live.clipboardNotice { return String(localized: "Copied from the computer") }
        return live.pictureStatus(detail: linkDetail)
    }

    /// Where the keys bar's bottom rests with the software keyboard down
    /// (global): the window's bottom less the window's own inset, which
    /// never counts the keyboard. Worked out afresh each layout: the page
    /// shrinks before the keyboard's notification comes (a floor kept while
    /// it was "down" was already the lifted one), and the proxy's bottom
    /// inset counts the keyboard even once the page has shrunk above it.
    private static var restFloor: CGFloat? {
        keyWindow.map { $0.bounds.height - $0.safeAreaInsets.bottom }
    }

    static var keyWindow: UIWindow? {
        UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            .flatMap(\.windows).first { $0.isKeyWindow }
    }

    nonisolated static func probe(told: CGSize?, display: CGSize, container: CGRect) -> String {
        "told \(told.map { "\(Int($0.width))x\(Int($0.height))" } ?? "-") mac \(Int(display.width))x\(Int(display.height)) container "
            + String(format: "%.1f,%.1f,%.1f,%.1f", container.minX, container.minY, container.width, container.height)
    }

    /// Where the picture's room ends with the software keyboard down
    /// (global): the keys bar's top where it rests, or, with the bar
    /// hidden, the home indicator's. The page fills to the window's bottom
    /// edge; the picture keeps to what the bars leave.
    private var restBottom: CGFloat? {
        Self.restFloor.map { $0 - (barTop == nil ? 0 : barHeight) }
    }

    nonisolated static func text(_ r: CGRect) -> String {
        String(format: "%.0f,%.0f %.0f×%.0f", r.minX, r.minY, r.width, r.height)
    }

    // MARK: - Picture

    @ViewBuilder private var content: some View {
        if !live.connected, let err = live.lastError, live.frame == nil {
            ContentUnavailableView {
                Label("Couldn't reach the computer", systemImage: "wifi.exclamationmark")
            } description: { Text(err) } actions: {
                Button("Try Again") { live.reconnect() }
            }
        } else if live.connected, live.unlockAtComputer, !live.hasPicture {
            // Windows' lock screen: say so and wait, no Try Again to spin on.
            ContentUnavailableView {
                Label("The computer is locked", systemImage: "lock.fill")
            } description: { Text(live.unlockHint) }
        } else if live.connected, !live.bound, let err = live.lastError {
            ContentUnavailableView {
                Label("Screen unavailable", systemImage: "display.trianglebadge.exclamationmark")
            } description: { Text(err) }
        } else if live.connected, !live.hasPicture, let err = live.lastError {
            // Streaming began but no picture came: say why, not spin.
            ContentUnavailableView {
                Label("No picture yet", systemImage: "display.trianglebadge.exclamationmark")
            } description: { Text(err) } actions: {
                Button("Try Again") { live.reconnect() }
            }
        } else if live.hasPicture {
            GeometryReader { g in
                let frame = g.frame(in: .global)
                let barRoom = barTop == nil ? 0 : barHeight
                // The bar's top comes a pass late: as the keyboard rises it
                // still says where the bar was, below the page's new end.
                let bottom = min(barTop ?? frame.maxY - g.safeAreaInsets.bottom, frame.maxY - barRoom) - frame.minY
                // Where the keys bar sits with the keyboard down: showing or
                // hiding the bar moves it (and the picture), the keyboard
                // doesn't. (The bottom's tallest yet kept the bar-less
                // bottom once the bar was hidden or not yet measured, and
                // left the pad 140 less the bar: a 6-point sliver.)
                let rest = Self.restFloor
                let lifted = rest.map { frame.maxY < $0 - 1 } ?? false
                let steadyBottom = lifted ? max(bottom, rest! - barRoom - frame.minY) : bottom
                // Flat, the picture starts under the camera's housing: over
                // the Mac's menu bar the Dynamic Island hid a menu opened
                // there and its buttons (Magpie's Update; Discord: Been,
                // photo 2026-12-08 13:57). An iPhone Duo starts at the top
                // edge: its inset stays tall with the status bar gone and
                // no camera there, a black band across its top (photo,
                // 2026-12-07 04:55). Sideways the housing has no top.
                let top: CGFloat = OrientationLock.isDuo ? 0 : max(0, housing.top - frame.minY)
                let window = Self.keyWindow
                let right = railed ? railColumn : housing.right
                let sides = (max(0, housing.left - frame.minX),
                             max(0, frame.maxX - ((window?.bounds.width ?? frame.maxX) - right)))
                // On the rail's screen the picture (and the pad under it)
                // keeps clear of the rail's column.
                let page = railed ? CGSize(width: max(1, g.size.width - sides.1), height: g.size.height) : g.size
                let split = !padWanted ? nil : fitsPhone
                    ? ScreenPictureArea.fitted(page: page, top: top, floor: bottom, steadyFloor: steadyBottom)
                    : ScreenPictureArea.shaped(page: page, aspect: aspect, floor: bottom)
                // Fitting the phone, the room the Mac's display is made at
                // is what shows of the picture: below the top bar, above the
                // keys bar (where it rests), clear of the screen's sides.
                // The bars floated over a picture at the page's shape and
                // covered the Mac's menu bar (a Duo half folded, 2026-11-30).
                // Flat, that is the whole screen, top edge to bottom: the
                // keys row and the keyboard float over its bottom and the
                // Mac's display keeps its shape under them (the row's small
                // screen shows the other end).
                let floor = window.map { $0.bounds.height - frame.minY } ?? steadyBottom
                let fitted: ScreenPictureArea? = !fitsPhone || split != nil ? nil
                    : shownLaptop || deckShown ? .underBar(page: g.size, top: top)
                    : .clear(page: g.size, top: top, floor: floor, left: sides.0, right: sides.1)
                // Every way the page is laid out, the picture's room is the
                // area's: the page itself when nothing is under it.
                let area = split ?? fitted ?? .page(page)
                let follows = shownLaptop || deckShown || split != nil || fitted != nil
                // Fitted flat, the keys bar rests on the room's bottom and
                // rises with the keyboard: the picture rises above it.
                let lifts = fitted != nil && !shownLaptop && !deckShown
                ZStack(alignment: .topLeading) {
                    // The same stage either way, only moved: a rebuilt live
                    // picture shows black.
                    // Folding or unfolding, the room is neither the
                    // page's nor the lid's: the Mac's display waits for
                    // where it ends rather than being made at both.
                    ScreenStage(live: live, zoom: $zoom, followsRoom: follows,
                                underTop: follows && !lifts ? nil : barTop, restBottom: follows ? nil : restBottom,
                                tellsCanvas: shownLaptop || !deckShown)
                        .frame(width: area.picture.width, height: area.picture.height)
                        .offset(x: area.picture.minX, y: area.picture.minY)
                        .background { HardwareKeyCatcher(live: live).frame(width: 1, height: 1) }
                        .onAppear {
                            guard DevFlags.browserZoom > 1, zoom.scale == 1 else { return }
                            zoom = PageZoom(scale: CGFloat(DevFlags.browserZoom), offset: .zero)
                        }
                    #if DEBUG
                    // The four sizes a UI test compares: the room told the
                    // Mac, the display it made, and the container (global);
                    // the picture drawn is the "screen.stage" element.
                    Color.clear.frame(width: 1, height: 1)
                        .accessibilityElement()
                        .accessibilityIdentifier("screen.fitProbe")
                        .accessibilityLabel(Text(verbatim: Self.probe(told: live.phoneCanvasTold, display: live.displaySize,
                                                                       container: area.picture.offsetBy(dx: frame.minX, dy: frame.minY))))
                        .allowsHitTesting(false)
                    Color.clear.frame(width: 1, height: 1)
                        .accessibilityElement()
                        .accessibilityIdentifier("screen.padProbe")
                        .accessibilityLabel(Text(verbatim: "on=\(padOn) mouse=\(live.mouseMode) land=\(landscape) wide=\(wide) laptop=\(shownLaptop) deck=\(deckShown) fits=\(fitsPhone) zoom=\(zoom.scale)"))
                        .allowsHitTesting(false)
                    #endif
                    if let split, let pad = split.below {
                        ScreenLaptopTrackpad(live: live, picture: split.picture.size)
                            .overlay(alignment: .topLeading) { padClose }
                            .frame(width: pad.width, height: pad.height)
                            .offset(x: pad.minX, y: pad.minY)
                            .transition(.opacity)
                    }
                    if orbShown {
                        ScreenWindowOrb(live: live, room: area.picture)
                            .transition(.opacity)
                    }
                }
                .animation(.timingCurve(0.23, 1, 0.32, 1, duration: 0.25), value: orbShown)
                .animation(Motion.snappy, value: split)
                // The proxy read in the body: in an action it can be gone.
                .onChange(of: split ?? fitted, initial: true) { [size = g.size] _, now in
                    Log.view.info("screen picture area: \(now.map { "picture \(Self.text($0.picture)) pad \($0.below.map(Self.text) ?? "none")" } ?? "page") in \(VideoLog.text(size)) top \(String(format: "%.1f", top)) bottom \(String(format: "%.1f", bottom)) lift \(String(format: "%.1f", steadyBottom - bottom))\(fitsPhone ? " fitted" : "")")
                }
                // All four in one line, each time one changes: the room told
                // the Mac, the display it made, the picture drawn in the
                // container, the container.
                .onChange(of: Self.probe(told: live.phoneCanvasTold, display: live.displaySize, container: area.picture), initial: true) { [picture = area.picture] _, _ in
                    guard fitsPhone else { return }
                    let drawn = ScreenStage.pictureRect(aspect, in: picture, scale: 1)
                    // The five in the order they follow from each other:
                    // the container, the room told, the display the Mac
                    // made (and the frames it sends), the picture drawn,
                    // and the box touches are taken as fractions of (the
                    // picture: one rect, ScreenStage's).
                    Log.view.info("screen fit: container \(Self.text(picture)) told \(live.phoneCanvasTold.map(VideoLog.text) ?? "-") mac \(VideoLog.text(live.displaySize)) frames \(live.drawnPictureSize.map(VideoLog.text) ?? "-") picture \(Self.text(drawn)) touch \(Self.text(drawn))")
                }
            }
        } else {
            ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }
}

/// The room the picture has on the full page, worked out in this one place
/// for every way the page is laid out: whatever black is left above the
/// picture or at its sides, and the keys and trackpad under it, follow from
/// it, and with "Fit to phone screen" on the Mac's display is made at the
/// shape of `picture`. The page is what the top bar leaves: it starts at the
/// bar's bottom edge and runs edge to edge, so nothing of the picture is
/// ever under the bar (photo, 2026-11-29 21:45). Fitting the phone it is
/// also clear of the keys bar (where it rests) and the sides' safe area, so
/// the Mac's display, made at that shape, fills it and no bar covers the
/// Mac's menu bar or Dock (a Duo half folded, 2026-11-30).
struct ScreenPictureArea: Equatable {
    /// Where the picture is, in the page's space (under the top bar, edge to edge).
    let picture: CGRect
    /// What is under it: the keys and trackpad below the hinge, or the
    /// trackpad above the keys bar. Nil when the picture has the page, or
    /// while the keyboard covers the pad's room: no pad rather than a
    /// sliver of one; the picture is a trackpad as it is unsplit.
    let below: CGRect?

    static let minPad: CGFloat = 140
    static let gap: CGFloat = 12

    /// The page, nothing under the picture.
    static func page(_ size: CGSize) -> ScreenPictureArea {
        ScreenPictureArea(picture: CGRect(origin: .zero, size: size), below: nil)
    }

    /// Fitting the phone, laid out as a laptop: the lid below the top bar.
    static func underBar(page: CGSize, top: CGFloat) -> ScreenPictureArea {
        let y = min(max(0, top), page.height)
        return ScreenPictureArea(picture: CGRect(x: 0, y: y, width: page.width, height: page.height - y), below: nil)
    }

    /// Fitting the phone, the page flat (touch mode, sideways, an iPad):
    /// between the bars, clear of the sides.
    static func clear(page: CGSize, top: CGFloat, floor: CGFloat, left: CGFloat, right: CGFloat) -> ScreenPictureArea {
        let y = min(max(0, top), page.height)
        let x = min(max(0, left), page.width)
        return ScreenPictureArea(picture: CGRect(x: x, y: y, width: max(0, page.width - x - max(0, right)),
                                                 height: max(0, floor - y)), below: nil)
    }

    /// Half folded: the lid above the hinge, from `top` (the bar's band
    /// across the lid's top edge), the keys below it.
    static func lid(page: CGSize, split: ScreenLaptopSplit, top: CGFloat = 0) -> ScreenPictureArea {
        let y = min(max(0, top), split.top)
        return ScreenPictureArea(picture: CGRect(x: 0, y: y, width: page.width, height: split.top - y),
                          below: CGRect(x: 0, y: split.top + split.gap, width: page.width, height: split.bottom))
    }

    /// Flat in mouse mode, the phone upright, fitting the phone: the picture
    /// takes the page down to the least pad, and the Mac's display is made
    /// at that shape. (A split at the Mac's shape asked the Mac for the
    /// shape it already had: the display never left 16:10, black bars and
    /// all.) It is laid out to `steadyFloor`, where the keys began before
    /// the keyboard came up: the keyboard covers the pad, it doesn't reshape
    /// the Mac's display. `floor` is where the keys begin now; `top` the
    /// top bar's bottom, where the picture begins.
    static func fitted(page: CGSize, top: CGFloat, floor: CGFloat, steadyFloor: CGFloat) -> ScreenPictureArea? {
        guard page.width > 2 * gap else { return nil }
        let y = max(0, top)
        // Not clamped to the page: the page ends at the keyboard while it
        // is up, and a picture cut to it remade the Mac's display 336 → 201
        // points tall (ScreenPadSliverUITests, 2026-11-30).
        let height = (steadyFloor - gap - minPad - gap - y).rounded(.down)
        guard height >= 100 else { return nil }
        return split(CGRect(x: 0, y: y, width: page.width, height: height), page: page, floor: floor)
    }

    /// Flat in mouse mode, the phone upright, the Mac's own shape: the
    /// picture across the top and a trackpad in the room left between it
    /// and the keys, so the thumb drives the pointer without covering the
    /// picture (Discord: 羡鱼). The shape is the Mac's: the picture right
    /// under the top bar, the Mac's menu bar in sight. Nil when the room
    /// left is too short for a pad.
    static func shaped(page: CGSize, aspect: CGFloat, floor: CGFloat) -> ScreenPictureArea? {
        guard page.width > 2 * gap, aspect > 0, aspect.isFinite else { return nil }
        let picture = CGRect(x: 0, y: 0, width: page.width, height: (page.width / aspect).rounded(.down))
        // Checked before the rect: CGRect's height drops a negative's sign.
        guard floor - gap - (picture.maxY + gap) >= minPad else { return nil }
        return split(picture, page: page, floor: floor)
    }

    /// `picture`, and the pad in what is left above `floor`, if it is a pad's height.
    private static func split(_ picture: CGRect, page: CGSize, floor: CGFloat) -> ScreenPictureArea {
        let top = picture.maxY + gap
        let height = floor - gap - top
        return ScreenPictureArea(picture: picture, below: height < minPad ? nil
            : CGRect(x: gap, y: top, width: page.width - 2 * gap, height: height))
    }
}

/// The camera's housing on the window's edges (points): the part of the
/// screen a full-screen picture keeps clear of. The home indicator's band
/// is not one of them: the picture runs under it, to the bottom edge.
struct ScreenHousing: Equatable {
    var top: CGFloat = 0
    var left: CGFloat = 0
    var right: CGFloat = 0

    @MainActor static func read(_ window: UIWindow?) -> ScreenHousing {
        guard let window else { return ScreenHousing() }
        // The root view's: the window's, and what the app adds to them
        // (BINY_DEV_SCREEN_SIDE_BAR stands a folded Duo's status column in).
        let i = window.rootViewController?.view.safeAreaInsets ?? window.safeAreaInsets
        // Sideways, an iPhone says both sides are unsafe while its camera
        // is on one only: the other side's band would go to waste.
        switch window.windowScene?.effectiveGeometry.interfaceOrientation ?? .portrait {
        case .landscapeRight: return ScreenHousing(top: i.top, left: i.left, right: 0)
        case .landscapeLeft: return ScreenHousing(top: i.top, left: 0, right: i.right)
        default: return ScreenHousing(top: i.top, left: i.left, right: i.right)
        }
    }
}
