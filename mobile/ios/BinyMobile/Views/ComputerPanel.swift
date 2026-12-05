import SwiftUI
import UIKit
import WebRTC

struct ComputerPanel: View {
    enum InputMode { case tap, trackpad }

    @Environment(\.scenePhase) private var scenePhase
    @Environment(AppModel.self) private var app
    let session: SessionModel?
    @State private var screen: ScreenModel
    @State private var mode = InputMode.tap
    @State private var cursor = CGPoint(x: 0.5, y: 0.5)
    @State private var held: Set<String> = []
    @State private var typing = false
    @State private var draft = ""
    @FocusState private var focused: Bool
    @State private var notice: String?
    @State private var dragLast: CGPoint?
    @State private var lastSent = Date.distantPast

    init(target: ScreenModel.Target, session: SessionModel?, app: AppModel) {
        self.session = session
        _screen = State(initialValue: ScreenModel(target: target, app: app))
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                sourceBar.padding(.top, 4)
                statusChip.padding(.horizontal, 16).padding(.top, 8)
                screenArea.padding(.top, 12)
                Spacer(minLength: 8)
                if let notice {
                    Text(notice).font(.footnote).foregroundStyle(Palette.red).padding(.horizontal, 16).padding(.bottom, 6)
                }
                meta.padding(.horizontal, 16).padding(.bottom, 8)
                if screen.controlling {
                    keyboardBar
                } else if screen.target == .agent, let session, session.runningRunId != nil {
                    Button { Task { await session.cancel() } } label: {
                        Label("停止任务", systemImage: "stop.fill")
                            .font(.headline)
                            .foregroundStyle(Palette.red)
                            .frame(maxWidth: .infinity, minHeight: 50)
                            .background(Capsule().fill(Palette.control))
                    }
                    .buttonStyle(.plain)
                    .padding(.horizontal, 16)
                    .padding(.bottom, 12)
                }
            }
            .navigationTitle("电脑")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { SheetDoneButton() } }
        }
        .presentationDetents([.large])
        .task { await screen.start() }
        .onDisappear { Task { await screen.stop() } }
        .onChange(of: scenePhase) { _, phase in
            if phase == .background { Task { await screen.stop(reason: ScreenModel.pausedReason) } }
            if phase == .active, app.phase == .connected { Task { await screen.resume() } }
        }
        .onChange(of: app.connectionGeneration) { _, _ in Task { await screen.resume() } }
    }

    private var sourceBar: some View {
        HStack(spacing: 10) {
            Menu {
                Button { Task { await screen.switchTarget(.agent) } } label: {
                    Label("Biny 正在用的窗口", systemImage: screen.target == .agent ? "checkmark" : "macwindow")
                }
                Button { Task { await screen.switchTarget(.desktop) } } label: {
                    Label("整个桌面（需要在电脑上允许）", systemImage: screen.target == .desktop ? "checkmark" : "display")
                }
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: screen.target == .agent ? "macwindow" : "display").font(.subheadline)
                    Text(screen.target == .agent ? "Biny 正在用的窗口" : "整个桌面").font(.subheadline)
                    Image(systemName: "chevron.down").font(.caption.weight(.semibold)).foregroundStyle(Palette.secondary)
                }
                .foregroundStyle(Palette.text)
                .padding(.horizontal, 10)
                .frame(height: 29)
                .background(Capsule().fill(Palette.control))
            }
            Spacer()
            Menu {
                ForEach(ScreenModel.Quality.allCases) { quality in
                    Button { Task { await screen.setQuality(quality) } } label: {
                        if quality == screen.quality { Label("\(quality.title) · \(quality.detail)", systemImage: "checkmark") } else { Text("\(quality.title) · \(quality.detail)") }
                    }
                }
                if app.hostScreenRtc {
                    Divider()
                    Toggle("电脑声音", systemImage: "speaker.wave.2", isOn: Binding(get: { screen.liveAudio }, set: { value in Task { await screen.setLiveAudio(value) } }))
                }
            } label: {
                Image(systemName: "gauge.with.dots.needle.33percent").font(.title3).foregroundStyle(Palette.text).frame(width: 36, height: 36)
            }
            .accessibilityLabel("清晰度")
        }
        .padding(.horizontal, 16)
    }

    @ViewBuilder private var statusChip: some View {
        let (text, detail, tint): (String, String, Color) = {
            switch screen.phase {
            case .idle, .starting: return ("正在连接画面…", "", Palette.blue)
            case .waitingConsent: return ("等待电脑上允许…", "", Palette.blue)
            case .streaming: return screen.target == .agent ? ("Biny 正在操作 · \(screen.label)", "只看", Palette.purple) : ("你在控制 · 整个桌面", "", Palette.amber)
            case .ended(let reason): return (reason, "", Palette.secondary)
            case .failed(let reason): return (reason, "", Palette.red)
            }
        }()
        HStack(spacing: 8) {
            if screen.phase == .waitingConsent || screen.phase == .starting { ProgressView().controlSize(.small) } else { Circle().fill(tint).frame(width: 7, height: 7) }
            Text(text).font(.subheadline).foregroundStyle(tint).lineLimit(2)
            Spacer(minLength: 4)
            if !detail.isEmpty { Text(detail).font(.footnote).foregroundStyle(Palette.tertiary) }
            if case .ended = screen.phase { restartButton }
            if case .failed = screen.phase { restartButton }
        }
        .padding(.horizontal, 12)
        .frame(minHeight: 34)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(tint.opacity(0.14)))
    }

    private var restartButton: some View {
        Button("重新开始") { Task { await screen.start() } }
            .font(.footnote.weight(.semibold))
            .foregroundStyle(Palette.text)
            .buttonStyle(.plain)
    }

    @ViewBuilder private var picture: some View {
        if screen.live, let track = screen.liveTrack {
            RtcVideoView(track: track) { size in screen.liveSize = size }
                .aspectRatio(screen.liveSize.width > 0 && screen.liveSize.height > 0 ? screen.liveSize.width / screen.liveSize.height : 16 / 10, contentMode: .fit)
        } else if let image = screen.image {
            Image(uiImage: image).resizable().aspectRatio(contentMode: .fit)
        }
    }

    @ViewBuilder private var screenArea: some View {
        if screen.hasPicture {
            picture
                .overlay {
                    GeometryReader { geometry in
                        ZStack(alignment: .topLeading) {
                            Color.clear.contentShape(Rectangle())
                            if screen.controlling && mode == .trackpad {
                                Image(systemName: "cursorarrow").font(.callout).foregroundStyle(.white).shadow(radius: 1)
                                    .position(x: cursor.x * geometry.size.width + 5, y: cursor.y * geometry.size.height + 8)
                            }
                        }
                        .onTapGesture(count: 1, coordinateSpace: .local) { location in tap(at: location, in: geometry.size) }
                        .gesture(DragGesture(minimumDistance: 6, coordinateSpace: .local)
                            .onChanged { value in drag(to: value.location, start: value.startLocation, in: geometry.size) }
                            .onEnded { _ in dragLast = nil })
                    }
                }
                .frame(maxWidth: .infinity)
                .background(Color.black.opacity(0.25))
        } else {
            RoundedRectangle(cornerRadius: 0).fill(Color.black.opacity(0.25))
                .aspectRatio(16 / 10, contentMode: .fit)
                .overlay {
                    if screen.phase == .waitingConsent {
                        VStack(spacing: 6) {
                            Text("已向电脑发送控制请求").font(.callout.weight(.semibold)).foregroundStyle(Palette.text)
                            Text("请在电脑上的弹窗里点「允许」。人不在电脑旁？可以在电脑上把这台手机设为「始终允许」。")
                                .font(.subheadline).foregroundStyle(Palette.secondary).multilineTextAlignment(.center)
                        }
                        .padding(.horizontal, 28)
                    } else if screen.phase == .starting {
                        ProgressView()
                    }
                }
        }
    }

    private var meta: some View {
        HStack {
            if screen.controlling {
                Picker("操作方式", selection: $mode) {
                    Text("点按").tag(InputMode.tap)
                    Text("触控板").tag(InputMode.trackpad)
                }
                .pickerStyle(.segmented)
                .frame(width: 150)
            } else {
                Text(screen.target == .agent ? "只传这个窗口 · \(app.direct ? "同网直连" : "经加密中继")" : app.direct ? "同网直连 · 端到端加密" : "经加密中继").font(.footnote).foregroundStyle(Palette.tertiary)
            }
            Spacer()
            if screen.live {
                Text(screen.liveAudio ? "实时画面 · 含电脑声音" : "实时画面").font(.footnote).foregroundStyle(Palette.tertiary)
            } else {
                Text(String(format: "约 %.0f 帧/秒 · 本次 %.1f MB", screen.framesPerSecond, Double(screen.bytes) / 1_048_576))
                    .font(.footnote).foregroundStyle(Palette.tertiary).monospacedDigit()
            }
        }
    }

    private func normalized(_ location: CGPoint, in size: CGSize) -> CGPoint {
        CGPoint(x: min(1, max(0, location.x / max(1, size.width))), y: min(1, max(0, location.y / max(1, size.height))))
    }

    private func tap(at location: CGPoint, in size: CGSize) {
        guard screen.controlling else { return }
        let point = mode == .tap ? normalized(location, in: size) : cursor
        if mode == .tap { cursor = point }
        send(["kind": "click", "x": Double(point.x), "y": Double(point.y)])
    }

    private func drag(to location: CGPoint, start: CGPoint, in size: CGSize) {
        guard screen.controlling else { return }
        let previous = dragLast ?? start
        dragLast = location
        let dx = location.x - previous.x, dy = location.y - previous.y
        switch mode {
        case .trackpad:
            cursor = CGPoint(x: min(1, max(0, cursor.x + dx / max(1, size.width))), y: min(1, max(0, cursor.y + dy / max(1, size.height))))
            guard Date().timeIntervalSince(lastSent) > 0.06 else { return }
            send(["kind": "move", "x": Double(cursor.x), "y": Double(cursor.y)])
        case .tap:
            guard Date().timeIntervalSince(lastSent) > 0.06 else { return }
            let at = normalized(start, in: size)
            send(["kind": "scroll", "x": Double(at.x), "y": Double(at.y), "dx": Double(dx * 3), "dy": Double(dy * 3)])
        }
    }

    private func send(_ event: [String: Any]) {
        lastSent = Date()
        Task {
            let failure = await screen.send(event)
            notice = failure
        }
    }

    private func key(_ name: String) {
        let combo = (["cmd", "ctrl", "alt", "shift"].filter(held.contains) + [name]).joined(separator: "+")
        held = []
        send(["kind": "key", "key": combo])
    }

    private var keyboardBar: some View {
        VStack(spacing: 10) {
            if typing {
                HStack(spacing: 8) {
                    TextField("输入要发送到电脑的文字", text: $draft)
                        .focused($focused)
                        .font(.callout)
                        .foregroundStyle(Palette.text)
                        .padding(.horizontal, 14)
                        .frame(height: 38)
                        .background(Capsule().fill(Palette.controlActive))
                        .onSubmit(submitText)
                        .submitLabel(.send)
                    Button("发送", action: submitText).font(.subheadline.weight(.semibold)).foregroundStyle(Palette.blue).buttonStyle(.plain)
                }
            }
            HStack(spacing: 5) {
                Button {
                    if let text = UIPasteboard.general.string, !text.isEmpty { send(["kind": "paste", "text": text]) } else { notice = "手机剪贴板里没有文字。" }
                } label: {
                    Label("粘贴", systemImage: "doc.on.clipboard").labelStyle(.titleAndIcon)
                }
                .buttonStyle(KeyStyle(tint: Palette.blue, fill: Palette.blue.opacity(0.18)))
                ForEach(ModifierKey.all) { modifier in
                    Button {
                        if held.contains(modifier.id) { held.remove(modifier.id) } else { held.insert(modifier.id) }
                    } label: { Image(systemName: modifier.symbol) }
                    .buttonStyle(KeyStyle(held: held.contains(modifier.id)))
                    .accessibilityLabel(modifier.id)
                }
                Rectangle().fill(Palette.hairline).frame(width: 1, height: 20).padding(.horizontal, 2)
                Button("esc") { key("esc") }.buttonStyle(KeyStyle())
                Menu {
                    Button("Tab") { key("tab") }
                    Button("向上") { key("up") }
                    Button("向下") { key("down") }
                    Button("向左") { key("left") }
                    Button("向右") { key("right") }
                } label: {
                    Image(systemName: "ellipsis").font(.body).foregroundStyle(Palette.text)
                        .frame(minWidth: 36, minHeight: 29).background(RoundedRectangle(cornerRadius: 10).fill(Palette.controlActive))
                }
            }
            HStack(spacing: 10) {
                Button { key("delete") } label: { Image(systemName: "delete.left").font(.title3) }
                    .buttonStyle(.plain).foregroundStyle(Palette.text).frame(width: 36, height: 35).accessibilityLabel("删除")
                Button {
                    typing.toggle()
                    if typing { DispatchQueue.main.async { focused = true } }
                } label: {
                    Label("键盘", systemImage: "keyboard").font(.body).foregroundStyle(Palette.text)
                        .frame(maxWidth: .infinity, minHeight: 35).background(Capsule().fill(Palette.controlActive))
                }
                .buttonStyle(.plain)
                Button { key("return") } label: { Image(systemName: "return").font(.title3) }
                    .buttonStyle(.plain).foregroundStyle(Palette.text).frame(width: 36, height: 35).accessibilityLabel("回车")
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 8)
        .padding(.bottom, 12)
        .overlay(alignment: .top) { Rectangle().fill(Palette.hairline).frame(height: 0.75) }
    }

    private func submitText() {
        let text = draft
        guard !text.isEmpty else { return }
        draft = ""
        if !held.isEmpty, text.count == 1 { key(text.lowercased()) } else { send(["kind": "text", "text": text]) }
    }
}

private struct ModifierKey: Identifiable {
    let id: String
    let symbol: String
    static let all = [ModifierKey(id: "cmd", symbol: "command"), ModifierKey(id: "ctrl", symbol: "control"), ModifierKey(id: "alt", symbol: "option"), ModifierKey(id: "shift", symbol: "shift")]
}

private struct KeyStyle: ButtonStyle {
    var tint = Palette.text
    var fill = Palette.controlActive
    var held = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body)
            .foregroundStyle(held ? Palette.background : tint)
            .padding(.horizontal, 8)
            .frame(minWidth: 36, minHeight: 29)
            .background(RoundedRectangle(cornerRadius: 10).fill(held ? Palette.blue : fill))
            .opacity(configuration.isPressed ? 0.7 : 1)
    }
}

private struct RtcVideoView: UIViewRepresentable {
    let track: RTCVideoTrack
    let onSize: (CGSize) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(onSize: onSize) }

    func makeUIView(context: Context) -> RTCMTLVideoView {
        let view = RTCMTLVideoView(frame: .zero)
        view.videoContentMode = .scaleAspectFit
        view.delegate = context.coordinator
        track.add(view)
        context.coordinator.track = track
        return view
    }

    func updateUIView(_ view: RTCMTLVideoView, context: Context) {
        context.coordinator.onSize = onSize
        guard context.coordinator.track !== track else { return }
        context.coordinator.track?.remove(view)
        track.add(view)
        context.coordinator.track = track
    }

    static func dismantleUIView(_ view: RTCMTLVideoView, coordinator: Coordinator) {
        coordinator.track?.remove(view)
    }

    final class Coordinator: NSObject, RTCVideoViewDelegate {
        var onSize: (CGSize) -> Void
        var track: RTCVideoTrack?
        init(onSize: @escaping (CGSize) -> Void) { self.onSize = onSize }
        func videoView(_ videoView: RTCVideoRenderer, didChangeVideoSize size: CGSize) {
            DispatchQueue.main.async { self.onSize(size) }
        }
    }
}
