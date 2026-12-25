// The Browser tab of the workspace sheet: the Mac's sidebar browser, live.
// An address bar on top, the streamed page in the middle (tap and drag
// land on the real page), and a small keyboard bar at the bottom for
// typing into whatever field the last tap focused.

import SwiftUI
import UIKit
import WebRTC

struct BrowserLiveView: View {
    let live: BrowserLiveModel
    /// The thread's workspace, whose id can change under the view: a new
    /// chat opens on a draft id and its server row lands a moment later.
    private var ws: WorkspaceModel?
    private var fixedPath = ""
    /// The socket the page comes over (see BrowserLiveModel.retain(path:)).
    private var path: String { ws.map { BrowserLiveModel.path(threadId: $0.threadId) } ?? fixedPath }
    /// Whose browser this is, for the empty states.
    var chrome = false

    init(ws: WorkspaceModel) {
        live = ws.browser
        self.ws = ws
    }

    init(live: BrowserLiveModel, path: String, chrome: Bool) {
        self.live = live
        self.fixedPath = path
        self.chrome = chrome
    }

    @State private var address = ""
    @State private var editingAddress = false
    @State private var typed = ""
    @FocusState private var addressFocused: Bool
    /// Set by "+": focus the address bar when the new tab becomes active.
    @State private var focusOnNextTab = false
    @FocusState private var typingFocused: Bool
    /// The local magnification of the streamed page (see `page`).
    @State private var zoom = PageZoom()
    /// The room the page has below the bars, in points.
    @State private var pageRoom: CGSize = .zero
    @State private var roomReport: Task<Void, Never>?

    var body: some View {
        VStack(spacing: 0) {
            addressBar
            Divider().overlay(Theme.Surface.separator)
            if !live.tabs.isEmpty {
                WorkspaceTabStrip(
                    tabs: live.tabs.map { StripTab(id: $0.id, title: $0.label, symbol: $0.url.isEmpty ? "plus.square" : "globe", agent: $0.agent, busy: $0.loading) },
                    activeId: live.activeTabId,
                    onSelect: { live.viewTab($0) },
                    onClose: { live.closeTab($0) },
                    onAdd: {
                        live.newTab()
                        focusOnNextTab = true
                    }
                )
                Divider().overlay(Theme.Surface.separator)
            }
            ZStack(alignment: .top) {
                Theme.Surface.grouped.ignoresSafeArea()
                content
                if live.loading { SweepLine(color: Theme.accent).frame(height: 2) }
                if editingAddress { recentPages }
            }
            // The computer's Chrome lays the page out at this room's size,
            // so it fills the phone. Not while a keyboard is up: the room
            // it leaves is the page's for a moment, not a new page size.
            .onGeometryChange(for: CGSize.self) { $0.size } action: { size in
                pageRoom = size
                reportPageRoom()
            }
            .onChange(of: typingFocused) { _, _ in reportPageRoom() }
            .onChange(of: addressFocused) { _, _ in reportPageRoom() }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if live.bound { typingBar }
        }
        .onAppear { live.retain(path: path) }
        .onDisappear { live.release() }
        // Opened on a new chat's draft id, the socket reached a thread the
        // computer did not have yet; follow the chat to its real id.
        .onChange(of: path) { _, p in live.connect(path: p) }
        .onChange(of: live.url) { _, u in if !editingAddress { address = u } }
        // A tab switch replaces whatever was being typed: the field is the
        // new tab's address, even mid-edit.
        .onChange(of: live.activeTabId) { _, _ in
            address = live.url
            // The "+" tab is on screen: put the caret in the address bar once
            // the page area has settled (the unbound tab removes the typing
            // bar, and a focus set in the same pass as that removal is lost).
            guard focusOnNextTab else { return }
            focusOnNextTab = false
            Task { @MainActor in
                try? await Task.sleep(for: .milliseconds(250))
                addressFocused = true
            }
        }
    }

    /// A size settles before it is sent: a sheet growing or the phone
    /// turning passes through sizes no page should be laid out at.
    private func reportPageRoom() {
        guard chrome, !typingFocused, !addressFocused, pageRoom.width > 0 else { return }
        roomReport?.cancel()
        roomReport = Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(300))
            guard !Task.isCancelled, !typingFocused, !addressFocused else { return }
            live.setViewSize(pageRoom)
        }
    }

    // MARK: - Address bar

    private var addressBar: some View {
        HStack(spacing: 6) {
            Button { Haptics.selection(); live.back() } label: { Image(systemName: "chevron.left") }
                .buttonStyle(.navGlyph)
                .disabled(!live.bound)
            Button { Haptics.selection(); live.forward() } label: { Image(systemName: "chevron.right") }
                .buttonStyle(.navGlyph)
                .disabled(!live.bound)

            HStack(spacing: 6) {
                Image(systemName: live.url.hasPrefix("https://") ? "lock.fill" : "globe")
                    .font(.caption)
                    .foregroundStyle(Theme.Text.tertiary)
                TextField("Search or enter address", text: $address)
                    .font(.subheadline)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .keyboardType(.webSearch)
                    .submitLabel(.go)
                    .focused($addressFocused)
                    .onSubmit {
                        editingAddress = false
                        Haptics.impact(.light)
                        live.navigate(address)
                    }
                    .onChange(of: addressFocused) { _, focused in
                        editingAddress = focused
                        address = live.url
                    }
                if editingAddress, !address.isEmpty {
                    Button { address = "" } label: {
                        Image(systemName: "xmark.circle.fill").foregroundStyle(Theme.Text.tertiary)
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 12)
            .frame(height: 36)
            .background(Theme.Surface.composer, in: Capsule())
            .overlay {
                // The host, centred, while the field isn't being edited.
                if !editingAddress {
                    Text(live.url.isEmpty ? String(localized: "Search or enter address") : live.host)
                        .font(.subheadline)
                        .foregroundStyle(live.url.isEmpty ? Theme.Text.tertiary : Theme.Text.primary)
                        .lineLimit(1)
                        .padding(.horizontal, 28)
                        .frame(maxWidth: .infinity)
                        .background(Theme.Surface.composer, in: Capsule())
                        .contentShape(Capsule())
                        .onTapGesture { addressFocused = true }
                        .allowsHitTesting(true)
                }
            }

            Button {
                Haptics.selection()
                if live.loading { live.key("Escape") } else { live.reload() }
            } label: { Image(systemName: live.loading ? "xmark" : "arrow.clockwise") }
                .buttonStyle(.navGlyph)
                .disabled(!live.bound)
        }
        .padding(.horizontal, Theme.Spacing.gutter)
        .padding(.vertical, 8)
        .background(Theme.Surface.background)
    }

    // MARK: - Recent pages

    /// While the address is edited: the recent pages matching it (BrowserHistory).
    @ViewBuilder private var recentPages: some View {
        let rows = BrowserHistory.shared.matches(address, current: live.url)
        if !rows.isEmpty {
            List {
                ForEach(rows) { v in
                    Button {
                        Haptics.impact(.light)
                        editingAddress = false
                        addressFocused = false
                        address = v.url
                        live.navigate(v.url)
                    } label: {
                        HStack(spacing: 10) {
                            Image(systemName: "clock")
                                .font(.caption)
                                .foregroundStyle(Theme.Text.tertiary)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(v.title.isEmpty ? BrowserHistory.bare(v.url) : v.title)
                                    .font(.subheadline)
                                    .foregroundStyle(Theme.Text.primary)
                                    .lineLimit(1)
                                if !v.title.isEmpty {
                                    Text(BrowserHistory.bare(v.url))
                                        .font(.caption)
                                        .foregroundStyle(Theme.Text.tertiary)
                                        .lineLimit(1)
                                }
                            }
                        }
                    }
                    .accessibilityIdentifier("browser.recent.row")
                    .swipeActions {
                        Button(role: .destructive) { BrowserHistory.shared.forget(v.url) } label: {
                            Label("Remove", systemImage: "trash")
                        }
                    }
                }
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .background(Theme.Surface.background)
        }
    }

    // MARK: - Page

    @ViewBuilder private var content: some View {
        if !live.connected, let err = live.lastError, !live.hasFrame {
            ContentUnavailableView {
                Label("Couldn't reach the computer", systemImage: "wifi.exclamationmark")
            } description: { Text(err) } actions: {
                Button("Try Again") { live.connect(path: path) }
            }
        } else if !live.bound, live.activeTabIsBlank {
            ContentUnavailableView {
                Label("New Tab", systemImage: "plus.square")
            } description: {
                Text("Enter an address above to open it in this tab on your computer.")
            }
        } else if !live.bound, live.activeTab != nil {
            // The tab exists on the Mac but its page is still mounting.
            ProgressView()
        } else if !live.bound, chrome {
            ContentUnavailableView {
                Label("Tab closed", systemImage: "safari")
            } description: {
                Text(live.lastError ?? String(localized: "This tab is no longer open on the computer."))
            }
        } else if !live.bound {
            ContentUnavailableView {
                Label("Browser is closed", systemImage: "safari")
            } description: {
                Text("Enter an address above to open it in Biny's browser on your computer, or wait for Biny to browse.")
            }
        } else if live.hasFrame || live.videoTrack != nil {
            ScrollView([.vertical], showsIndicators: false) {
                page
            }
            .scrollDisabled(true)
        } else {
            ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    /// The page: the WebRTC video once it has drawn a frame, the last JPEG
    /// until then (and again whenever the peer connection goes away). A
    /// pinch magnifies it in place, the way Safari does, so small type is
    /// readable without asking the Mac to change anything: the box keeps
    /// the page's aspect ratio, the layers inside grow with the zoom and
    /// slide under it, and the box clips them.
    @ViewBuilder private var page: some View {
        let aspect = live.frameSize.width > 0 && live.frameSize.height > 0
            ? live.frameSize.width / live.frameSize.height
            : 4 / 3
        Color.clear
            .aspectRatio(aspect, contentMode: .fit)
            .frame(maxWidth: .infinity)
            .overlay {
                GeometryReader { geo in
                    ZStack(alignment: .topLeading) {
                        pageLayers
                            .frame(width: geo.size.width * zoom.scale, height: geo.size.height * zoom.scale)
                            .offset(x: zoom.offset.width, y: zoom.offset.height)
                        PageTouchSurface(size: geo.size, pageSize: live.frameSize, zoom: $zoom, momentum: true) { event in
                            switch event {
                            case .tap(let p):
                                Haptics.impact(.light)
                                live.tap(at: p)
                            case .scroll(let at, let by):
                                live.scroll(at: at, by: by)
                            default:
                                break
                            }
                        }
                    }
                    .onAppear { [size = geo.size] in seedZoom(size) }
                }
            }
            .clipped()
            .background(Theme.Surface.background)
            .transaction { $0.animation = nil }
    }

    /// The layers a zoom scales: the JPEG and the video, both filling the
    /// frame they are given (the frame already has the page's aspect). The
    /// JPEG is drawn by the model straight into a layer, frame after frame,
    /// and moved under the finger ahead of them (BrowserPageScroll).
    @ViewBuilder private var pageLayers: some View {
        ZStack {
            if live.hasFrame, !live.rtcActive {
                BrowserFrameSurface(live: live)
            }
            if let track = live.videoTrack {
                RTCVideoSurface(track: track) { live.videoDrew() }
                    .id(live.videoEpoch)
                    .opacity(live.rtcActive ? 1 : 0)
            }
        }
    }

    private func seedZoom(_ size: CGSize) {
        guard DevFlags.browserZoom > 1, zoom.scale == 1 else { return }
        let s = CGFloat(DevFlags.browserZoom)
        zoom = PageZoom(scale: s, offset: CGSize(width: size.width * (1 - s) / 2, height: size.height * (1 - s) / 2))
    }

    // MARK: - Typing bar

    private var typingBar: some View {
        HStack(spacing: 8) {
            Button {
                Haptics.selection()
                live.key("Backspace")
            } label: { Image(systemName: "delete.left") }
                .buttonStyle(.navGlyph)

            TextField("Type into the page", text: $typed)
                .font(.subheadline)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.send)
                .focused($typingFocused)
                .onSubmit { sendTyped() }
                .padding(.horizontal, 12)
                .frame(height: 36)
                .background(Theme.Surface.composer, in: Capsule())

            Button {
                Haptics.selection()
                if typed.isEmpty { live.key("Enter") } else { sendTyped() }
            } label: { Image(systemName: typed.isEmpty ? "return" : "arrow.up.circle.fill") }
                .buttonStyle(.navGlyph)
        }
        .padding(.horizontal, Theme.Spacing.gutter)
        .padding(.vertical, 8)
        .background(Theme.Surface.background)
        .overlay(alignment: .top) { Divider().overlay(Theme.Surface.separator) }
    }

    private func sendTyped() {
        let text = typed
        typed = ""
        guard !text.isEmpty else { return }
        Haptics.impact(.light)
        live.type(text)
    }
}

/// The JPEG frames, drawn and moved by the model without a SwiftUI pass each.
private struct BrowserFrameSurface: UIViewRepresentable {
    let live: BrowserLiveModel

    func makeUIView(context: Context) -> BrowserFrameCanvas {
        let v = BrowserFrameCanvas(frame: .zero)
        live.canvas = v
        v.move(to: live.pageScroll.offset)
        return v
    }

    func updateUIView(_ v: BrowserFrameCanvas, context: Context) {
        if live.canvas !== v { live.canvas = v }
    }

    static func dismantleUIView(_ v: BrowserFrameCanvas, coordinator: ()) {
        // The model's canvas is weak; nothing to undo.
    }
}

// MARK: - Button style

private struct NavGlyphStyle: ButtonStyle {
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body.weight(.medium))
            .foregroundStyle(enabled ? Theme.Text.primary : Theme.Text.tertiary)
            .frame(width: 36, height: 36)
            .contentShape(Rectangle())
            .opacity(configuration.isPressed ? 0.5 : 1)
    }
}

private extension ButtonStyle where Self == NavGlyphStyle {
    static var navGlyph: NavGlyphStyle { NavGlyphStyle() }
}
