import SwiftUI
import UIKit

/// 电脑画面的独立面板；「屏幕」一格里用的是同一份内容。
struct ComputerPanel: View {
    let target: ScreenModel.Target
    let session: SessionModel?
    let app: AppModel
    @State private var requested = false

    var body: some View {
        NavigationStack {
            Group {
                if session == nil && !requested {
                    ContentUnavailableView { Label("电脑屏幕", systemImage: "desktopcomputer") }
                    description: { Text("这里可以控制整个桌面。查看 Biny 的操作窗口，请从对应对话进入。") }
                    actions: { Button("请求控制整个桌面") { requested = true } }
                } else {
                    ComputerView(target: session == nil ? .desktop : target, session: session, app: app)
                }
            }
                .navigationTitle("电脑")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .confirmationAction) { SheetDoneButton() } }
        }
        .presentationDetents([.large])
    }
}

/// 点按模式下点哪点哪、滑动滚动；鼠标模式下手机当触控板。手势见 ScreenSurface。
struct ComputerView: View {
    enum InputMode { case tap, mouse }

    @Environment(\.scenePhase) private var scenePhase
    @Environment(AppModel.self) private var app
    let session: SessionModel?
    @State private var screen: ScreenModel
    @AppStorage("screen.mouseMode") private var mouseMode = false
    @AppStorage("screen.touchHintSeen") private var hintSeen = false
    @State private var cursor = CGPoint(x: 0.5, y: 0.5)
    @State private var held: Set<String> = []
    @State private var typing = false
    @State private var draft = ""
    @FocusState private var focused: Bool
    @State private var notice: String?
    @State private var confirmingStop = false
    @State private var fullscreen = false
    @State private var fullscreenKeys = false

    init(target: ScreenModel.Target, session: SessionModel?, app: AppModel) {
        self.session = session
        _screen = State(initialValue: ScreenModel(target: target, app: app, session: session))
    }

    private var mode: InputMode { mouseMode ? .mouse : .tap }

    var body: some View {
        VStack(spacing: 0) {
            sourceBar.padding(.top, 4)
            statusChip.padding(.horizontal, 16).padding(.top, 8)
            screenArea.padding(.top, 12)
            if let notice {
                Text(notice).font(.footnote).foregroundStyle(Palette.red).padding(.horizontal, 16).padding(.top, 6)
            }
            meta.padding(.horizontal, 16).padding(.vertical, 8)
            if screen.controlling, !hintSeen { hint.padding(.horizontal, 16).padding(.bottom, 8) }
            if screen.controlling {
                keyboardBar
            } else if screen.target == .agent, screen.phase == .streaming, app.supports(.sessionScreen), let session, session.runningRunId != nil {
                Button { confirmingStop = true } label: {
                    Label("停止任务", systemImage: "stop.fill")
                        .font(.headline)
                        .foregroundStyle(Palette.red)
                        .frame(maxWidth: .infinity, minHeight: 50)
                        .background(Capsule().fill(Palette.control))
                }
                .buttonStyle(.plain)
                .padding(.horizontal, 16)
                .padding(.bottom, 12)
                .confirmationDialog("停止当前对话的任务？", isPresented: $confirmingStop, titleVisibility: .visible, presenting: session.runningRunId) { id in
                    Button("停止任务", role: .destructive) {
                        Task { if id == session.runningRunId { await session.cancel() } }
                    }
                }
            }
        }
        // 控制时在画面上滑动是操作电脑，不让它变成下拉关闭面板。
        .interactiveDismissDisabled(screen.controlling)
        .fullScreenCover(isPresented: $fullscreen, onDismiss: { rotate(toLandscape: false) }) { fullscreenView }
        .task { if screen.phase == .idle { await screen.start() } }
        .onDisappear { if !fullscreen { Task { await screen.stop() } } }
        .onChange(of: scenePhase) { _, phase in
            if phase == .background { Task { await screen.stop(reason: ScreenModel.pausedReason) } }
            if phase == .active, app.phase == .connected { Task { await screen.resume() } }
        }
        // 后台期间连接断开时，等重连成功再接着看。
        .onChange(of: app.connectionGeneration) { _, _ in Task { await screen.resume() } }
        .onChange(of: screen.notice) { _, value in
            guard let value else { return }
            notice = value
            screen.notice = nil
        }
    }

    private var sourceBar: some View {
        HStack(spacing: 10) {
            Menu {
                if session != nil {
                    Button { Task { await screen.switchTarget(.agent) } } label: {
                        Label("Biny 正在用的窗口", systemImage: screen.target == .agent ? "checkmark" : "macwindow")
                    }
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
            qualityMenu
            Button { fullscreen = true } label: {
                Image(systemName: "arrow.up.left.and.arrow.down.right").font(.title3).foregroundStyle(Palette.text).frame(width: 36, height: 36)
            }
            .disabled(!screen.hasPicture)
            .accessibilityLabel("全屏")
        }
        .padding(.horizontal, 16)
    }

    private var qualityMenu: some View {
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

    @ViewBuilder private var statusChip: some View {
        let (text, detail, tint): (String, String, Color) = {
            switch screen.phase {
            case .idle, .starting: return ("正在连接画面…", "", Palette.accent)
            case .waitingConsent: return ("等待电脑上允许…", "", Palette.accent)
            case .streaming: return screen.target == .agent ? ("Biny 正在操作 · \(screen.label)", "只看", Palette.indigo) : ("你在控制 · 整个桌面", "", Palette.amber)
            case .ended(let reason): return (reason, "", Palette.secondary)
            case .failed(let reason): return (reason, "", Palette.red)
            }
        }()
        HStack(spacing: 8) {
            if screen.phase == .waitingConsent || screen.phase == .starting { ProgressView().controlSize(.small) } else { Circle().fill(tint).frame(width: 7, height: 7) }
            Text(text).font(.subheadline).foregroundStyle(tint).lineLimit(2)
            Spacer(minLength: 4)
            if !detail.isEmpty { Text(detail).font(.footnote).foregroundStyle(Palette.tertiary) }
            if screen.controlling || screen.phase == .waitingConsent {
                Button(screen.controlling ? "结束控制" : "取消") { Task { await screen.stop(reason: "已结束控制") } }
                    .font(.footnote.weight(.semibold))
            }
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

    /// 面板里和全屏各有一个画面视图；同一时间只让正在显示的那个接画面、报尺寸。
    private func surface(active: Bool) -> some View {
        ScreenSurface(track: active && screen.live ? screen.liveTrack : nil, image: active ? screen.image : nil,
                      mode: mode == .mouse ? .mouse : .touch, controlling: screen.controlling, cursor: $cursor,
                      onInput: { event, motion in send(event, motion: motion) },
                      onViewPixels: { pixels in if active { screen.setView(pixels: pixels) } })
    }

    @ViewBuilder private var screenArea: some View {
        if screen.hasPicture {
            surface(active: !fullscreen).frame(maxWidth: .infinity, maxHeight: .infinity)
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
                    } else if screen.target == .agent {
                        Button("请求控制整个桌面") { Task { await screen.switchTarget(.desktop) } }
                    }
                }
            Spacer(minLength: 8)
        }
    }

    private var fullscreenView: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            surface(active: fullscreen).ignoresSafeArea()
        }
        .overlay(alignment: .topTrailing) {
            HStack(spacing: 8) {
                if screen.controlling {
                    floatingButton(mode == .mouse ? "hand.tap" : "cursorarrow", label: mode == .mouse ? "切到点按模式" : "切到鼠标模式") { mouseMode.toggle() }
                    floatingButton("keyboard", label: "键盘") { fullscreenKeys.toggle() }
                }
                floatingButton("rotate.right", label: "横竖屏") { rotate(toLandscape: !isLandscape) }
                floatingButton("xmark", label: "退出全屏") { fullscreen = false }
            }
            .padding(12)
        }
        .overlay(alignment: .bottom) {
            if screen.controlling, fullscreenKeys {
                keyboardBar.background(.ultraThinMaterial)
            }
        }
        .overlay(alignment: .top) {
            if let notice {
                Text(notice).font(.footnote).foregroundStyle(.white).padding(.horizontal, 12).padding(.vertical, 6)
                    .background(Capsule().fill(Palette.destructive.opacity(0.85))).padding(.top, 12)
            }
        }
        .statusBarHidden()
        .persistentSystemOverlays(.hidden)
        .onChange(of: screen.phase) { _, phase in if phase != .streaming { fullscreen = false } }
    }

    private func floatingButton(_ symbol: String, label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol).font(.body.weight(.semibold)).foregroundStyle(.white)
                .frame(width: 38, height: 38).background(Circle().fill(Color.black.opacity(0.55)))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }

    private var isLandscape: Bool {
        (UIApplication.shared.connectedScenes.first as? UIWindowScene)?.effectiveGeometry.interfaceOrientation.isLandscape ?? false
    }

    /// 横屏看桌面：请求系统把界面转到横向；退出全屏时转回竖向。
    private func rotate(toLandscape landscape: Bool) {
        guard let scene = UIApplication.shared.connectedScenes.first as? UIWindowScene else { return }
        scene.requestGeometryUpdate(.iOS(interfaceOrientations: landscape ? .landscapeRight : .portrait)) { _ in }
    }

    private var meta: some View {
        HStack {
            if screen.controlling {
                Picker("操作方式", selection: $mouseMode) {
                    Text("点按").tag(false)
                    Text("鼠标").tag(true)
                }
                .pickerStyle(.segmented)
                .frame(width: 140)
            } else {
                Text(screen.target == .agent ? "只传这个窗口 · \(app.direct ? "同网直连" : "经加密中继")" : app.direct ? "同网直连 · 端到端加密" : "经加密中继").font(.footnote).foregroundStyle(Palette.tertiary)
            }
            Spacer()
            Text(rate).font(.footnote).foregroundStyle(Palette.tertiary).monospacedDigit().lineLimit(1)
        }
    }

    /// 实时画面显示电脑编码器的实际帧率、码率和往返；逐帧画面显示收到的帧率和流量。
    private var rate: String {
        if screen.live {
            guard let stats = screen.liveStats else { return screen.liveAudio ? "实时画面 · 含电脑声音" : "实时画面" }
            let codec = stats.codec.isEmpty ? "" : "\(stats.codec) · "
            return String(format: "%@%d 帧 · %.1f Mbps · %d ms", codec, stats.fps, Double(stats.kbps) / 1000, stats.rttMs)
        }
        return String(format: "约 %.0f 帧/秒 · 本次 %.1f MB", screen.framesPerSecond, Double(screen.bytes) / 1_048_576)
    }

    private var hint: some View {
        HStack(alignment: .top, spacing: 6) {
            Text(mode == .mouse
                 ? "单指移动光标 · 轻点单击 · 双指轻点右键 · 长按后拖动 · 双指滚动 · 捏合放大"
                 : "轻点单击 · 双击 · 双指轻点右键 · 滑动滚动 · 长按后拖动 · 捏合放大，放大后双指平移")
                .font(.caption).foregroundStyle(Palette.secondary)
            Spacer(minLength: 0)
            Button { hintSeen = true } label: { Image(systemName: "xmark").font(.caption.weight(.semibold)).foregroundStyle(Palette.tertiary) }
                .buttonStyle(.plain).accessibilityLabel("不再提示")
        }
    }

    private func send(_ event: [String: Any], motion: Bool = false) {
        Task {
            let failure = await screen.send(event, motion: motion)
            if !motion || failure != nil { notice = failure }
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
                    Button("发送", action: submitText).font(.subheadline.weight(.semibold)).foregroundStyle(Palette.accent).buttonStyle(.plain)
                }
            }
            HStack(spacing: 5) {
                Button {
                    if let text = UIPasteboard.general.string, !text.isEmpty { send(["kind": "paste", "text": text]) } else { notice = "手机剪贴板里没有文字。" }
                } label: {
                    Label("粘贴", systemImage: "doc.on.clipboard").labelStyle(.titleAndIcon)
                }
                .buttonStyle(KeyStyle(tint: Palette.accent, fill: Palette.accent.opacity(0.18)))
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
            .foregroundStyle(held ? Palette.onAccent : tint)
            .padding(.horizontal, 8)
            .frame(minWidth: 36, minHeight: 29)
            .background(RoundedRectangle(cornerRadius: 10).fill(held ? Palette.accent : fill))
            .opacity(configuration.isPressed ? 0.7 : 1)
    }
}
