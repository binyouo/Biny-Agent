// The pieces a live Mac picture on the phone is made of, shared by the
// Browser tab (one page) and the Screen tab (the whole desktop): a Metal
// surface for the WebRTC track, and a touch surface that turns fingers
// into taps, scrolls and a local pinch zoom.

import SwiftUI
import UIKit

import AVFoundation
import WebRTC

// MARK: - Video surface

/// The renderer for the Mac's video track. Reports the first frame so the
/// JPEG underneath can be dropped without a black flash.
struct RTCVideoSurface: UIViewRepresentable {
    let track: RTCVideoTrack
    /// Each new frame size (the first, and every change).
    var onSize: ((CGSize) -> Void)? = nil
    /// Counts the frames this surface puts on screen (the Screen tab's
    /// freeze watch), while it is in a window and `shown`.
    var counter: ScreenVideoCounter? = nil
    /// False while the surface sits hidden under a still: its frames are
    /// not on screen.
    var shown = true
    let onFirstFrame: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(onFirstFrame: onFirstFrame) }

    func makeUIView(context: Context) -> VideoHost {
        let host = VideoHost()
        context.coordinator.onSize = onSize
        host.count(into: counter, shown: shown)
        host.onSize = { [weak coordinator = context.coordinator] size in
            coordinator?.onSize?(size)
            coordinator?.drew(size)
        }
        host.attach(track)
        context.coordinator.track = track
        return host
    }

    func updateUIView(_ host: VideoHost, context: Context) {
        context.coordinator.onSize = onSize
        // The closure names the track it was made for: one kept from the
        // first track said the next track's first frame was the old one's,
        // and the stage kept that track's picture hidden under a still.
        context.coordinator.onFirstFrame = onFirstFrame
        host.count(into: counter, shown: shown)
        guard context.coordinator.track !== track else { return }
        host.attach(track)
        context.coordinator.track = track
        context.coordinator.reported = false
    }

    static func dismantleUIView(_ host: VideoHost, coordinator: Coordinator) {
        host.detach()
        host.count(into: nil, shown: false)
        coordinator.track = nil
    }

    @MainActor final class Coordinator: NSObject {
        var track: RTCVideoTrack?
        var reported = false
        var onSize: ((CGSize) -> Void)?
        var onFirstFrame: () -> Void

        init(onFirstFrame: @escaping () -> Void) { self.onFirstFrame = onFirstFrame }

        func drew(_ size: CGSize) {
            guard size.width > 0, size.height > 0, !reported else { return }
            reported = true
            NSLog("[BrowserLive] video first frame %.0fx%.0f", size.width, size.height)
            Log.view.info("screen video: first frame \(Int(size.width))×\(Int(size.height))")
            onFirstFrame()
        }
    }
}

/// Shows the track's frames on an AVSampleBufferDisplayLayer. The Metal
/// view WebRTC ships (RTCMTLVideoView) lost its picture on phones again and
/// again: its drawable went black once the computer's screen held still, on
/// a resize, and in a view that came up on a link already playing (the full
/// screen), and once blank it could stay blank, or stale, while frames kept
/// coming (Discord: Been, Crispin, jym — the Mac answering every swipe, the
/// phone frozen or black). The display layer keeps the last frame it was
/// given for as long as nothing replaces it, at any size, in any window.
final class VideoHost: UIView {
    override class var layerClass: AnyClass { AVSampleBufferDisplayLayer.self }

    private let renderer: FrameLayerRenderer
    private var track: RTCVideoTrack?
    private var counter: ScreenVideoCounter?
    private var shown = true
    private nonisolated(unsafe) var foregroundObserver: NSObjectProtocol?
    /// The size of the first frame (and of each change), on the main thread.
    var onSize: ((CGSize) -> Void)?

    init() {
        let display = AVSampleBufferDisplayLayer()
        renderer = FrameLayerRenderer(display: display)
        super.init(frame: .zero)
        // layerClass made one already; draw into that one.
        renderer.display = layer as! AVSampleBufferDisplayLayer
        renderer.display.videoGravity = .resizeAspect
        renderer.display.backgroundColor = UIColor.clear.cgColor
        backgroundColor = .clear
        isUserInteractionEnabled = false
        renderer.onSize = { [weak self] size in
            DispatchQueue.main.async { MainActor.assumeIsolated { self?.onSize?(size) } }
        }
        foregroundObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated { self?.renderer.revive(force: true) }
        }
    }

    deinit {
        if let foregroundObserver { NotificationCenter.default.removeObserver(foregroundObserver) }
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    func attach(_ track: RTCVideoTrack) {
        self.track?.remove(renderer)
        renderer.reset()
        self.track = track
        track.add(renderer)
    }

    func detach() {
        track?.remove(renderer)
        track = nil
    }

    /// Counts the frames shown into `counter` from now on (nil: none).
    func count(into counter: ScreenVideoCounter?, shown: Bool) {
        if let old = self.counter, old !== counter { old.surface(ObjectIdentifier(self), up: false) }
        self.counter = counter
        self.shown = shown
        countNow()
    }

    private func countNow() {
        let inWindow = window != nil
        counter?.surface(ObjectIdentifier(self), up: inWindow)
        renderer.counter = inWindow && shown ? counter : nil
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        countNow()
        Log.view.info("screen video view: \(window == nil ? "left the window" : "in a window") \(VideoLog.text(bounds.size)) status=\(renderer.statusText)")
        // A layer the system stopped (the app in the background) shows
        // nothing until it is flushed: give it the last frame again.
        if window != nil { renderer.revive() }
    }
}

/// Hands each frame of the track to a display layer as a sample buffer to
/// show at once. Called on WebRTC's thread.
nonisolated final class FrameLayerRenderer: NSObject, RTCVideoRenderer, @unchecked Sendable {
    private let lock = NSLock()
    private var _display: AVSampleBufferDisplayLayer
    private var last: CMSampleBuffer?
    private var lastSize: CGSize = .zero
    private var failures = 0
    private var _counter: ScreenVideoCounter?
    var onSize: (@Sendable (CGSize) -> Void)?

    /// Where each frame put on screen is counted (nil: not counted).
    var counter: ScreenVideoCounter? {
        get { lock.lock(); defer { lock.unlock() }; return _counter }
        set { lock.lock(); _counter = newValue; lock.unlock() }
    }

    init(display: AVSampleBufferDisplayLayer) { _display = display }

    var display: AVSampleBufferDisplayLayer {
        get { lock.lock(); defer { lock.unlock() }; return _display }
        set { lock.lock(); _display = newValue; lock.unlock() }
    }

    var statusText: String {
        switch display.sampleBufferRenderer.status {
        case .rendering: "rendering"
        case .failed: "failed"
        default: "idle"
        }
    }

    func reset() {
        lock.lock()
        last = nil
        lastSize = .zero
        lock.unlock()
    }

    func setSize(_ size: CGSize) {}

    func renderFrame(_ frame: RTCVideoFrame?) {
        guard let frame, let pixels = Self.pixelBuffer(frame), let sample = Self.sample(pixels) else { return }
        let size = CGSize(width: CVPixelBufferGetWidth(pixels), height: CVPixelBufferGetHeight(pixels))
        lock.lock()
        let changed = size != lastSize
        lastSize = size
        last = sample
        let display = _display
        let counter = _counter
        lock.unlock()
        enqueue(sample, on: display)
        if display.sampleBufferRenderer.status != .failed { counter?.shown() }
        if changed { onSize?(size) }
    }

    /// Shows the last frame again on a layer that has to start over (or
    /// unconditionally when returning from background, where iOS may discard
    /// the layer's backing store even before status flips).
    func revive(force: Bool = false) {
        lock.lock()
        let sample = last
        let display = _display
        lock.unlock()
        let renderer = display.sampleBufferRenderer
        let needsFlush = renderer.status == .failed || renderer.requiresFlushToResumeDecoding
        guard force || needsFlush else { return }
        if needsFlush {
            Log.view.info("screen video: display layer \(renderer.status == .failed ? "failed" : "stopped"), flushed")
            renderer.flush()
        }
        if let sample { renderer.enqueue(sample) }
    }

    private func enqueue(_ sample: CMSampleBuffer, on display: AVSampleBufferDisplayLayer) {
        let renderer = display.sampleBufferRenderer
        if renderer.status == .failed || renderer.requiresFlushToResumeDecoding {
            lock.lock()
            failures += 1
            let n = failures
            lock.unlock()
            if n <= 3 || n % 100 == 0 {
                Log.view.info("screen video: display layer failed (\(renderer.error?.localizedDescription ?? "no error")), flushed (\(n))")
            }
            renderer.flush()
        }
        renderer.enqueue(sample)
    }

    /// The frame as a pixel buffer the layer can show: the decoder's own
    /// when it is uncropped, else a copy of the visible part.
    static func pixelBuffer(_ frame: RTCVideoFrame) -> CVPixelBuffer? {
        if let cv = frame.buffer as? RTCCVPixelBuffer {
            let pb = cv.pixelBuffer
            let w = CVPixelBufferGetWidth(pb), h = CVPixelBufferGetHeight(pb)
            if cv.cropX == 0, cv.cropY == 0, Int(cv.cropWidth) == w, Int(cv.cropHeight) == h { return pb }
        }
        return nv12(frame.buffer.toI420())
    }

    /// An I420 picture copied into a new NV12 pixel buffer.
    static func nv12(_ i420: RTCI420BufferProtocol) -> CVPixelBuffer? {
        let w = Int(i420.width), h = Int(i420.height)
        guard w > 0, h > 0 else { return nil }
        var out: CVPixelBuffer?
        let attrs = [kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary
        guard CVPixelBufferCreate(nil, w, h, kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange, attrs, &out) == kCVReturnSuccess,
              let out else { return nil }
        CVPixelBufferLockBaseAddress(out, [])
        defer { CVPixelBufferUnlockBaseAddress(out, []) }
        guard let yDst = CVPixelBufferGetBaseAddressOfPlane(out, 0)?.assumingMemoryBound(to: UInt8.self),
              let uvDst = CVPixelBufferGetBaseAddressOfPlane(out, 1)?.assumingMemoryBound(to: UInt8.self) else { return nil }
        let yStride = CVPixelBufferGetBytesPerRowOfPlane(out, 0), uvStride = CVPixelBufferGetBytesPerRowOfPlane(out, 1)
        for row in 0..<h {
            memcpy(yDst + row * yStride, i420.dataY + row * Int(i420.strideY), w)
        }
        let cw = (w + 1) / 2, ch = (h + 1) / 2
        for row in 0..<ch {
            let u = i420.dataU + row * Int(i420.strideU), v = i420.dataV + row * Int(i420.strideV)
            let d = uvDst + row * uvStride
            for col in 0..<cw {
                d[col * 2] = u[col]
                d[col * 2 + 1] = v[col]
            }
        }
        return out
    }

    /// A sample buffer that shows `pixels` as soon as it is enqueued.
    static func sample(_ pixels: CVPixelBuffer) -> CMSampleBuffer? {
        var format: CMVideoFormatDescription?
        guard CMVideoFormatDescriptionCreateForImageBuffer(allocator: nil, imageBuffer: pixels, formatDescriptionOut: &format) == noErr,
              let format else { return nil }
        var timing = CMSampleTimingInfo(duration: .invalid, presentationTimeStamp: .zero, decodeTimeStamp: .invalid)
        var sample: CMSampleBuffer?
        guard CMSampleBufferCreateReadyWithImageBuffer(allocator: nil, imageBuffer: pixels, formatDescription: format,
                                                       sampleTiming: &timing, sampleBufferOut: &sample) == noErr,
              let sample else { return nil }
        if let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: true),
           CFArrayGetCount(attachments) > 0 {
            let dict = unsafeBitCast(CFArrayGetValueAtIndex(attachments, 0), to: CFMutableDictionary.self)
            CFDictionarySetValue(dict, Unmanaged.passUnretained(kCMSampleAttachmentKey_DisplayImmediately).toOpaque(),
                                 Unmanaged.passUnretained(kCFBooleanTrue).toOpaque())
        }
        return sample
    }
}

/// Sizes as the screen log writes them.
enum VideoLog {
    nonisolated static func text(_ s: CGSize) -> String {
        String(format: "%.1f×%.1f", s.width, s.height)
    }
}

// MARK: - Touch surface

/// How far the streamed page is magnified on the phone, and where its
/// top-left corner sits inside the box that shows it (points, never
/// positive: the page always covers the box). Scale 1 with a zero offset
/// is the page as the Mac shows it.
struct PageZoom: Equatable {
    var scale: CGFloat = 1
    var offset: CGSize = .zero
}

/// Turns finger gestures over the streamed page into page-coordinate
/// events, and pinches into a local zoom. A tap clicks where it landed. A
/// one-finger drag scrolls the page under the finger; once the page is
/// zoomed in, it slides the zoomed view first and scrolls the page only
/// when the view has reached an edge. Two fingers pinch to zoom about
/// their midpoint, and moving them together slides the zoomed view the
/// same way (at 1× they scroll the page). UIKit recognizers, because
/// SwiftUI's magnification gesture reports no midpoint while it moves.
///
/// Given a `pointer`, the surface is a trackpad instead (the Mac screen's
/// mouse mode): fingers move that pointer rather than touching the page,
/// and every click, drag and scroll happens where it is.
///
/// With `anchorDrag`, one finger held still and a second one dragging hold
/// the left button down (`AnchorDrag`): touch drags from where the second
/// finger landed, the trackpad from the pointer.
struct PageTouchSurface: UIViewRepresentable {
    enum Event {
        /// A click: where the finger landed, or at the pointer.
        case tap(CGPoint)
        /// A finger held still, then lifted without moving (the Mac
        /// screen's right-click). Held and then moved, it scrolls.
        case longPress(CGPoint)
        case scroll(at: CGPoint, by: CGVector)
        // Trackpad only:
        /// The pointer moved here.
        case move(CGPoint)
        /// Two fingers tapped: a right-click at the pointer.
        case secondaryTap(CGPoint)
        /// A finger held still long enough: on the trackpad, moving it now
        /// drags; in touch, lifting it now right-clicks.
        case holdArmed
        /// The held finger moved: the button goes down here…
        case press(CGPoint)
        /// …and comes up here as it lifts.
        case release(CGPoint)
        /// Touch: a tap, then the same finger back down and dragging — the
        /// button goes down here as a fresh single click (not the second
        /// of a double), so the drag selects by character…
        case selectStart(CGPoint)
        /// …follows the finger (a `.move`), and lets go with `.release`.
    }

    static let maxScale: CGFloat = 4

    /// The page point under `p`, a point in the box (`viewport`) showing
    /// the page drawn `size` big at 1×, through `zoom` (its scale and the
    /// page's offset in the box): the touch's fraction of the picture as
    /// it is drawn, times the page's size. `perAxis` takes the fraction
    /// across and down each on its own (a picture stretched to its box),
    /// else one scale both ways, the width's.
    nonisolated static func pagePoint(_ p: CGPoint, viewport: CGSize, size: CGSize, pageSize: CGSize,
                                      zoom: PageZoom, perAxis: Bool) -> CGPoint {
        let x = (min(max(p.x, 0), viewport.width) - zoom.offset.width) / zoom.scale
        let y = (min(max(p.y, 0), viewport.height) - zoom.offset.height) / zoom.scale
        let kx = size.width > 0 && pageSize.width > 0 ? pageSize.width / size.width : 1
        let ky = perAxis ? (size.height > 0 && pageSize.height > 0 ? pageSize.height / size.height : 1) : kx
        return CGPoint(x: min(max(x, 0), size.width) * kx, y: min(max(y, 0), size.height) * ky)
    }

    let size: CGSize
    let pageSize: CGSize
    @Binding var zoom: PageZoom
    /// The box the zoomed page shows through, when it is allowed to grow
    /// past the 1× box (the Mac screen fills the room as it is zoomed);
    /// nil keeps it the size of the page at 1×.
    var viewport: CGSize? = nil
    /// Where the box sits in the view, when the view reaches past it: the
    /// black beside a picture narrower than the room (one window, sideways)
    /// takes a pinch and a trackpad's fingers as the picture does.
    var origin: CGPoint = .zero
    /// How much of the box's bottom is out of sight (under the keyboard):
    /// the view may slide that much further up, to bring it into sight.
    var covered: CGFloat = 0
    /// Report a held finger as `.longPress` (off for the browser, whose
    /// pages have no right-click to speak of).
    var longPress = false
    /// The pointer (page points) when the surface is a trackpad; nil is
    /// touch, fingers acting where they land. Read as gestures need it.
    var pointer: (() -> CGPoint)? = nil
    /// Touch: tap, then drag, holds the left button (the Mac screen's
    /// text selection); off, that drag scrolls like any other.
    var tapDrag = false
    /// A mouse or trackpad on the iPad is the computer's: its pointer
    /// moves the Mac's as it hovers, its buttons press and drag, its wheel
    /// scrolls. Off, a click is a tap and a click-drag a finger's drag.
    var mouse = false
    /// Touch: a flick keeps scrolling after the finger lifts (a web page;
    /// off for the Mac's screen, whose apps scroll with their own).
    var momentum = false
    /// One finger held, another dragging: a drag (`AnchorDrag`). Off, the
    /// pair pinches as any two fingers do.
    var anchorDrag = false
    /// The page is drawn stretched to the box (`size`), each way on its
    /// own: a point is the same fraction of the page across and down as it
    /// is of the box. (The Mac's screen: a finger lands where it is seen
    /// even when the box and the display it shows differ in shape.) Off,
    /// one scale both ways (a web page taller than its box).
    var perAxis = false
    let onEvent: (Event) -> Void

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> UIView {
        let v = UIView(frame: .zero)
        v.backgroundColor = .clear
        v.isMultipleTouchEnabled = true
        let c = context.coordinator
        let tap = UITapGestureRecognizer(target: c, action: #selector(Coordinator.tap(_:)))
        let pan = UIPanGestureRecognizer(target: c, action: #selector(Coordinator.pan(_:)))
        pan.maximumNumberOfTouches = 1
        let pinch = UIPinchGestureRecognizer(target: c, action: #selector(Coordinator.pinch(_:)))
        let hold = UILongPressGestureRecognizer(target: c, action: #selector(Coordinator.hold(_:)))
        // Trackpad only (enabled in `configure`):
        let twoTap = UITapGestureRecognizer(target: c, action: #selector(Coordinator.twoTap(_:)))
        twoTap.numberOfTouchesRequired = 2
        let twoPan = UIPanGestureRecognizer(target: c, action: #selector(Coordinator.twoPan(_:)))
        twoPan.minimumNumberOfTouches = 2
        twoPan.maximumNumberOfTouches = 2
        // A held finger and a dragging one (enabled in `configure`): the
        // two-finger gestures wait to hear it is not that.
        let anchor = AnchorDragRecognizer(target: nil, action: nil)
        anchor.onStep = { [weak c] in c?.anchorStep($0) }
        for g in [pinch, twoTap, twoPan] { g.require(toFail: anchor) }
        for g in [tap, pan, pinch, hold, twoTap, twoPan, anchor] {
            g.delegate = c
            g.cancelsTouchesInView = false
            v.addGestureRecognizer(g)
        }
        c.tapRecognizer = tap
        c.holdRecognizer = hold
        c.twoTapRecognizer = twoTap
        c.twoPanRecognizer = twoPan
        c.anchorRecognizer = anchor
        c.fingerRecognizers = [tap, pan, hold, twoTap, twoPan, anchor]
        c.allRecognizers = [tap, pan, pinch, hold, twoTap, twoPan, anchor]
        c.watchAppLifecycle()
        // Mouse (enabled in `configure`):
        let button = MouseButtonRecognizer(target: c, action: #selector(Coordinator.mouseButton(_:)))
        let rightButton = MouseButtonRecognizer(target: c, action: #selector(Coordinator.mouseButton(_:)))
        rightButton.secondary = true
        let hover = UIHoverGestureRecognizer(target: c, action: #selector(Coordinator.hover(_:)))
        let wheel = UIPanGestureRecognizer(target: c, action: #selector(Coordinator.wheel(_:)))
        wheel.allowedScrollTypesMask = .all
        wheel.allowedTouchTypes = []
        for g in [button, rightButton, hover, wheel] {
            g.delegate = c
            g.cancelsTouchesInView = false
            v.addGestureRecognizer(g)
        }
        c.mouseRecognizers = [button, rightButton, hover, wheel]
        v.addInteraction(UIPointerInteraction(delegate: c))
        return v
    }

    func updateUIView(_ v: UIView, context: Context) {
        let c = context.coordinator
        c.size = size
        c.viewport = viewport ?? size
        c.origin = origin
        c.covered = covered
        c.pageSize = pageSize
        c.zoom = _zoom
        c.onEvent = onEvent
        c.pointer = pointer
        c.tapDrag = tapDrag
        c.mouse = mouse
        c.momentum = momentum
        c.perAxis = perAxis
        c.anchorDrag = anchorDrag
        c.configure(longPress: longPress)
    }

    static func dismantleUIView(_ v: UIView, coordinator: Coordinator) {
        coordinator.teardown()
    }

    @MainActor final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var size: CGSize = .zero
        var viewport: CGSize = .zero
        var origin: CGPoint = .zero
        var covered: CGFloat = 0
        var pageSize: CGSize = .zero
        var zoom: Binding<PageZoom> = .constant(PageZoom())
        var onEvent: (Event) -> Void = { _ in }
        var pointer: (() -> CGPoint)?
        var tapDrag = false
        var mouse = false
        var momentum = false
        var perAxis = false
        var anchorDrag = false
        var fingerRecognizers: [UIGestureRecognizer] = []
        var allRecognizers: [UIGestureRecognizer] = []
        var mouseRecognizers: [UIGestureRecognizer] = []
        /// Where the iPad's own pointer last was over the page.
        private var mouseAt: CGPoint?
        private var trackpad: Bool { pointer != nil }
        private var lastTrackpad: Bool?
        private var resignObserver: NSObjectProtocol?

        func watchAppLifecycle() {
            guard resignObserver == nil else { return }
            resignObserver = NotificationCenter.default.addObserver(
                forName: UIApplication.willResignActiveNotification, object: nil, queue: .main
            ) { [weak self] _ in
                MainActor.assumeIsolated { self?.resetGestures(clearTapMemory: true) }
            }
        }

        func teardown() {
            if let resignObserver { NotificationCenter.default.removeObserver(resignObserver) }
            resignObserver = nil
            resetGestures(clearTapMemory: true)
        }

        /// Clears transient gesture flags and releases any held remote button.
        /// Prevents leaked gesture state (e.g. from interrupted touches, system
        /// edge swipes, app switches, or mode flips) from permanently silencing
        /// future clicks.
        func resetGestures(clearTapMemory: Bool) {
            stopGlide()
            if anchorPressed {
                anchorPressed = false
                onEvent(.release(pointer?() ?? pagePoint(anchorLast)))
            }
            if dragging {
                dragging = false
                if let pointer { onEvent(.release(pointer())) }
            }
            if selecting {
                selecting = false
                onEvent(.release(lastTapPage))
            }
            anchorActive = false
            pinching = false
            twoPanning = false
            twoFinger = .undecided
            holding = false
            holdScrolled = false
            if clearTapMemory {
                selectArmed = false
                lastTapAt = 0
            }
        }

        private var allRecognizersIdle: Bool {
            allRecognizers.allSatisfy { $0.state != .began && $0.state != .changed }
        }

        weak var tapRecognizer: UITapGestureRecognizer?
        weak var holdRecognizer: UILongPressGestureRecognizer?
        weak var twoTapRecognizer: UITapGestureRecognizer?
        weak var twoPanRecognizer: UIPanGestureRecognizer?
        weak var anchorRecognizer: AnchorDragRecognizer?

        /// A held finger and a dragging one own the fingers on the glass,
        /// until every one is up (and a moment after: the lift reaches the
        /// tap and the hold too, which must not click).
        private var anchorActive = false
        private var anchorEndedAt: CFTimeInterval = 0
        private var anchorBusy: Bool { anchorActive || CACurrentMediaTime() - anchorEndedAt < 0.3 }
        /// The button is down on the Mac for it.
        private var anchorPressed = false
        /// Where the dragging finger last was (box points), and when.
        private var anchorLast: CGPoint = .zero
        private var anchorLastTime: CFTimeInterval = 0
        private var anchorSpeed: CGFloat = 0

        /// What a two-finger gesture on the trackpad turned out to be: it
        /// either zooms the picture or scrolls the page, never both, so a
        /// scroll does not wobble the zoom and a pinch does not scroll.
        private enum TwoFinger { case undecided, zoom, scroll }
        private var twoFinger = TwoFinger.undecided
        private var twoPanning = false
        private var lastTwoPan: CGPoint = .zero
        /// A two-finger scroll let go mid-flick keeps going and slows (a
        /// trackpad's momentum): the velocity left, page points a second.
        private var glide: CGVector = .zero
        private var glideLink: CADisplayLink?
        /// The pinch's own scale when it was found to be a zoom: the zoom
        /// is measured from there, so it starts without a jump.
        private var pinchBase: CGFloat = 1
        /// The held finger has moved: the button is down on the Mac.
        private var dragging = false

        private var lastPan: CGPoint = .zero
        private var pinching = false
        /// The finger was held still past the long-press time.
        private var holding = false
        /// Touch: where the hold armed, and whether the finger has scrolled
        /// since (then lifting it is the end of a scroll, not a right-click).
        private var holdAt: CGPoint = .zero
        private var holdScrolled = false
        /// Touch: when the last hold ended, so the tap recognizer seeing
        /// the same lift does not click as well.
        private var holdEndedAt: CFTimeInterval = 0
        /// Touch: the last tap — when, where in the box, and the page point
        /// it clicked. A tap close behind it clicks the same point (a
        /// finger lands a few points off each time, and the Mac only
        /// counts a double-click within a few of its own), and a drag
        /// starting there selects.
        private var lastTapAt: CFTimeInterval = 0
        private var lastTapBox: CGPoint = .zero
        private var lastTapPage: CGPoint = .zero
        /// Touch: this finger came down right after a tap, where it landed.
        private var selectArmed = false
        /// Touch: the tap-and-drag is down on the Mac.
        private var selecting = false
        private var pinchStartScale: CGFloat = 1
        /// The page-fraction point (0…1 of the box at 1×) under the pinch
        /// midpoint when it began: it stays under the fingers.
        private var pinchAnchor: CGPoint = .zero
        private var pinchLeftover: CGSize = .zero

        /// Box points per page pixel, the other way round.
        private var pageScale: CGFloat {
            guard size.width > 0, pageSize.width > 0 else { return 1 }
            return pageSize.width / size.width
        }

        /// Where a gesture is, in the box's points (outside it beside a
        /// narrow picture).
        private func spot(_ g: UIGestureRecognizer) -> CGPoint { inBoxSpace(g.location(in: g.view)) }
        func inBoxSpace(_ p: CGPoint) -> CGPoint { CGPoint(x: p.x - origin.x, y: p.y - origin.y) }

        /// Touch mode acts where the finger lands: beside the picture there
        /// is nothing to tap, hold or drag, only to pinch.
        func inBox(_ p: CGPoint) -> Bool {
            p.x >= 0 && p.y >= 0 && p.x <= viewport.width && p.y <= viewport.height
        }

        /// The page pixel under a box point, through the zoom.
        private func pagePoint(_ p: CGPoint) -> CGPoint {
            PageTouchSurface.pagePoint(p, viewport: viewport, size: size, pageSize: pageSize,
                                       zoom: zoom.wrappedValue, perAxis: perAxis)
        }

        /// True when the 1× picture overflows the viewport (Fill or 1:1 mode).
        private var hasOverflow: Bool {
            size.width > viewport.width + 0.5 || size.height > viewport.height + 0.5
        }

        /// Caps pinch zoom when the 1× picture already overflows the viewport
        /// (Fill or 1:1) so the backing video surface never exceeds the same
        /// rendered ceiling as Fit mode at `PageTouchSurface.maxScale`.
        private var maxPinchScale: CGFloat {
            guard hasOverflow else { return PageTouchSurface.maxScale }
            let base = max(size.width, size.height)
            let room = max(viewport.width, viewport.height)
            guard base > 0, room > 0 else { return PageTouchSurface.maxScale }
            return min(PageTouchSurface.maxScale, max(1, PageTouchSurface.maxScale * room / base))
        }

        /// The page always covers the viewport: its corner never comes
        /// inside the box, and its far edge never leaves it.
        private func clamp(_ offset: CGSize, scale: CGFloat) -> CGSize {
            CGSize(width: min(0, max(viewport.width - size.width * scale, offset.width)),
                   height: min(0, max(viewport.height - covered - size.height * scale, offset.height)))
        }

        /// Slide the zoomed view by `d`; whatever it cannot take (the view
        /// is at an edge, or not zoomed) scrolls the page instead.
        private func slide(by d: CGSize, at p: CGPoint) {
            var z = zoom.wrappedValue
            let wanted = CGSize(width: z.offset.width + d.width, height: z.offset.height + d.height)
            let taken = clamp(wanted, scale: z.scale)
            let left = CGSize(width: wanted.width - taken.width, height: wanted.height - taken.height)
            if taken != z.offset {
                z.offset = taken
                zoom.wrappedValue = z
            }
            if abs(left.width) > 0.01 || abs(left.height) > 0.01 {
                // Dragging the page down means scrolling up; a box point is
                // 1/scale of a page point when zoomed.
                onEvent(.scroll(at: pagePoint(p), by: CGVector(dx: -left.width / z.scale * pageScale, dy: -left.height / z.scale * pageScale)))
            }
        }

        /// Touch keeps the long press of old (browser: none); the trackpad
        /// holds a little sooner, as the start of a drag.
        func configure(longPress: Bool) {
            if let prev = lastTrackpad, prev != trackpad {
                resetGestures(clearTapMemory: true)
            }
            lastTrackpad = trackpad
            holdRecognizer?.isEnabled = longPress || trackpad
            holdRecognizer?.minimumPressDuration = trackpad ? 0.35 : 0.45
            holdRecognizer?.allowableMovement = trackpad ? 10 : 8
            twoTapRecognizer?.isEnabled = trackpad
            twoPanRecognizer?.isEnabled = trackpad
            anchorRecognizer?.isEnabled = anchorDrag
            if !anchorDrag, anchorActive || anchorPressed {
                resetGestures(clearTapMemory: false)
            }
            if !trackpad, dragging {
                dragging = false
                holding = false
            }
            if trackpad {
                selectArmed = false
                lastTapAt = 0
            }
            // With a mouse of its own, fingers get the fingers' gestures
            // and the pointer gets the mouse's.
            let fingers: [NSNumber] = mouse
                ? [UITouch.TouchType.direct, .pencil].map { NSNumber(value: $0.rawValue) }
                : [UITouch.TouchType.direct, .pencil, .indirectPointer].map { NSNumber(value: $0.rawValue) }
            for g in fingerRecognizers where g.allowedTouchTypes != fingers { g.allowedTouchTypes = fingers }
            for g in mouseRecognizers { g.isEnabled = mouse }
        }

        // MARK: Mouse

        @objc func mouseButton(_ g: MouseButtonRecognizer) {
            let p = pagePoint(spot(g))
            switch g.state {
            case .began:
                mouseAt = p
                if g.secondary { onEvent(.secondaryTap(p)) } else { onEvent(.press(p)) }
            case .changed:
                guard !g.secondary else { return }
                edgeFollow(spot(g))
                onEvent(.move(p))
            case .ended, .cancelled, .failed:
                if !g.secondary { onEvent(.release(p)) }
            default: break
            }
        }

        @objc func hover(_ g: UIHoverGestureRecognizer) {
            guard g.state == .began || g.state == .changed else { return }
            let p = pagePoint(spot(g))
            mouseAt = p
            onEvent(.move(p))
        }

        private var lastWheel: CGPoint = .zero
        @objc func wheel(_ g: UIPanGestureRecognizer) {
            let t = g.translation(in: g.view)
            switch g.state {
            case .began:
                lastWheel = t
            case .changed:
                let d = CGSize(width: t.x - lastWheel.x, height: t.y - lastWheel.y)
                lastWheel = t
                let s = zoom.wrappedValue.scale
                let at = mouseAt ?? pagePoint(spot(g))
                onEvent(.scroll(at: at, by: CGVector(dx: -d.width / s * pageScale, dy: -d.height / s * pageScale)))
            default:
                lastWheel = .zero
            }
        }

        /// Taps this close in time and place are one place to the Mac.
        static let tapAgainTime: CFTimeInterval = 0.45
        static let tapAgainDistance: CGFloat = 28
        /// Tap, then back down to drag: more room than a double tap gets.
        /// At the double tap's 0.45 s and 28 pt a finger coming back to drag
        /// a window mostly missed, and scrolled instead (Discord: jym).
        static let dragAgainTime: CFTimeInterval = 0.65
        static let dragAgainDistance: CGFloat = 48

        /// Any finger down stops the glide, as on a trackpad.
        func gestureRecognizer(_ g: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            if glideLink != nil { stopGlide() }
            // Self-heal any leaked gesture flag when a fresh touch lands while
            // no recognizer is active (otherwise tap/click guards stay wedged).
            if touch.phase == .began, allRecognizersIdle,
               pinching || twoPanning || twoFinger != .undecided || holding || dragging || selecting || anchorActive {
                resetGestures(clearTapMemory: false)
            }
            if !trackpad, tapDrag, touch.phase == .began, !selecting {
                let at = inBoxSpace(touch.location(in: g.view))
                selectArmed = CACurrentMediaTime() - lastTapAt < Self.dragAgainTime
                    && hypot(at.x - lastTapBox.x, at.y - lastTapBox.y) < Self.dragAgainDistance
            }
            return true
        }

        @objc func tap(_ g: UITapGestureRecognizer) {
            guard g.state == .ended, !pinching, !holding, !anchorBusy else { return }
            if pointer == nil, CACurrentMediaTime() - holdEndedAt < 0.3 { return }
            if let pointer {
                guard twoFinger == .undecided else { return }
                onEvent(.tap(pointer()))
                return
            }
            let box = spot(g)
            let now = CACurrentMediaTime()
            let again = now - lastTapAt < Self.tapAgainTime
                && hypot(box.x - lastTapBox.x, box.y - lastTapBox.y) < Self.tapAgainDistance
            let p = again ? lastTapPage : pagePoint(box)
            lastTapAt = now
            lastTapBox = again ? lastTapBox : box
            lastTapPage = p
            selectArmed = false
            onEvent(.tap(p))
        }

        @objc func twoTap(_ g: UITapGestureRecognizer) {
            guard g.state == .ended, let pointer, twoFinger == .undecided, !anchorBusy else { return }
            onEvent(.secondaryTap(pointer()))
        }

        @objc func hold(_ g: UILongPressGestureRecognizer) {
            if let pointer { return trackpadHold(g, pointer: pointer) }
            // People press and hold before they drag, as on a phone: a
            // right-click the moment the hold armed put a context menu up
            // under the scroll that followed (X: HiOrbsen). The hold only
            // arms (a buzz); lifting without moving right-clicks, moving
            // scrolls as any drag does.
            switch g.state {
            case .began:
                // Tapped, then back down to drag: a hold is not a right-click.
                guard !pinching, !selectArmed, !selecting, !anchorBusy else { return }
                holding = true
                holdScrolled = false
                holdAt = pagePoint(spot(g))
                onEvent(.holdArmed)
            case .ended:
                if holding, !holdScrolled, !pinching, !anchorBusy { onEvent(.longPress(holdAt)) }
                holding = false
                holdEndedAt = CACurrentMediaTime()
            case .cancelled, .failed:
                holding = false
            default:
                break
            }
        }

        @objc func pan(_ g: UIPanGestureRecognizer) {
            if anchorBusy {
                lastPan = g.state == .began || g.state == .changed ? g.translation(in: g.view) : .zero
                return
            }
            if let pointer { return trackpadPan(g, pointer: pointer) }
            let t = g.translation(in: g.view)
            if selecting || (g.state == .began && selectArmed && !pinching && !holding) {
                return touchSelect(g)
            }
            switch g.state {
            case .began:
                lastPan = t
            case .changed:
                // While two fingers are down the pinch owns the movement.
                guard !pinching else { lastPan = t; return }
                let d = CGSize(width: t.x - lastPan.x, height: t.y - lastPan.y)
                lastPan = t
                if holding { holdScrolled = true }
                slide(by: d, at: spot(g))
            default:
                // Let go mid-flick, the page keeps going and slows, as a
                // page under a finger does on the phone itself: without it
                // a long page took drag after drag to get anywhere.
                if g.state == .ended, momentum, !pinching, !holding {
                    let v = g.velocity(in: g.view)
                    startTouchGlide(CGVector(dx: v.x, dy: v.y), at: spot(g))
                }
                lastPan = .zero
            }
        }

        /// Touch: the finger's velocity left (box points a second) slides
        /// the view and scrolls the page, as the drag itself did.
        private var touchGlideAt: CGPoint?
        private func startTouchGlide(_ v: CGVector, at p: CGPoint) {
            stopGlide()
            guard hypot(v.dx, v.dy) > 250 else { return }
            glide = v
            touchGlideAt = p
            let link = CADisplayLink(target: self, selector: #selector(glideStep))
            link.preferredFrameRateRange = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
            link.add(to: .main, forMode: .common)
            glideLink = link
        }

        /// Tap, then drag: the left button held from the tapped point to the
        /// finger, as a mouse selects text or drags a file. Zoomed in, the
        /// view follows the finger near its edges.
        private func touchSelect(_ g: UIPanGestureRecognizer) {
            let box = spot(g)
            switch g.state {
            case .began:
                selecting = true
                selectArmed = false
                lastTapAt = 0
                Haptics.selection()
                onEvent(.selectStart(lastTapPage))
                onEvent(.move(pagePoint(box)))
            case .changed:
                guard !pinching else { return }
                edgeFollow(box)
                onEvent(.move(pagePoint(box)))
            default:
                selecting = false
                onEvent(.release(pagePoint(box)))
            }
        }

        /// Zoomed in (or overflowing in Fill / 1:1), a finger within a margin
        /// of the box's edge slides the view that way, a little each step.
        private func edgeFollow(_ box: CGPoint) {
            var z = zoom.wrappedValue
            guard z.scale > 1 || hasOverflow else { return }
            let seen = max(viewport.height - covered, 1)
            let m: CGFloat = 36, step: CGFloat = 8
            var o = z.offset
            if box.x < m { o.width += step } else if box.x > viewport.width - m { o.width -= step }
            if box.y < m { o.height += step } else if box.y > seen - m { o.height -= step }
            o = clamp(o, scale: z.scale)
            guard o != z.offset else { return }
            z.offset = o
            zoom.wrappedValue = z
        }

        @objc func pinch(_ g: UIPinchGestureRecognizer) {
            if let pointer { return trackpadPinch(g, pointer: pointer) }
            let mid = spot(g)
            switch g.state {
            case .began:
                pinching = true
                let z = zoom.wrappedValue
                pinchStartScale = z.scale
                pinchAnchor = CGPoint(x: (mid.x - z.offset.width) / z.scale, y: (mid.y - z.offset.height) / z.scale)
                pinchLeftover = .zero
            case .changed:
                let scale = min(max(pinchStartScale * g.scale, 1), maxPinchScale)
                // Keep the anchor under the midpoint: offset = mid − anchor·scale.
                let wanted = CGSize(width: mid.x - pinchAnchor.x * scale, height: mid.y - pinchAnchor.y * scale)
                let taken = clamp(wanted, scale: scale)
                zoom.wrappedValue = PageZoom(scale: scale, offset: taken)
                // Movement the view could not take (at 1×, all of it)
                // scrolls the page, as a growing leftover measured since
                // the pinch began.
                let left = CGSize(width: wanted.width - taken.width, height: wanted.height - taken.height)
                let d = CGSize(width: left.width - pinchLeftover.width, height: left.height - pinchLeftover.height)
                pinchLeftover = left
                if abs(d.width) > 0.01 || abs(d.height) > 0.01 {
                    onEvent(.scroll(at: pagePoint(mid), by: CGVector(dx: -d.width / scale * pageScale, dy: -d.height / scale * pageScale)))
                }
            default:
                pinching = false
                var z = zoom.wrappedValue
                if z.scale < 1.03 {
                    z = hasOverflow ? PageZoom(scale: 1, offset: clamp(z.offset, scale: 1)) : PageZoom()
                    zoom.wrappedValue = z
                }
                if z.scale > 1 { Haptics.selection() }
            }
        }

        // MARK: Held finger, dragging finger

        func anchorStep(_ step: AnchorDrag.Step) {
            let now = CACurrentMediaTime()
            switch step {
            case .start(let p), .moverBack(let p):
                if case .start = step {
                    anchorActive = true
                    stopGlide()
                    // The held finger may have armed a hold; it is this now.
                    // On the trackpad that hold may have pressed already (it
                    // crept a little): the button is down, keep it so.
                    anchorPressed = dragging
                    holding = false
                    dragging = false
                    selectArmed = false
                    Haptics.selection()
                }
                let box = inBoxSpace(p)
                anchorLast = box
                anchorLastTime = now
                anchorSpeed = 0
                guard !anchorPressed else { return }
                if let pointer {
                    anchorPressed = true
                    onEvent(.press(pointer()))
                } else if inBox(box) {
                    anchorPressed = true
                    onEvent(.press(pagePoint(box)))
                }
            case .move(let p):
                let box = inBoxSpace(p)
                guard anchorPressed else { anchorLast = box; return }
                if let pointer {
                    let d = CGPoint(x: box.x - anchorLast.x, y: box.y - anchorLast.y)
                    let dt = max(now - anchorLastTime, 1.0 / 240)
                    anchorSpeed = anchorSpeed * 0.5 + hypot(d.x, d.y) / dt * 0.5
                    let k = Self.gain(speed: anchorSpeed) * pageScale / zoom.wrappedValue.scale
                    let c = pointer()
                    onEvent(.move(CGPoint(x: c.x + d.x * k, y: c.y + d.y * k)))
                    reveal(pointer())
                } else {
                    edgeFollow(box)
                    onEvent(.move(pagePoint(box)))
                }
                anchorLast = box
                anchorLastTime = now
            case .moverUp(let p):
                // The trackpad keeps the button down while the held finger
                // stays (lift and come back to drag on); touch lets go
                // where the finger lifted, and a finger back down presses
                // again there.
                guard pointer == nil, anchorPressed else { return }
                anchorPressed = false
                onEvent(.release(pagePoint(inBoxSpace(p))))
            case .anchorUp:
                guard anchorPressed else { return }
                anchorPressed = false
                onEvent(.release(pointer?() ?? pagePoint(anchorLast)))
            case .done:
                if anchorPressed {
                    anchorPressed = false
                    onEvent(.release(pointer?() ?? pagePoint(anchorLast)))
                }
                anchorActive = false
                anchorEndedAt = now
            }
        }

        // MARK: Trackpad

        /// Finger speed (points/s) to pointer gain: precise when slow, far
        /// on a flick, easing between rather than stepping.
        static func gain(speed: CGFloat) -> CGFloat {
            let t = min(max((speed - 300) / 900, 0), 1)
            return 1 + 1.5 * t * t * (3 - 2 * t)
        }

        /// One finger slides the pointer by its own movement, not to where
        /// it is: 1:1 with the picture at 1×, finer when zoomed in.
        private func trackpadPan(_ g: UIPanGestureRecognizer, pointer: () -> CGPoint) {
            let t = g.translation(in: g.view)
            switch g.state {
            case .began, .changed:
                // A second finger down (pinch or scroll): it owns the movement.
                guard !pinching, !twoPanning else { lastPan = t; return }
                let d = CGPoint(x: t.x - lastPan.x, y: t.y - lastPan.y)
                lastPan = t
                if holding, !dragging {
                    dragging = true
                    onEvent(.press(pointer()))
                }
                let v = g.velocity(in: g.view)
                let k = Self.gain(speed: hypot(v.x, v.y)) * pageScale / zoom.wrappedValue.scale
                let c = pointer()
                onEvent(.move(CGPoint(x: c.x + d.x * k, y: c.y + d.y * k)))
                reveal(pointer())
            default:
                lastPan = .zero
            }
        }

        /// Held still, then moved: a drag (the button goes down on the first
        /// movement, up on lifting). Lifted without moving: a click.
        private func trackpadHold(_ g: UILongPressGestureRecognizer, pointer: () -> CGPoint) {
            switch g.state {
            case .began:
                guard !pinching, !twoPanning, !anchorBusy else { return }
                holding = true
                dragging = false
                onEvent(.holdArmed)
            case .ended:
                guard holding else { return }
                // The held finger was the anchor of a drag, which let go itself.
                if anchorBusy {
                    holding = false
                    dragging = false
                    return
                }
                onEvent(dragging ? .release(pointer()) : .tap(pointer()))
                holding = false
                dragging = false
            case .cancelled, .failed:
                if dragging { onEvent(.release(pointer())) }
                holding = false
                dragging = false
            default:
                break
            }
        }

        /// Two fingers sliding together scroll at the pointer, the content
        /// following them as it does in touch mode.
        @objc func twoPan(_ g: UIPanGestureRecognizer) {
            guard let pointer else { return }
            let t = g.translation(in: g.view)
            switch g.state {
            case .began:
                stopGlide()
                twoPanning = true
                lastTwoPan = t
            case .changed:
                if twoFinger == .undecided, hypot(t.x, t.y) > 10 { twoFinger = .scroll }
                guard twoFinger == .scroll else { lastTwoPan = t; return }
                let d = CGPoint(x: t.x - lastTwoPan.x, y: t.y - lastTwoPan.y)
                lastTwoPan = t
                let k = pageScale / zoom.wrappedValue.scale
                onEvent(.scroll(at: pointer(), by: CGVector(dx: -d.x * k, dy: -d.y * k)))
            default:
                if g.state == .ended, twoFinger == .scroll, !pinching {
                    let v = g.velocity(in: g.view)
                    let k = pageScale / zoom.wrappedValue.scale
                    startGlide(CGVector(dx: -v.x * k, dy: -v.y * k))
                }
                twoPanning = false
                lastTwoPan = .zero
                if !pinching { twoFinger = .undecided }
            }
        }

        private func startGlide(_ v: CGVector) {
            stopGlide()
            guard hypot(v.dx, v.dy) > 300 else { return }
            glide = v
            let link = CADisplayLink(target: self, selector: #selector(glideStep))
            link.preferredFrameRateRange = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
            link.add(to: .main, forMode: .common)
            glideLink = link
        }

        func stopGlide() {
            glideLink?.invalidate()
            glideLink = nil
            glide = .zero
            touchGlideAt = nil
        }

        /// 0.93 a sixtieth of a second, whatever the display's rate (a
        /// finger's flick a little longer, 0.95, as UIScrollView's).
        @objc private func glideStep(_ link: CADisplayLink) {
            let dt = max(link.targetTimestamp - link.timestamp, 1.0 / 120)
            if let at = touchGlideAt {
                let decay = pow(0.95, dt * 60)
                glide = CGVector(dx: glide.dx * decay, dy: glide.dy * decay)
                guard hypot(glide.dx, glide.dy) > 20 else { return stopGlide() }
                return slide(by: CGSize(width: glide.dx * dt, height: glide.dy * dt), at: at)
            }
            guard let pointer else { return stopGlide() }
            let decay = pow(0.93, dt * 60)
            glide = CGVector(dx: glide.dx * decay, dy: glide.dy * decay)
            guard hypot(glide.dx, glide.dy) > 30 else { return stopGlide() }
            onEvent(.scroll(at: pointer(), by: CGVector(dx: glide.dx * dt, dy: glide.dy * dt)))
        }

        /// The pinch zooms about its midpoint as in touch mode, but never
        /// scrolls; afterwards the view moves to keep the pointer in sight.
        private func trackpadPinch(_ g: UIPinchGestureRecognizer, pointer: () -> CGPoint) {
            let mid = spot(g)
            switch g.state {
            case .began:
                pinching = true
            case .changed:
                if twoFinger == .undecided, abs(g.scale - 1) > 0.08 {
                    twoFinger = .zoom
                    let z = zoom.wrappedValue
                    pinchStartScale = z.scale
                    pinchBase = g.scale
                    pinchAnchor = CGPoint(x: (mid.x - z.offset.width) / z.scale, y: (mid.y - z.offset.height) / z.scale)
                }
                guard twoFinger == .zoom else { return }
                let scale = min(max(pinchStartScale * g.scale / pinchBase, 1), maxPinchScale)
                let wanted = CGSize(width: mid.x - pinchAnchor.x * scale, height: mid.y - pinchAnchor.y * scale)
                zoom.wrappedValue = PageZoom(scale: scale, offset: clamp(wanted, scale: scale))
            default:
                pinching = false
                if !twoPanning { twoFinger = .undecided }
                if zoom.wrappedValue.scale < 1.03 {
                    let z = zoom.wrappedValue
                    zoom.wrappedValue = hasOverflow ? PageZoom(scale: 1, offset: clamp(z.offset, scale: 1)) : PageZoom()
                } else if zoom.wrappedValue.scale > 1 {
                    Haptics.selection()
                }
                reveal(pointer())
            }
        }

        /// Zoomed in (or overflowing in Fill / 1:1), slide the view so the
        /// pointer stays a margin inside it.
        private func reveal(_ p: CGPoint) {
            var z = zoom.wrappedValue
            guard z.scale > 1 || hasOverflow, pageScale > 0 else { return }
            let kx = pageSize.width > 0 ? size.width / pageSize.width : (1 / pageScale)
            let ky = perAxis && pageSize.height > 0 ? size.height / pageSize.height : kx
            let box = CGPoint(x: p.x * kx * z.scale + z.offset.width, y: p.y * ky * z.scale + z.offset.height)
            let seen = max(viewport.height - covered, 1)
            let mx = min(48, viewport.width / 5), my = min(48, seen / 5)
            var o = z.offset
            if box.x < mx { o.width += mx - box.x } else if box.x > viewport.width - mx { o.width -= box.x - (viewport.width - mx) }
            if box.y < my { o.height += my - box.y } else if box.y > seen - my { o.height -= box.y - (seen - my) }
            o = clamp(o, scale: z.scale)
            guard o != z.offset else { return }
            z.offset = o
            zoom.wrappedValue = z
        }

        /// On the trackpad a tap that outlasted the hold is the hold's
        /// lift (a click it reports itself), not a second click.
        func gestureRecognizerShouldBegin(_ g: UIGestureRecognizer) -> Bool {
            if !trackpad, g !== anchorRecognizer, fingerRecognizers.contains(where: { $0 === g }), !inBox(spot(g)) { return false }
            guard trackpad, g === tapRecognizer, let hold = holdRecognizer, hold.isEnabled else { return true }
            return hold.state == .possible || hold.state == .failed
        }

        /// Our own tap, pan and pinch run together. Anything above that
        /// wants these touches, the sheet's drag-to-dismiss above all,
        /// must wait for ours to fail: otherwise a finger scrolling the
        /// page dragged the whole sheet up and down along with it.
        func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { other.view === g.view }
        func gestureRecognizer(_ g: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool { other.view !== g.view }
    }
}

extension PageTouchSurface.Coordinator: UIPointerInteractionDelegate {
    /// Over the computer's screen the Mac's own pointer is the one in the
    /// picture; the iPad's is hidden so there is one, not two.
    func pointerInteraction(_ interaction: UIPointerInteraction, styleFor region: UIPointerRegion) -> UIPointerStyle? {
        mouse ? .hidden() : nil
    }
}

/// A mouse button held on the page (the primary one, or `secondary`):
/// began on the press, changed as the pointer drags, ended on the
/// release. Only a pointer's touches; fingers go to the finger gestures.
final class MouseButtonRecognizer: UIGestureRecognizer {
    var secondary = false
    private var touch: UITouch?

    override init(target: Any?, action: Selector?) {
        super.init(target: target, action: action)
        allowedTouchTypes = [NSNumber(value: UITouch.TouchType.indirectPointer.rawValue)]
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        let mask = event.buttonMask
        let mine = secondary ? mask.contains(.secondary) : (mask.isEmpty || mask.contains(.primary))
        guard touch == nil, mine, let t = touches.first else {
            touches.forEach { ignore($0, for: event) }
            return
        }
        touch = t
        state = .began
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        guard let touch, touches.contains(touch) else { return }
        state = .changed
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        guard let touch, touches.contains(touch) else { return }
        state = .ended
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        guard let touch, touches.contains(touch) else { return }
        state = .cancelled
    }

    override func reset() {
        super.reset()
        touch = nil
    }
}
