import AppKit
import CoreGraphics
import CoreMedia
import CoreVideo
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

/// Screenshots via ScreenCaptureKit.
///
/// We capture *a single window* by its CGWindowID — this means we don't need to
/// raise the window to the front and don't leak other desktop content. The
/// CGWindowID comes from `_AXUIElementGetWindow` on the AX window element.
/// Tracks ScreenCaptureKit calls that are in flight.
///
/// replayd sometimes never answers a capture or an enumeration. The awaiting
/// request then never finishes; the caller gives up and resets its
/// connection; and the next request starts one more capture next to the stuck
/// one. One report: 32 open client fds on the daemon's socket, 3–4 replayd
/// capture threads and 90%+ CPU. So:
///  - while a capture has been stuck for `busyAfter`, new captures fail at
///    once with `capture_busy` instead of piling onto replayd;
///  - a call stuck for `wedgedAfter` means this process's link to replayd is
///    gone. The daemon exits (Daemon.startWedgeWatchdog), the next request
///    spawns a fresh one, and Appshots re-arms on reconnect.
final class SCKWatch {
    static let shared = SCKWatch()
    static let busyAfter: TimeInterval = 8
    static let wedgedAfter: TimeInterval = 45

    private let lock = NSLock()
    private var inFlight: [UInt64: (what: String, since: Date)] = [:]
    private var nextId: UInt64 = 0

    /// The longest-running call, if any.
    func oldest() -> (what: String, age: TimeInterval)? {
        lock.lock(); defer { lock.unlock() }
        guard let o = inFlight.values.min(by: { $0.since < $1.since }) else { return nil }
        return (o.what, Date().timeIntervalSince(o.since))
    }

    private func begin(_ what: String, refuseWhenBusy: Bool) throws -> UInt64 {
        lock.lock(); defer { lock.unlock() }
        if refuseWhenBusy, let o = inFlight.values.min(by: { $0.since < $1.since }),
           Date().timeIntervalSince(o.since) > Self.busyAfter {
            throw CUError(
                code: "capture_busy",
                message: "Screen capture is not responding (\(o.what) has been running for \(Int(Date().timeIntervalSince(o.since)))s).",
                hint: "Try again in a minute; the helper restarts itself if capture stays stuck."
            )
        }
        nextId += 1
        inFlight[nextId] = (what, Date())
        return nextId
    }

    private func end(_ id: UInt64) {
        lock.lock(); defer { lock.unlock() }
        inFlight[id] = nil
    }

    func track<T>(_ what: String, refuseWhenBusy: Bool = true, _ op: () async throws -> T) async throws -> T {
        let id = try begin(what, refuseWhenBusy: refuseWhenBusy)
        defer { end(id) }
        return try await op()
    }
}

/// Memoizes `SCShareableContent.current`.
///
/// Every call enumerates every window and display on the system through
/// replayd/WindowServer and logs to the unified log. The Activity Recorder
/// (every few seconds) and the Computer Use PIP pump (3 fps) used to do that
/// for every single frame, which kept the whole machine busy for a lookup whose
/// answer almost never changes. Displays are reused for `displayTTL`; window
/// lookups reuse the list for `windowTTL` and re-enumerate once on a miss (a
/// window opened after the last enumeration). Failed captures invalidate.
actor ShareableContentCache {
    static let shared = ShareableContentCache()

    private let displayTTL: TimeInterval = 30
    private let windowTTL: TimeInterval = 2
    private var content: SCShareableContent?
    private var fetchedAt: Date = .distantPast
    private var inFlight: Task<SCShareableContent, Error>?

    /// Last time an enumeration succeeded; the permission probe reuses it.
    private(set) var lastSuccess: Date = .distantPast

    func invalidate() {
        content = nil
        fetchedAt = .distantPast
    }

    private func fresh(maxAge: TimeInterval) async throws -> SCShareableContent {
        if let c = content, Date().timeIntervalSince(fetchedAt) < maxAge { return c }
        // Coalesce concurrent callers onto one enumeration.
        if let t = inFlight { return try await t.value }
        // Tracked, never refused: a refusal here would read as "not granted".
        let t = Task { try await SCKWatch.shared.track("enumerate", refuseWhenBusy: false) { try await SCShareableContent.current } }
        inFlight = t
        defer { inFlight = nil }
        do {
            let c = try await t.value
            content = c
            fetchedAt = Date()
            lastSuccess = fetchedAt
            return c
        } catch {
            invalidate()
            // The most common failure here is a missing Screen Recording
            // permission; surface it as our structured error.
            throw CUError.scDenied()
        }
    }

    func display(id: CGDirectDisplayID?) async throws -> SCDisplay {
        func pick(_ c: SCShareableContent) -> SCDisplay? {
            if let did = id, let found = c.displays.first(where: { $0.displayID == did }) { return found }
            return id == nil ? c.displays.first : nil
        }
        if let d = pick(try await fresh(maxAge: displayTTL)), !moved(d) { return d }
        // Asked-for display missing from the cached list: it may be new.
        // Or it moved since the list was made: a stream made from the old
        // SCDisplay goes on showing the place it was (white).
        invalidate()
        let c = try await fresh(maxAge: displayTTL)
        if let d = pick(c) ?? c.displays.first { settle(d); return d }
        throw CUError.internalError("No shareable display available")
    }

    /// Where each display was when a fresh list still put it elsewhere:
    /// the list is not made again for that place (no enumeration a frame
    /// on a Mac whose two views of a display never agree).
    private var settled: [CGDirectDisplayID: CGRect] = [:]

    /// Whether `d` is no longer where the list says: on a Mac with no
    /// screen of its own, removing the phone's old display moves the new
    /// one from beside it to (0, 0), and it becomes the main display.
    private func moved(_ d: SCDisplay) -> Bool {
        let now = CGDisplayBounds(d.displayID)
        return !now.isEmpty && now != d.frame && settled[d.displayID] != now
    }

    private func settle(_ d: SCDisplay) {
        let now = CGDisplayBounds(d.displayID)
        if now != d.frame { settled[d.displayID] = now } else { settled[d.displayID] = nil }
    }

    /// The display and, from the same list, the windows `exclude` (the
    /// privacy screen's): a window the list doesn't have yet is looked
    /// for once in a fresh one; still missing, the capture is refused
    /// rather than made with the window in it.
    func display(id: CGDirectDisplayID?, excluding exclude: [CGWindowID]) async throws -> (SCDisplay, [SCWindow]) {
        if exclude.isEmpty { return (try await display(id: id), []) }
        func windows(_ c: SCShareableContent) -> [SCWindow]? {
            let found = c.windows.filter { exclude.contains($0.windowID) }
            return found.count == Set(exclude).count ? found : nil
        }
        var c = try await fresh(maxAge: displayTTL)
        var found = windows(c)
        if found == nil {
            invalidate()
            c = try await fresh(maxAge: displayTTL)
            found = windows(c)
        }
        if let did = id, let d = c.displays.first(where: { $0.displayID == did }), moved(d) {
            invalidate()
            c = try await fresh(maxAge: displayTTL)
            found = windows(c)
            if let d = c.displays.first(where: { $0.displayID == did }) { settle(d) }
        }
        guard let found else {
            throw CUError.internalError("The privacy screen can't be left out of the capture")
        }
        if let did = id, let d = c.displays.first(where: { $0.displayID == did }) { return (d, found) }
        if id == nil, let d = c.displays.first { return (d, found) }
        return (try await display(id: id), found)
    }

    func window(id: CGWindowID) async throws -> SCWindow? {
        if let w = try await fresh(maxAge: windowTTL).windows.first(where: { $0.windowID == id }) { return w }
        invalidate()
        return try await fresh(maxAge: windowTTL).windows.first(where: { $0.windowID == id })
    }

    /// Screen Recording granted? Reuses a recent successful enumeration
    /// instead of enumerating again just to answer a yes/no question.
    func permissionGranted() async -> Bool {
        if Date().timeIntervalSince(lastSuccess) < displayTTL { return true }
        do { _ = try await fresh(maxAge: displayTTL); return true } catch { return false }
    }
}

/// Alma's privacy screen (desktop-native sl_privacy_darwin.go): black
/// panels over every screen while a phone drives the Mac, which the phone
/// must never see. The display captures leave them out by window id; they
/// are found by their title on every capture, so one put up (or a screen
/// added) mid-stream restarts the stream without them.
enum PrivacyScreen {
    static let title = "Biny Privacy Screen"

    /// The privacy screen's windows on screen now, sorted.
    static func windowIDs() -> [CGWindowID] {
        guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] else { return [] }
        return list.compactMap { w -> CGWindowID? in
            guard (w[kCGWindowName as String] as? String) == title,
                  let n = (w[kCGWindowNumber as String] as? NSNumber)?.uint32Value else { return nil }
            return CGWindowID(n)
        }.sorted()
    }
}

enum Capture {

    struct Result {
        let path: String
        let width: Int
        let height: Int
        /// Whether the Mac's cursor is drawn in the picture, when the
        /// capture decided it (nil: as it always was).
        var showsCursor: Bool? = nil
        /// In-memory JPEG bytes when `inline: true` skips disk write/read.
        var jpegData: Data? = nil
    }

    /// Synchronous one-shot capture via `CGWindowListCreateImage`. Returns
    /// in microseconds vs `SCScreenshotManager.captureImage`'s 200-500ms
    /// async wait (SCK has to wait for the next frame buffer). API is
    /// deprecated on macOS 14+ but still fully functional on macOS 14, 15,
    /// 26 — Apple won't remove it anytime soon. We use it for Appshots
    /// specifically because the human perception of "instant" requires
    /// <100ms, which SCK can't hit.
    ///
    /// Returns nil if the window isn't on-screen or screen-recording
    /// permission is missing (the C API silently returns a 1x1 image in
    /// some failure modes, so we check size).
    static func captureWindowFast(windowId: CGWindowID, outputPath: String, maxWidth: Int?) -> Result? {
        let opts: CGWindowImageOption = [.boundsIgnoreFraming, .bestResolution]
        guard let image = CGWindowListCreateImage(.null, .optionIncludingWindow, windowId, opts) else {
            return nil
        }
        if image.width <= 1 || image.height <= 1 {
            return nil
        }
        let scaled: CGImage
        if let cap = maxWidth, cap > 0, image.width > cap {
            let ratio = Double(cap) / Double(image.width)
            let targetW = cap
            let targetH = max(1, Int(Double(image.height) * ratio))
            scaled = resizeCGImage(image, to: CGSize(width: targetW, height: targetH)) ?? image
        } else {
            scaled = image
        }
        do {
            try writeJPEG(scaled, to: outputPath)
        } catch {
            return nil
        }
        return Result(path: outputPath, width: scaled.width, height: scaled.height)
    }

    static func resizeCGImage(_ image: CGImage, to size: CGSize) -> CGImage? {
        let width = Int(size.width)
        let height = Int(size.height)
        let colorSpace = image.colorSpace ?? CGColorSpaceCreateDeviceRGB()
        let bitmapInfo = image.bitmapInfo.rawValue
        guard let context = CGContext(
            data: nil,
            width: width,
            height: height,
            bitsPerComponent: image.bitsPerComponent,
            bytesPerRow: 0,
            space: colorSpace,
            bitmapInfo: bitmapInfo
        ) else { return nil }
        context.interpolationQuality = .high
        context.draw(image, in: CGRect(origin: .zero, size: size))
        return context.makeImage()
    }

    static func captureWindow(windowId: CGWindowID, outputPath: String, maxWidth: Int?) async throws -> Result {
        guard let target = try await ShareableContentCache.shared.window(id: windowId) else {
            throw CUError.internalError("No SCWindow with id \(windowId) (was the window closed?)")
        }

        let filter = SCContentFilter(desktopIndependentWindow: target)
        let config = SCStreamConfiguration()
        // SCWindow.frame is in points; SCStreamConfiguration wants pixels.
        // The display's backing scale gives us the pixel density — assume the
        // target display matches the window's owning screen (good enough for
        // v1; multi-display refinement can come later).
        let scale = NSScreen.main?.backingScaleFactor ?? 2.0
        let srcW = max(1, target.frame.width)
        let srcH = max(1, target.frame.height)
        var targetW = Int(srcW * scale)
        var targetH = Int(srcH * scale)
        if let cap = maxWidth, cap > 0, targetW > cap {
            let ratio = Double(cap) / Double(targetW)
            targetW = cap
            targetH = max(1, Int(Double(targetH) * ratio))
        }
        config.width = targetW
        config.height = targetH
        config.showsCursor = false
        config.capturesAudio = false
        if #available(macOS 14.0, *) {
            config.ignoreShadowsSingleWindow = true
        }
        // We want still frames, not a stream.
        config.minimumFrameInterval = CMTime(value: 1, timescale: 60)

        let image: CGImage
        if #available(macOS 14.0, *) {
            image = try await SCKWatch.shared.track("window capture") { try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config) }
        } else {
            image = try await captureImageFallback(filter: filter, config: config)
        }

        try writeJPEG(image, to: outputPath)
        return Result(path: outputPath, width: image.width, height: image.height)
    }

    /// Full-display capture via ScreenCaptureKit. Used by the Activity Recorder
    /// so its frequent background captures + JPEG encoding happen in *this*
    /// process instead of blocking the Electron main process (where
    /// `desktopCapturer.getSources()` + `nativeImage.toJPEG()` were causing UI
    /// jank). Captures the whole display; downscales the long edge to `maxWidth`
    /// and encodes at the given JPEG `quality` (0.0–1.0).
    /// `showsCursor` false leaves the Mac's cursor out of the picture: the
    /// phone draws its own pointer (mouse mode), and the Mac's, baked in,
    /// would be a second one trailing it.
    ///
    /// `oneShot` is for a caller that takes a picture every few seconds
    /// for hours, the Activity Recorder: WindowServer copies the display
    /// once, with no ScreenCaptureKit stream. `SCScreenshotManager` sets up
    /// and tears down a whole SCStream per picture; measured on an M-series
    /// Mac, that cost WindowServer ~100 ms of CPU a picture against ~28 ms
    /// for the one-shot copy, and a user saw WindowServer at 60–300% with
    /// the recorder's stream churn in its log. The copy has no cursor in it.
    static func captureDisplay(displayID: CGDirectDisplayID?, outputPath: String, maxWidth: Int?, quality: Double, showsCursor: Bool = true, oneShot: Bool = false, inline: Bool = false) async throws -> Result {
        // Without Screen Recording the one-shot copy is the wallpaper alone,
        // not an error; ScreenCaptureKit below says what is missing.
        // Skip the legacy path while the privacy screen is up: CGDisplayCreateImage
        // captures the black curtain instead of leaving it out.
        if oneShot, CGPreflightScreenCaptureAccess(), PrivacyScreen.windowIDs().isEmpty,
           let r = try? captureLegacy(displayID: displayID, outputPath: outputPath, maxWidth: maxWidth, quality: quality, inline: inline)
        {
            return Result(path: r.path, width: r.width, height: r.height, showsCursor: false, jpegData: r.jpegData)
        }
        // A locked Mac lists no displays to ScreenCaptureKit; the legacy
        // display capture still sees the lock screen, so the phone keeps
        // a picture to unlock from.
        if LockScreen.isLocked {
            return try captureLegacy(displayID: displayID, outputPath: outputPath, maxWidth: maxWidth, quality: quality, inline: inline)
        }
        do {
            return try await captureDisplaySCK(displayID: displayID, outputPath: outputPath, maxWidth: maxWidth, quality: quality, showsCursor: showsCursor, inline: inline)
        } catch {
            // The session can lock between the check and the capture.
            if LockScreen.isLocked {
                return try captureLegacy(displayID: displayID, outputPath: outputPath, maxWidth: maxWidth, quality: quality, inline: inline)
            }
            throw error
        }
    }

    private static func captureLegacy(displayID: CGDirectDisplayID?, outputPath: String, maxWidth: Int?, quality: Double, inline: Bool = false) throws -> Result {
        let image = try LockScreen.captureDisplay(displayID: displayID, maxWidth: maxWidth)
        return try finishJPEG(image, outputPath: outputPath, quality: quality, inline: inline)
    }

    private static func captureDisplaySCK(displayID: CGDirectDisplayID?, outputPath: String, maxWidth: Int?, quality: Double, showsCursor: Bool, inline: Bool = false) async throws -> Result {
        let curtain = PrivacyScreen.windowIDs()
        let (display, excluded) = try await ShareableContentCache.shared.display(id: displayID, excluding: curtain)

        let filter = SCContentFilter(display: display, excludingWindows: excluded)
        let config = SCStreamConfiguration()
        // SCDisplay.width/height are in points; multiply by backing scale for pixels.
        let scale = NSScreen.screens.first(where: { ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? CGDirectDisplayID) == display.displayID })?.backingScaleFactor
            ?? NSScreen.main?.backingScaleFactor ?? 2.0
        var targetW = max(1, Int(Double(display.width) * scale))
        var targetH = max(1, Int(Double(display.height) * scale))
        if let cap = maxWidth, cap > 0, targetW > cap {
            let ratio = Double(cap) / Double(targetW)
            targetW = cap
            targetH = max(1, Int(Double(targetH) * ratio))
        }
        // Fast path: reuse a persistent SCStream frame buffer for live screen
        // polling (~1-3 ms vs 100-250 ms per-frame SCScreenshotManager stream
        // setup/teardown). Auto-tears down after 6s idle; disable with
        // ALMA_CU_NO_LIVE_STREAM=1.
        config.width = targetW
        config.height = targetH
        config.showsCursor = showsCursor
        config.capturesAudio = false
        config.minimumFrameInterval = CMTime(value: 1, timescale: 60)

        let id = display.displayID
        // The main display's stream shows it: one found wrong while it was
        // beside the main one (the phone's new display) streams again once
        // it is the main one.
        if ProcessInfo.processInfo.environment["ALMA_CU_NO_LIVE_STREAM"] != "1", id == CGMainDisplayID() || !StreamTruth.shared.broken(id) {
            if let liveImg = await LiveDisplayStream.shared.grab(
                display: display, excluding: excluded, width: targetW, height: targetH, showsCursor: showsCursor
            ) {
                // A stream of a display other than the main one may show
                // the main one's picture instead (StreamTruth): held
                // against a still before its frames are trusted.
                if id == CGMainDisplayID() || StreamTruth.shared.trusted(id) {
                    return try finishJPEG(liveImg, outputPath: outputPath, quality: quality, showsCursor: showsCursor, inline: inline)
                }
                if #available(macOS 14.0, *),
                   let still = try? await SCKWatch.shared.track("display capture", {
                       try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
                   }) {
                    let diff = StreamTruth.difference(liveImg, still)
                    let right = diff <= StreamTruth.limit
                    StreamTruth.shared.record(id, right: right)
                    if !right {
                        FileHandle.standardError.write(Data("[alma-cu] display \(id): its stream shows another display (differs from a still by \(diff)): stills instead\n".utf8))
                    }
                    return try finishJPEG(right ? liveImg : still, outputPath: outputPath, quality: quality, showsCursor: showsCursor, inline: inline)
                }
                return try finishJPEG(liveImg, outputPath: outputPath, quality: quality, showsCursor: showsCursor, inline: inline)
            }
        }

        let image: CGImage
        do {
            if #available(macOS 14.0, *) {
                image = try await SCKWatch.shared.track("display capture") { try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config) }
            } else {
                image = try await captureImageFallback(filter: filter, config: config)
            }
        } catch {
            // A cached SCDisplay can go stale (display unplugged, permission
            // revoked); drop it so the next capture enumerates afresh.
            await ShareableContentCache.shared.invalidate()
            throw error
        }

        return try finishJPEG(image, outputPath: outputPath, quality: quality, showsCursor: showsCursor, inline: inline)
    }

/// Whether a display's stream shows that display. On some Macs a continuous
/// capture (SCStream) of a virtual display hands the main display's picture,
/// letterboxed into the virtual one's shape, while a still of it
/// (SCScreenshotManager) is right: seen on a Mac whose only screen is a
/// remote-desktop tool's virtual display, where Fit to phone screen showed
/// the Mac's landscape screen with black bars instead of the phone-shaped
/// display made for it. A display other than the main one has its first
/// stream frame held against a still; one whose stream differs gets stills.
final class StreamTruth: @unchecked Sendable {
    static let shared = StreamTruth()
    /// Mean difference per colour channel (of 255) above which the stream
    /// shows something else: the same screen read twice differs by a few, a
    /// different one by tens.
    static let limit = 32
    /// How long a stream found right is trusted before it is checked again.
    static let trustFor: TimeInterval = 30

    private let lock = NSLock()
    private var verdicts: [CGDirectDisplayID: (right: Bool, at: Date)] = [:]

    func broken(_ id: CGDirectDisplayID) -> Bool {
        lock.withLock { verdicts[id].map { !$0.right } ?? false }
    }

    func trusted(_ id: CGDirectDisplayID) -> Bool {
        lock.withLock {
            guard let v = verdicts[id] else { return false }
            return v.right && Date().timeIntervalSince(v.at) < Self.trustFor
        }
    }

    func record(_ id: CGDirectDisplayID, right: Bool) {
        lock.withLock { verdicts[id] = (right, Date()) }
    }

    /// The mean difference per colour channel of two pictures, each drawn
    /// at 16 cells across (its shape kept) and averaged down from 16 times
    /// that, so one pixel of the screen doesn't stand for a whole cell.
    static func difference(_ a: CGImage, _ b: CGImage) -> Int {
        let cols = 16, fine = 16
        let rows = min(max(Int(Double(cols) * Double(a.height) / Double(max(a.width, 1)) + 0.5), 4), 64)
        guard let pa = cells(a, cols: cols, rows: rows, fine: fine),
              let pb = cells(b, cols: cols, rows: rows, fine: fine) else { return 0 }
        var sum = 0
        for i in stride(from: 0, to: pa.count, by: 4) {
            for c in 0..<3 { sum += abs(Int(pa[i + c]) - Int(pb[i + c])) }
        }
        return sum / max(pa.count / 4 * 3, 1)
    }

    private static func cells(_ img: CGImage, cols: Int, rows: Int, fine: Int) -> [UInt8]? {
        let fw = cols * fine, fh = rows * fine
        var px = [UInt8](repeating: 0, count: fw * fh * 4)
        let drawn: Bool = px.withUnsafeMutableBytes { buf in
            guard let ctx = CGContext(
                data: buf.baseAddress, width: fw, height: fh, bitsPerComponent: 8, bytesPerRow: fw * 4,
                space: CGColorSpace(name: CGColorSpace.sRGB)!,
                bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
            ) else { return false }
            ctx.interpolationQuality = .high
            ctx.draw(img, in: CGRect(x: 0, y: 0, width: fw, height: fh))
            return true
        }
        guard drawn else { return nil }
        var out = [UInt8](repeating: 0, count: cols * rows * 4)
        for y in 0..<rows {
            for x in 0..<cols {
                var s = [0, 0, 0, 0]
                for j in 0..<fine {
                    let row = ((y * fine + j) * fw + x * fine) * 4
                    for i in 0..<fine {
                        for c in 0..<4 { s[c] += Int(px[row + i * 4 + c]) }
                    }
                }
                for c in 0..<4 { out[(y * cols + x) * 4 + c] = UInt8(s[c] / (fine * fine)) }
            }
        }
        return out
    }
}

/// Persistent single-display `SCStream` frame grabber for continuous remote
/// screen streaming (`shot_display`). Avoids creating and tearing down a full
/// `SCStream` inside `SCScreenshotManager` on every frame (100-250 ms WindowServer
/// CPU per frame -> ~1-3 ms grab from the live ring buffer). Stops itself after
/// 6 seconds without a grab so idle Macs pay zero WindowServer overhead.
private final class LiveDisplayStream: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    static let shared = LiveDisplayStream()

    private struct Key: Equatable {
        let displayID: CGDirectDisplayID
        let width: Int
        let height: Int
        let showsCursor: Bool
        /// The privacy screen's windows left out: a change is a new
        /// stream, so no picture from before it is handed out.
        let excluded: [CGWindowID]
        /// Where the display is, and whether it is the main one: a stream
        /// made before the display moved goes on showing where it was, a
        /// white picture with only the cursor on it (the phone's display
        /// on a Mac with no screen of its own, once its old one is gone).
        let frame: CGRect
        let main: Bool
    }

    private let lock = NSLock()
    private let sampleQueue = DispatchQueue(label: "com.yetone.alma.cu.livedisplay", qos: .userInitiated)
    private var activeKey: Key?
    private var stream: SCStream?
    /// The stream being started (its first frames come before it is
    /// `stream`); an older one's late frames are dropped.
    private var pending: SCStream?
    private var latestImage: CGImage?
    private var lastGrabAt: Date = .distantPast
    private var idleWork: DispatchWorkItem?
    private var starting = false
    private var waiters: [CheckedContinuation<CGImage?, Never>] = []

    private static let idleTimeout: TimeInterval = 6.0

    private enum GrabAction {
        case hit(CGImage)
        case wait
        case start(SCStream?)
    }

    private func beginGrab(_ key: Key) -> GrabAction {
        lock.withLock {
            lastGrabAt = Date()
            scheduleIdleLocked()
            if activeKey == key, stream != nil {
                if let img = latestImage { return .hit(img) }
                if starting { return .wait }
            }
            let old = stream
            stream = nil
            latestImage = nil
            activeKey = key
            pending = nil
            starting = true
            return .start(old)
        }
    }

    private func finishStart(_ key: Key, stream s: SCStream) -> (accepted: Bool, already: CGImage?) {
        lock.withLock {
            guard activeKey == key else { return (false, nil) }
            stream = s
            pending = nil
            starting = false
            return (true, latestImage)
        }
    }

    private func failStart(_ key: Key) -> [CheckedContinuation<CGImage?, Never>] {
        lock.withLock {
            if activeKey == key {
                activeKey = nil
                stream = nil
                pending = nil
                starting = false
            }
            let pending = waiters
            waiters.removeAll()
            return pending
        }
    }

    func grab(display: SCDisplay, excluding excluded: [SCWindow] = [], width: Int, height: Int, showsCursor: Bool) async -> CGImage? {
        let key = Key(displayID: display.displayID, width: width, height: height, showsCursor: showsCursor,
                      excluded: excluded.map(\.windowID).sorted(),
                      frame: CGDisplayBounds(display.displayID), main: display.displayID == CGMainDisplayID())
        switch beginGrab(key) {
        case .hit(let img):
            return img
        case .wait:
            return await waitForFirstFrame(timeoutNs: 220_000_000)
        case .start(let old):
            if let old {
                try? await old.stopCapture()
            }
            let filter = SCContentFilter(display: display, excludingWindows: excluded)
            let cfg = SCStreamConfiguration()
            cfg.width = width
            cfg.height = height
            cfg.showsCursor = showsCursor
            cfg.capturesAudio = false
            cfg.pixelFormat = kCVPixelFormatType_32BGRA
            cfg.queueDepth = 2
            cfg.minimumFrameInterval = CMTime(value: 1, timescale: 30)
            let s = SCStream(filter: filter, configuration: cfg, delegate: self)
            let current = lock.withLock { () -> Bool in
                guard activeKey == key else { return false }
                pending = s
                return true
            }
            if !current { return nil }
            do {
                try s.addStreamOutput(self, type: .screen, sampleHandlerQueue: sampleQueue)
                try await s.startCapture()
                let res = finishStart(key, stream: s)
                if !res.accepted {
                    try? await s.stopCapture()
                    return nil
                }
                if let already = res.already { return already }
                return await waitForFirstFrame(timeoutNs: 220_000_000)
            } catch {
                for w in failStart(key) { w.resume(returning: nil) }
                return nil
            }
        }
    }

    private func waitForFirstFrame(timeoutNs: UInt64) async -> CGImage? {
        await withCheckedContinuation { cont in
            let immediate: CGImage? = lock.withLock {
                if let img = latestImage { return img }
                waiters.append(cont)
                return nil
            }
            if let immediate {
                cont.resume(returning: immediate)
                return
            }
            sampleQueue.asyncAfter(deadline: .now() + .nanoseconds(Int(timeoutNs))) { [weak self] in
                guard let self else { return }
                let (pending, img) = self.lock.withLock { () -> ([CheckedContinuation<CGImage?, Never>], CGImage?) in
                    let p = self.waiters
                    self.waiters.removeAll()
                    return (p, self.latestImage)
                }
                for w in pending { w.resume(returning: img) }
            }
        }
    }

    private func scheduleIdleLocked() {
        idleWork?.cancel()
        let work = DispatchWorkItem { [weak self] in
            self?.stopIfIdle()
        }
        idleWork = work
        sampleQueue.asyncAfter(deadline: .now() + Self.idleTimeout, execute: work)
    }

    private func stopIfIdle() {
        lock.lock()
        guard let s = stream, Date().timeIntervalSince(lastGrabAt) >= Self.idleTimeout - 0.1 else {
            lock.unlock()
            return
        }
        stream = nil
        pending = nil
        activeKey = nil
        latestImage = nil
        starting = false
        lock.unlock()
        Task { try? await s.stopCapture() }
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, CMSampleBufferIsValid(sampleBuffer) else { return }
        if let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
           let statusRaw = attachments.first?[.status] as? Int,
           let status = SCFrameStatus(rawValue: statusRaw),
           status != .complete {
            return
        }
        guard let pb = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        guard let img = Self.cgImage(from: pb) else { return }
        lock.lock()
        guard self.stream === stream || (self.starting && self.pending === stream) else {
            lock.unlock()
            return
        }
        latestImage = img
        let pending = waiters
        waiters.removeAll()
        lock.unlock()
        for w in pending { w.resume(returning: img) }
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        lock.lock()
        if self.stream === stream {
            self.stream = nil
            self.activeKey = nil
            self.latestImage = nil
            self.starting = false
        }
        let pending = waiters
        waiters.removeAll()
        lock.unlock()
        for w in pending { w.resume(returning: nil) }
    }

    private static func cgImage(from pixelBuffer: CVPixelBuffer) -> CGImage? {
        CVPixelBufferLockBaseAddress(pixelBuffer, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(pixelBuffer, .readOnly) }
        guard let base = CVPixelBufferGetBaseAddress(pixelBuffer) else { return nil }
        let w = CVPixelBufferGetWidth(pixelBuffer)
        let h = CVPixelBufferGetHeight(pixelBuffer)
        let bpr = CVPixelBufferGetBytesPerRow(pixelBuffer)
        guard w > 0, h > 0 else { return nil }
        let bitmapInfo = CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.premultipliedFirst.rawValue
        guard let ctx = CGContext(
            data: base,
            width: w,
            height: h,
            bitsPerComponent: 8,
            bytesPerRow: bpr,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: bitmapInfo
        ) else { return nil }
        return ctx.makeImage()
    }
}

    @available(macOS, deprecated: 14.0, message: "Use SCScreenshotManager.captureImage")
    private static func captureImageFallback(filter: SCContentFilter, config: SCStreamConfiguration) async throws -> CGImage {
        // Pre-14 fallback: spin up a one-shot stream, grab a single frame.
        // (Kept minimal — a v1 nicety for users on Sonoma betas.)
        throw CUError.internalError("SCScreenshotManager requires macOS 14+. Please update macOS.")
    }

    /// Encodes a CGImage directly to JPEG bytes via ImageIO (thread-safe, avoids
    /// NSBitmapImageRep's AppKit pixel copy).
    static func encodeJPEGData(_ image: CGImage, quality: Double = 0.85) throws -> Data {
        let clamped = max(0.1, min(1.0, quality))
        let buf = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(buf as CFMutableData, UTType.jpeg.identifier as CFString, 1, nil) else {
            throw CUError.internalError("Failed to create JPEG destination.")
        }
        CGImageDestinationAddImage(dest, image, [kCGImageDestinationLossyCompressionQuality: clamped] as CFDictionary)
        guard CGImageDestinationFinalize(dest) else {
            throw CUError.internalError("Failed to encode JPEG.")
        }
        return buf as Data
    }

    static func finishJPEG(_ image: CGImage, outputPath: String, quality: Double = 0.85, showsCursor: Bool? = nil, inline: Bool = false) throws -> Result {
        let data = try encodeJPEGData(image, quality: quality)
        if inline && ProcessInfo.processInfo.environment["ALMA_CU_NO_INLINE_SHOT"] != "1" {
            return Result(path: outputPath, width: image.width, height: image.height, showsCursor: showsCursor, jpegData: data)
        }
        let url = URL(fileURLWithPath: outputPath)
        try? FileManager.default.createDirectory(
            at: url.deletingLastPathComponent(), withIntermediateDirectories: true
        )
        try data.write(to: url, options: .atomic)
        return Result(path: outputPath, width: image.width, height: image.height, showsCursor: showsCursor)
    }

    static func writeJPEG(_ image: CGImage, to path: String, quality: Double = 0.85) throws {
        _ = try finishJPEG(image, outputPath: path, quality: quality, inline: false)
    }
}
