// The phone's window onto the Mac's in-app browser. `/ws/iab/<threadId>`
// streams the sidebar browser's screencast as JPEG frames and takes taps,
// scrolls and typing back; this model keeps the latest decoded frame and
// the page's address, and speaks the socket's small JSON protocol.
//
// Frames are decoded off the main thread one at a time. A frame that lands
// while another is decoding replaces the one waiting, never queues behind
// it, so a slow link shows a late picture rather than a growing backlog.
//
// Once the socket is bound the model asks the Mac for a WebRTC upgrade: the
// same picture then arrives as an H.264 video track (BrowserRTC) and input
// goes out on its data channel, with the JPEG path kept warm underneath so
// a failed or dropped peer connection just falls back to it.

import Foundation
import Observation
import UIKit
import WebRTC

@MainActor @Observable
final class BrowserLiveModel {
    private unowned let app: AppModel

    /// The most recent frame, ready to draw. The Browser tab draws it
    /// through `canvas` instead of reading it (it changes many times a
    /// second); `hasFrame` is what views that only need to know watch.
    private(set) var frame: UIImage?
    private(set) var hasFrame = false
    /// CSS-pixel size of the page viewport the frame covers.
    private(set) var frameSize: CGSize = .zero
    /// The page moving under the finger ahead of the computer's frames
    /// (the Remote Browser; see BrowserPageScroll).
    @ObservationIgnored let pageScroll = BrowserPageScroll()
    /// The Browser tab's picture of the page, set while it is on screen.
    @ObservationIgnored weak var canvas: BrowserFrameCanvas? {
        didSet { canvas?.show(frame, size: frameSize, edges: frameEdges) }
    }
    @ObservationIgnored private var frameEdges: (top: UIColor, bottom: UIColor)?
    private(set) var url: String = ""
    private(set) var title: String = ""
    private(set) var loading = false
    /// The Mac has a browser tab bound for this thread's workspace.
    private(set) var bound = false
    /// The socket is open (frames can arrive).
    private(set) var connected = false
    private(set) var lastError: String?

    /// The sidebar's tab strip on the Mac; the page shown is always the
    /// active tab's. Empty until the Mac publishes one (no sidebar browser).
    private(set) var tabs: [BrowserTabInfo] = []
    private(set) var activeTabId = ""
    var activeTab: BrowserTabInfo? { tabs.first { $0.id == activeTabId } }
    /// The active tab exists but has no page yet (a fresh "+" tab).
    var activeTabIsBlank: Bool { activeTab.map { $0.url.isEmpty } ?? false }

    /// The WebRTC video track carrying the page, once the peer connection is
    /// up; the view draws it instead of `frame` after the first video frame.
    private(set) var videoTrack: RTCVideoTrack?
    /// RTCPeerConnection state as reported by either side ("idle" before any attempt).
    private(set) var rtcState = "idle"
    /// The view has drawn at least one video frame, so the JPEG can go.
    var videoReady = false
    /// Bumped with each page the Mac turns to (status): the view makes its
    /// video surface again, since a display layer keeps showing the last
    /// frame it got, the page before's, until the new page's video moves
    /// (Discord: EC — a new tab still showed the last tab's page).
    private(set) var videoEpoch = 0
    var rtcActive: Bool { rtcState == "connected" && videoTrack != nil && videoReady }
    /// After the Mac turns to a page, video waits for that page's first
    /// JPEG: frames already on their way were the page before's (the
    /// Mac's encoder kept refining its last picture), and the new surface
    /// took the first of them for the new page (Discord: EC).
    @ObservationIgnored private var awaitingStill = false
    @ObservationIgnored private var stillWait: Task<Void, Never>?

    /// The video surface drew its first frame.
    func videoDrew() {
        guard !awaitingStill else { return }
        videoReady = true
    }

    /// The new page's still is in (or never came, from a Mac that sends
    /// none while video is up): video made from here on is that page's,
    /// on a surface made again so its first frame counts.
    private func stillArrived() {
        guard awaitingStill else { return }
        awaitingStill = false
        stillWait?.cancel()
        stillWait = nil
        videoEpoch += 1
        videoReady = false
    }

    @ObservationIgnored private var rtc: BrowserRTC?
    @ObservationIgnored private var rtcAttempts = 0
    @ObservationIgnored private var rtcRetry: Task<Void, Never>?
    @ObservationIgnored private var socket: (any BackendSocket)?
    @ObservationIgnored private var socketLoop: Task<Void, Never>?
    @ObservationIgnored private var connectedFor: String?
    /// Views showing the page right now; the socket lives while any does.
    @ObservationIgnored private var holders = 0
    @ObservationIgnored private var releaseTimer: Task<Void, Never>?
    @ObservationIgnored private var decoding = false
    @ObservationIgnored private var pendingFrame: PendingFrame?
    private struct PendingFrame {
        let base64: String
        let size: CGSize
        let scrolled: Int?
        let sy: CGFloat?
        /// `frameEpoch` when it came in.
        var epoch = 0
    }
    /// Bumped whenever the Mac says which page is watched (status): a frame
    /// of the page before, still being decoded, is dropped instead of
    /// landing under the new tab's address (Discord: EC).
    @ObservationIgnored private var frameEpoch = 0
    @ObservationIgnored private var scrollRemainder = CGVector(dx: 0, dy: 0)

    init(app: AppModel) {
        self.app = app
        pageScroll.onChange = { [weak self] in
            guard let self else { return }
            canvas?.move(to: pageScroll.offset)
        }
    }

    var host: String {
        guard let u = URL(string: url), let h = u.host else { return url }
        return h.hasPrefix("www.") ? String(h.dropFirst(4)) : h
    }

    // MARK: - Socket

    /// A view is showing the page: open the socket if it isn't. The Browser
    /// tab and the floating thumbnail share one connection, counted here,
    /// so handing the page from one to the other never drops it.
    func retain(threadId: String) { retain(path: Self.path(threadId: threadId)) }

    /// The same for any socket speaking this wire: a workspace's sidebar
    /// browser (`/ws/iab/<thread>`) or a tab of the computer's own Chrome
    /// (`/ws/chrome?tab=<id>`, the Remote Browser).
    func retain(path: String) {
        holders += 1
        releaseTimer?.cancel()
        releaseTimer = nil
        connect(path: path)
    }

    static func path(threadId: String) -> String { "/ws/iab/\(threadId)" }

    /// A view stopped showing the page. The socket closes a moment later
    /// if nothing else holds it — long enough for the thumbnail to hand
    /// over to the tab (whose appear can land after the other's disappear).
    func release() {
        holders = max(0, holders - 1)
        guard holders == 0 else { return }
        releaseTimer?.cancel()
        releaseTimer = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(600))
            guard let self, !Task.isCancelled, holders == 0 else { return }
            disconnect()
        }
    }

    func connect(threadId: String) { connect(path: Self.path(threadId: threadId)) }

    func connect(path: String) {
        guard connectedFor != path, let backend = app.api?.backend else { return }
        disconnect()
        connectedFor = path
        lastError = nil
        pageScroll.reset()
        socketLoop = Task { [weak self] in
            // The Mac restarting (or the relay hiccupping) drops the socket;
            // while the tab is open, keep coming back so the page reappears
            // on its own instead of leaving a stale frame behind.
            var attempt = 0
            while !Task.isCancelled {
                guard let self else { return }
                do {
                    let s = try await backend.socket(path: path)
                    socket = s
                    pageScroll.reset()
                    connected = true
                    lastError = nil
                    attempt = 0
                    sendViewSize()
                    if let a = pendingAddress {
                        pendingAddress = nil
                        navigate(a)
                    }
                    for await m in s.messages {
                        guard case .text(let text) = m, let json = JSONValue.parse(text) else { continue }
                        handle(json)
                    }
                } catch {
                    lastError = error.localizedDescription
                }
                guard connectedFor == path, !Task.isCancelled else { return }
                connected = false
                bound = false
                tabs = []
                stopRTC(state: "closed")
                rtcAttempts = 0
                attempt += 1
                let delay = min(8.0, 1.0 * pow(1.6, Double(attempt - 1)))
                try? await Task.sleep(for: .seconds(delay))
            }
        }
    }

    func disconnect() {
        socketLoop?.cancel()
        socketLoop = nil
        stopRTC(state: "closed")
        rtcAttempts = 0
        if let s = socket { Task { await s.close() } }
        socket = nil
        connectedFor = nil
        connected = false
        tabs = []
    }

    #if DEBUG
    /// A stand-in page for headless runs: the hidden Mac instance never
    /// paints, so no screencast frame ever arrives and the touch surface
    /// (which only exists over a frame) could not be exercised.
    private func seedFakeFrame() {
        let size = CGSize(width: 1024, height: 768)
        let image = UIGraphicsImageRenderer(size: size).image { ctx in
            UIColor.systemBackground.setFill()
            ctx.fill(CGRect(origin: .zero, size: size))
            UIColor.secondaryLabel.setStroke()
            for y in stride(from: 40, to: Int(size.height), by: 80) {
                ctx.cgContext.move(to: CGPoint(x: 40, y: y))
                ctx.cgContext.addLine(to: CGPoint(x: size.width - 40, y: CGFloat(y)))
                ctx.cgContext.strokePath()
            }
        }
        setFrame(image, size: size)
    }
    #else
    private func seedFakeFrame() {}
    #endif

    private func handle(_ json: JSONValue) {
        switch json["type"]?.string {
        case "status":
            frameEpoch += 1
            pendingFrame = nil
            videoEpoch += 1
            videoReady = false
            bound = json["bound"]?.bool ?? false
            // The page before's picture goes too; the Mac sends the new
            // page's first one as a JPEG (k3_iablive.go still).
            if bound { setFrame(nil, size: frameSize) }
            if let u = json["url"]?.string { url = u }
            if let t = json["title"]?.string { title = t }
            loading = json["loading"]?.bool ?? false
            if let e = json["error"]?.string { lastError = e }
            if !bound { setFrame(nil, size: .zero) }
            stillWait?.cancel()
            awaitingStill = bound
            stillWait = bound ? Task { [weak self] in
                try? await Task.sleep(for: .seconds(2))
                guard !Task.isCancelled else { return }
                self?.stillArrived()
            } : nil
            if bound { requestRTC() }
            if bound, frame == nil, DevFlags.browserFakeFrame { seedFakeFrame() }
            noteVisit()
        case "page":
            if let u = json["url"]?.string { url = u }
            if let t = json["title"]?.string { title = t }
            loading = json["loading"]?.bool ?? false
            noteVisit()
        case "frame":
            // Taken in: the next one can come (ack=1; an older computer ignores it).
            if connectedFor?.hasPrefix("/ws/chrome") == true, let seq = json["seq"]?.double, seq > 0 { sendOnSocket(["type": "frame_ack", "seq": .number(seq)]) }
            guard let b64 = json["data"]?.string, !b64.isEmpty else { return }
            let size = CGSize(width: json["width"]?.double ?? 0, height: json["height"]?.double ?? 0)
            if !bound {
                bound = true
                requestRTC()
            }
            enqueue(PendingFrame(base64: b64, size: size, scrolled: json["scrolled"]?.double.map { Int($0) }, sy: json["sy"]?.double.map { CGFloat($0) }))
        case "scrolled":
            if let id = json["id"]?.double { pageScroll.scrolled(Int(id)) }
        case "extent":
            if let m = json["maxY"]?.double { pageScroll.extent(maxY: CGFloat(m)) }
        case "tabs":
            tabs = (json["tabs"]?.array ?? []).compactMap(BrowserTabInfo.init)
            let previousActive = activeTabId
            activeTabId = json["activeId"]?.string ?? ""
            // Switching tabs: the address bar follows the tab at once (a blank
            // "+" tab has nothing bound, so no status/page message would).
            if activeTabId != previousActive, let t = activeTab {
                url = t.url
                title = t.title
                loading = t.loading
            }
        case "viewport":
            let size = CGSize(width: json["width"]?.double ?? 0, height: json["height"]?.double ?? 0)
            if size.width > 0, size.height > 0, size != frameSize { frameSize = size }
        case "rtc_offer":
            guard let sdp = json["sdp"]?.string, let rtc else { return }
            rtc.accept(offer: sdp, iceServers: json["iceServers"], relayOnly: DevFlags.rtcRelayOnly)
        case "rtc_ice":
            if let c = json["candidate"] { rtc?.add(ice: c) }
        case "rtc":
            // The Mac's view of the peer connection; a failure on its side
            // ends the attempt even if ours still looks alive.
            let state = json["state"]?.string ?? ""
            if state == "failed" || state == "closed" || state == "unavailable" { stopRTC(state: state) }
        case "error":
            lastError = json["message"]?.string
        default:
            break
        }
    }

    // MARK: - WebRTC upgrade

    private func requestRTC() {
        guard !DevFlags.rtcDisabled, rtc == nil, rtcRetry == nil, connected, socket != nil else { return }
        // Only Biny's own browser has a video track to offer; Chrome's tab
        // streams its screencast frames and nothing else.
        guard connectedFor?.hasPrefix("/ws/iab/") == true else { return }
        // Three tries per socket: a network that cannot carry WebRTC keeps
        // the JPEGs instead of renegotiating forever.
        guard rtcAttempts < 3 else { return }
        rtcAttempts += 1
        videoReady = false
        rtcState = "connecting"
        let peer = BrowserRTC { [weak self] event in
            guard let self else { return }
            switch event {
            case .answer(let sdp):
                sendOnSocket(["type": "rtc_answer", "sdp": .string(sdp)])
            case .ice(let c):
                sendOnSocket(["type": "rtc_ice", "candidate": c])
            case .state(let state):
                NSLog("[BrowserLive] rtc %@", state)
                rtcState = state
                if state == "failed" || state == "closed" {
                    stopRTC(state: state)
                    scheduleRTCRetry()
                }
            case .track(let t):
                videoTrack = t
            case .audio:
                break
            case .inputChannelOpen:
                break
            }
        }
        rtc = peer
        sendOnSocket(["type": "rtc_start", "relayOnly": .bool(DevFlags.rtcRelayOnly)])
    }

    private func scheduleRTCRetry() {
        guard rtcRetry == nil, rtcAttempts < 3 else { return }
        rtcRetry = Task { [weak self] in
            try? await Task.sleep(for: .seconds(6 * Double(self?.rtcAttempts ?? 1)))
            guard let self, !Task.isCancelled else { return }
            rtcRetry = nil
            if bound { requestRTC() }
        }
    }

    private func stopRTC(state: String) {
        rtcRetry?.cancel()
        rtcRetry = nil
        let had = rtc != nil
        rtc?.close()
        rtc = nil
        videoTrack = nil
        videoReady = false
        rtcState = had ? state : "idle"
        if had { sendOnSocket(["type": "rtc_stop"]) }
    }


    private func enqueue(_ f: PendingFrame) {
        // The newest replaces one waiting: it shows at least the scrolls that one did.
        var f = f
        f.epoch = frameEpoch
        pendingFrame = f
        guard !decoding else { return }
        decoding = true
        Task { await drainFrames() }
    }

    private func drainFrames() async {
        while let f = pendingFrame {
            pendingFrame = nil
            let b64 = f.base64
            let decoded = await Task.detached(priority: .userInitiated) { () -> (UIImage, (top: UIColor, bottom: UIColor)?)? in
                guard let data = Data(base64Encoded: b64), let img = UIImage(data: data) else { return nil }
                let ready = img.preparingForDisplay() ?? img
                return (ready, FrameEdges.of(ready))
            }.value
            if let (image, edges) = decoded, f.epoch == frameEpoch {
                frameEdges = edges
                setFrame(image, size: f.size.width > 0 && f.size.height > 0 ? f.size : image.size)
                pageScroll.frameShown(scrolled: f.scrolled, sy: f.sy)
                stillArrived()
            }
        }
        decoding = false
    }

    /// The frame on screen: to the canvas directly, and to observers only
    /// when what they watch changed.
    private func setFrame(_ image: UIImage?, size: CGSize) {
        frame = image
        if hasFrame != (image != nil) { hasFrame = image != nil }
        if frameSize != size { frameSize = size }
        pageScroll.viewHeight = size.height
        canvas?.show(image, size: size, edges: frameEdges)
    }

    // MARK: - Input (page coordinates in CSS pixels)

    /// Input rides the data channel when the peer connection is up (no relay
    /// hop, no head-of-line wait behind a frame); the socket otherwise.
    private func send(_ msg: JSONValue) {
        if let rtc, rtcState == "connected", rtc.send(msg) { return }
        sendOnSocket(msg)
    }

    private func sendOnSocket(_ msg: JSONValue) {
        guard let socket else { return }
        Task { try? await socket.send(text: msg.text) }
    }

    /// The room the page has on this phone, in points: the computer's
    /// Chrome lays the tab out at that size (a phone-shaped page that fills
    /// the screen, not the desktop window's wide strip). Only /ws/chrome
    /// takes it; the Mac's own sidebar browser keeps its size.
    @ObservationIgnored private var viewSize: CGSize?

    func setViewSize(_ size: CGSize) {
        let s = CGSize(width: size.width.rounded(), height: size.height.rounded())
        guard s.width >= 240, s.height >= 240, s != viewSize else { return }
        viewSize = s
        sendViewSize()
    }

    private func sendViewSize() {
        guard let viewSize else { return }
        // 2×: sharp on a phone, and frames half the size of 3×'s.
        sendOnSocket(["type": "view_size", "width": .number(viewSize.width), "height": .number(viewSize.height), "scale": .number(2)])
    }

    func tap(at p: CGPoint) {
        send(["type": "tap", "x": .number(p.x.rounded()), "y": .number(p.y.rounded())])
    }

    func doubleTap(at p: CGPoint) {
        send(["type": "double_tap", "x": .number(p.x.rounded()), "y": .number(p.y.rounded())])
    }

    /// A finger dragging the page by (dx, dy) CSS px scrolls it the other way.
    func scroll(at p: CGPoint, by d: CGVector) {
        scrollRemainder.dx += d.dx
        scrollRemainder.dy += d.dy
        let dx = scrollRemainder.dx.rounded(.towardZero)
        let dy = scrollRemainder.dy.rounded(.towardZero)
        guard dx != 0 || dy != 0 else { return }
        scrollRemainder.dx -= dx
        scrollRemainder.dy -= dy
        // Numbered, so the page can move here before the computer's frame
        // shows it (the computer says which of them each frame shows).
        let id = pageScroll.send(dy: dy)
        send(["type": "scroll", "x": .number(p.x.rounded()), "y": .number(p.y.rounded()), "dx": .number(dx), "dy": .number(dy), "id": .number(Double(id))])
    }

    func type(_ text: String) {
        guard !text.isEmpty else { return }
        send(["type": "text", "text": .string(text)])
    }

    func key(_ name: String) {
        send(["type": "key", "key": .string(name)])
    }

    /// The page shown, into the recent pages (BrowserHistory), unless it is
    /// the agent's tab.
    private func noteVisit() {
        guard bound, activeTab?.agent != true else { return }
        BrowserHistory.shared.note(url: url, title: title)
    }

    func navigate(_ address: String) {
        let a = address.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !a.isEmpty else { return }
        lastError = nil
        loading = true
        // Typed before the socket is up (the tab just opened, or the link is
        // coming back): go as soon as it connects instead of dropping it.
        guard socket != nil else {
            pendingAddress = a
            return
        }
        send(["type": "navigate", "url": .string(a)])
    }

    /// An address to open from elsewhere on the phone (a workspace page from
    /// Files): sent now if the socket is up, else as soon as it connects,
    /// since the Browser tab that opens the socket appears with it.
    @ObservationIgnored private var pendingAddress: String?

    func open(_ address: String) {
        guard socket == nil else { return navigate(address) }
        pendingAddress = address
        lastError = nil
        loading = true
    }

    // MARK: - Tabs (applied by the Mac's tab store; the strip comes back)

    func viewTab(_ id: String) {
        guard id != activeTabId else { return }
        send(["type": "tab", "action": "view", "id": .string(id)])
    }

    func closeTab(_ id: String) {
        send(["type": "tab", "action": "close", "id": .string(id)])
    }

    func newTab(url: String? = nil) {
        var msg: JSONValue = ["type": "tab", "action": "new"]
        if let url, !url.isEmpty, case .object(var o) = msg {
            o["url"] = .string(url)
            msg = .object(o)
        }
        send(msg)
    }

    func back() { send(["type": "back"]) }
    func forward() { send(["type": "forward"]) }
    func reload() { send(["type": "reload"]) }
}

struct BrowserTabInfo: Identifiable, Equatable {
    let id: String
    let url: String
    let title: String
    let loading: Bool
    let pinned: Bool
    /// The agent's own tab (the one `biny iab` drives).
    let agent: Bool

    init?(_ j: JSONValue) {
        guard let id = j["id"]?.string else { return nil }
        self.id = id
        url = j["url"]?.string ?? ""
        title = j["title"]?.string ?? ""
        loading = j["loading"]?.bool ?? false
        pinned = j["pinned"]?.bool ?? false
        agent = j["agent"]?.bool ?? false
    }

    /// What the chip says: the page title, else its host, else "New Tab".
    var label: String {
        if !title.isEmpty { return title }
        guard !url.isEmpty else { return String(localized: "New Tab") }
        guard let u = URL(string: url), let h = u.host else { return url }
        return h.hasPrefix("www.") ? String(h.dropFirst(4)) : h
    }
}
