import PhotosUI
import SwiftUI
import UIKit

/// 按住说话松开即发送，拖到「取消」或「编辑」上松开则丢弃或放进输入框修改。
/// 运行中照常输入：发送就是插进正在进行的一轮，按住发送可以选择等它说完再发；没有草稿时右侧是停止。
/// 选好的附件立即上传到电脑，显示在输入框上方，随下一条消息发送；只有附件没有文字也可以发送。
struct VoiceComposer: View {
    enum Layout {
        /// 对话页：上面一行文字，下面一行是附件、模型和发送。
        case stacked
        /// 主页：附件、输入框、发送三段排成一行，模型收在「+」菜单里。
        case split
    }

    var layout = Layout.stacked
    let running: Bool
    let busy: Bool
    let modelLabel: String
    /// 第二个参数为 true 时排在正在进行的一轮之后，而不是插进去。
    let onSend: (String, Bool) async -> Bool
    let onModel: () -> Void
    /// 正在对着它说话或打字；停下几秒后变回 false。
    var onListening: ((Bool) -> Void)?
    var onStop: (() -> Void)?
    /// 点上下文圆环；没有时不显示圆环。
    var onUsage: (() -> Void)?
    var draftRequest: DraftRequest?
    /// 模型页从「+」按钮放大展开时的转场命名空间；没有时保持默认弹出。
    var sheetZoom: Namespace.ID?
    /// 附件属于哪个会话；没有会话时附件入口不可用。
    var session: SessionModel?

    @State private var typing = false
    @State private var draft = ""
    @FocusState private var focused: Bool
    @State private var speech = SpeechRecognizer()
    @State private var holding = false
    @State private var aim = VoiceAim.send
    @State private var recognizing = false
    @State private var pressedAt = Date.distantPast
    @State private var cancelFrame = CGRect.zero
    @State private var editFrame = CGRect.zero
    @State private var pressTask: Task<Void, Never>?
    @State private var notice: String?
    /// 不算错误的短提示，几秒后自己消失。
    @State private var hint: String?
    @State private var quote: Quote?
    /// 正在改哪条消息；取消或发出后把之前的草稿放回来。
    @State private var editing: Editing?
    @State private var stash = ""
    @State private var pasteable: AttachmentLoader.Pasteable?
    @State private var showPhotos = false
    @State private var photoItems: [PhotosPickerItem] = []
    @State private var showCamera = false
    @State private var showFiles = false
    @State private var history = HistoryCursor()
    @State private var swipeStart: Date?

    private enum Editing: Equatable {
        /// 改一条已发出的消息，作为新消息发送。
        case resend
        /// 改一条还在排队的消息，替换原来那条。
        case queued(String)
    }

    private struct Quote: Equatable {
        let text: String
        let fromUser: Bool?
        var title: String { fromUser.map { $0 ? "回复自己" : "回复 Biny" } ?? "引用" }
    }

    init(layout: Layout = .stacked, running: Bool, busy: Bool, modelLabel: String, draftRequest: DraftRequest? = nil, sheetZoom: Namespace.ID? = nil, session: SessionModel? = nil,
         onSend: @escaping (String, Bool) async -> Bool, onModel: @escaping () -> Void, onListening: ((Bool) -> Void)? = nil, onStop: (() -> Void)? = nil, onUsage: (() -> Void)? = nil) {
        self.layout = layout
        self.draftRequest = draftRequest
        self.sheetZoom = sheetZoom
        self.session = session
        self.running = running
        self.busy = busy
        self.modelLabel = modelLabel
        self.onSend = onSend
        self.onModel = onModel
        self.onListening = onListening
        self.onStop = onStop
        self.onUsage = onUsage
    }

    private var canSend: Bool { !busy }
    private var steers: Bool { running && session?.canSteer == true }
    private var editsQueued: Bool { if case .queued = editing { return true } else { return false } }
    private var hasAttachments: Bool { !(session?.attachments.isEmpty ?? true) }
    private var hasDraft: Bool { (typing && !trimmed.isEmpty) || hasAttachments }
    private var remainingSlots: Int { SessionModel.maxAttachments - (session?.attachments.count ?? 0) }
    private var showsStop: Bool { running && !hasDraft && onStop != nil }
    private var trimmed: String { draft.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var surface: RoundedRectangle { RoundedRectangle(cornerRadius: layout == .stacked ? 28 : 24, style: .continuous) }

    var body: some View {
        VStack(spacing: 8) {
            if holding || recognizing {
                VoiceHoldCard(speech: speech, aim: aim, recognizing: recognizing, cancelFrame: $cancelFrame, editFrame: $editFrame)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
            if let session, hasAttachments { AttachmentTray(session: session) }
            if let message = notice ?? hint {
                Text(message).font(.footnote).foregroundStyle(notice == nil ? Palette.secondary : Palette.red)
                    .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 8)
                    .transition(.opacity)
            }
            switch layout {
            case .stacked:
                VStack(spacing: 0) {
                    banner
                    input.padding(.horizontal, 20).padding(.top, 4)
                    HStack(spacing: 0) {
                        plusMenu(size: 44)
                        modelButton
                        thinkingMenu
                        Spacer(minLength: 4)
                        usageButton
                        primaryButton(size: 40).tapTarget()
                    }
                    .padding(.leading, 6)
                    .padding(.trailing, 6)
                    .padding(.bottom, 5)
                }
                .animation(.liquid, value: session?.context)
                .glassSurface(surface)
                .intelligenceGlow(running, in: surface)
            case .split:
                HStack(alignment: .bottom, spacing: 6) {
                    plusMenu(size: 48).glassSurface(Circle())
                    VStack(spacing: 0) {
                        banner
                        input.padding(.horizontal, 18)
                    }
                    .glassSurface(surface)
                    .intelligenceGlow(running, in: surface)
                    primaryButton(size: 48)
                }
            }
        }
        .padding(.horizontal, 16)
        .padding(.bottom, 8)
        .readableWidth()
        .animation(.liquid, value: holding)
        .animation(.liquid, value: recognizing)
        .animation(.quick, value: aim)
        .animation(.liquid, value: typing)
        .animation(.quick, value: hasDraft)
        .animation(.quick, value: showsStop)
        .animation(.liquid, value: notice ?? hint)
        .animation(.liquid, value: quote)
        .animation(.liquid, value: editing)
        .animation(.liquid, value: session?.attachments.map(\.id))
        .photosPicker(isPresented: $showPhotos, selection: $photoItems, maxSelectionCount: max(remainingSlots, 1), matching: .any(of: [.images, .videos]))
        .onChange(of: photoItems) { _, items in
            guard !items.isEmpty else { return }
            photoItems = []
            Task {
                for (index, item) in items.enumerated() {
                    do { add(try await AttachmentLoader.photosItem(item, index: index)) } catch { notice = error.localizedDescription }
                }
            }
        }
        .fullScreenCover(isPresented: $showCamera) {
            CameraPicker { image in
                if let picked = AttachmentLoader.photo(image, name: AttachmentLoader.photoName()) { add(picked) } else { notice = "无法读取这张照片。" }
            }
            .ignoresSafeArea()
        }
        .fileImporter(isPresented: $showFiles, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
            switch result {
            case .success(let urls):
                for url in urls {
                    let scoped = url.startAccessingSecurityScopedResource()
                    defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                    do { add(try AttachmentLoader.file(url)) } catch { notice = error.localizedDescription }
                }
            case .failure(let error):
                notice = error.localizedDescription
            }
        }
        // 按钮是固定尺寸的圆，字号跟随系统设置但不放大到辅助功能档，避免图标溢出。
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        .onChange(of: draftRequest) { _, request in
            guard let request else { return }
            switch request.kind {
            case .quote(let fromUser):
                quote = Quote(text: MessageQuote.split(request.text).body, fromUser: fromUser)
            case .edit:
                beginEditing(.resend, request.text)
            case .queued(let messageId):
                beginEditing(.queued(messageId), request.text)
            case .fill:
                restore(request.text)
            case .append:
                draft += (draft.isEmpty || draft.last?.isWhitespace == true ? "" : " ") + request.text
            }
            startTyping()
        }
        .onChange(of: focused) { _, isFocused in
            if !isFocused && trimmed.isEmpty { typing = false }
        }
        // 防抖写入草稿，避免每次按键在主线程同步落盘；离开页面或切后台时立即保存。
        .task(id: MessageQuote.join(quote?.text, draft)) {
            let text = MessageQuote.join(quote?.text, draft)
            try? await Task.sleep(for: .milliseconds(300))
            guard !Task.isCancelled else { return }
            session?.saveDraft(text)
        }
        .onDisappear { session?.saveDraft(MessageQuote.join(quote?.text, draft)) }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didEnterBackgroundNotification)) { _ in
            session?.saveDraft(MessageQuote.join(quote?.text, draft))
        }
        .onChange(of: session?.note) { _, note in if let note { hint = note } }
        .task(id: hint) {
            guard hint != nil, (try? await Task.sleep(for: .seconds(2))) != nil else { return }
            hint = nil
        }
        .onAppear { pasteable = AttachmentLoader.pasteable }
        .onReceive(NotificationCenter.default.publisher(for: UIPasteboard.changedNotification)) { _ in pasteable = AttachmentLoader.pasteable }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in pasteable = AttachmentLoader.pasteable }
        .task(id: ListeningKey(holding: holding, draft: focused ? draft : "")) {
            guard holding || (focused && !trimmed.isEmpty) else { onListening?(false); return }
            onListening?(true)
            if holding { return }
            try? await Task.sleep(for: .seconds(4))
            if !Task.isCancelled { onListening?(false) }
        }
        .task(id: session?.sessionId) {
            guard draft.isEmpty, quote == nil, let saved = session?.savedDraft else { return }
            restore(saved)
            typing = !draft.isEmpty
        }
    }

    /// 在输入框上快速竖向轻扫翻看发过的消息：上滑更早，下滑更新，越过最新一条回到空白。
    /// 只在输入框为空或正在翻看时生效，改过文字后从头开始。
    private var historySwipe: some Gesture {
        DragGesture(minimumDistance: 24)
            .onChanged { _ in if swipeStart == nil { swipeStart = .now } }
            .onEnded { value in
                defer { swipeStart = nil }
                let dx = abs(value.translation.width), dy = value.translation.height
                guard let start = swipeStart, Date.now.timeIntervalSince(start) < 0.5, abs(dy) >= 24, abs(dy) >= dx * 1.5 else { return }
                let next = dy < 0 ? history.older(current: draft, history: LocalState.history) : history.newer(current: draft, history: LocalState.history)
                guard let next else { return }
                draft = next
                Haptic.selection()
            }
    }

    /// 文字行：没在打字时是「按住 说话」，录音时换成时长和波形。手势挂在外层，录音开始后不会因为内容替换而中断。
    @ViewBuilder private var input: some View {
        let height: CGFloat = layout == .stacked ? 44 : 48
        if typing {
            let hint = steers ? "插一句话，Biny 会接着看" : running ? "运行中，消息会排在这一轮之后" : "发消息给电脑上的 Biny"
            TextField(hint, text: $draft, prompt: Text(hint).foregroundStyle(Palette.tertiary), axis: .vertical)
                .lineLimit(1...6)
                .focused($focused)
                .font(.body)
                .foregroundStyle(Palette.text)
                .disabled(!canSend)
                .padding(.vertical, 11)
                .frame(minHeight: height)
                .simultaneousGesture(historySwipe)
        } else {
            ZStack(alignment: .leading) {
                if holding {
                    VoiceRecordingRow(speech: speech, since: pressedAt)
                } else {
                    Text(steers ? "按住 说话，插进这一轮" : running ? "按住 说话，排在这一轮之后" : "按住 说话").font(.body).foregroundStyle(Palette.tertiary).lineLimit(1)
                }
            }
            .frame(maxWidth: .infinity, minHeight: height, alignment: .leading)
            .contentShape(Rectangle())
            .gesture(holdGesture)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("按住说话，点按打字")
            .accessibilityAddTraits(.isButton)
            .accessibilityAction { startTyping() }
        }
    }

    /// 正在回复或修改哪一条：和要发的文字分开显示，随时可以去掉。
    @ViewBuilder private var banner: some View {
        if let quote {
            bannerRow(icon: "arrowshape.turn.up.left", title: quote.title, detail: quote.text, remove: "取消引用") { self.quote = nil }
        }
        if editing != nil {
            bannerRow(icon: "pencil", title: editsQueued ? "修改排队的消息" : "编辑后重发",
                      detail: editsQueued ? "还没开始处理，改完替换原来那条" : "作为一条新消息发送，原来那条不变", remove: "取消编辑") { endEditing() }
        }
    }

    private func bannerRow(icon: String, title: String, detail: String, remove: String, action: @escaping () -> Void) -> some View {
        HStack(spacing: 10) {
            Image(systemName: icon).font(.footnote.weight(.semibold)).foregroundStyle(Palette.accent).frame(width: 18)
            VStack(alignment: .leading, spacing: 1) {
                Text(title).font(.footnote.weight(.semibold)).foregroundStyle(Palette.text)
                Text(detail.replacingOccurrences(of: "\n", with: " ")).font(.footnote).foregroundStyle(Palette.secondary).lineLimit(1)
            }
            .accessibilityElement(children: .combine)
            Spacer(minLength: 0)
            Button(action: action) {
                Image(systemName: "xmark").font(.footnote.weight(.semibold)).foregroundStyle(Palette.secondary).tapTarget()
            }
            .buttonStyle(PressButtonStyle())
            .accessibilityLabel(remove)
        }
        .padding(.leading, 12)
        .background(RoundedRectangle(cornerRadius: 20, style: .continuous).fill(Palette.background.opacity(0.45)))
        .padding([.horizontal, .top], 8)
        .transition(.opacity)
    }

    /// 发送或停止；没有可发的内容时发送按钮变灰。
    @ViewBuilder private func primaryButton(size: CGFloat) -> some View {
        if showsStop, let onStop {
            Button {
                Haptic.impact(.medium)
                onStop()
            } label: {
                Image(systemName: "stop.fill").font(.subheadline.weight(.bold)).foregroundStyle(Palette.text)
                    .frame(width: size, height: size).background(Circle().fill(Palette.controlActive))
            }
            .buttonStyle(PressButtonStyle())
            .disabled(busy)
            .accessibilityLabel("停止")
            .transition(.opacity)
        } else {
            // 附件没传完时不能发送，避免消息先于附件发出。
            let ready = canSend && (editsQueued ? typing && !trimmed.isEmpty : hasDraft && session?.attachmentsBlocked != true)
            let label = Image(systemName: editsQueued ? "checkmark" : "arrow.up").font(.callout.weight(.semibold)).foregroundStyle(ready ? Palette.onAccent : Palette.tertiary)
                .frame(width: size, height: size).background(Circle().fill(ready ? Palette.accent : Palette.controlActive))
            Button { submit() } label: { label }
            .buttonStyle(PressButtonStyle())
            .contentShape(.contextMenuPreview, Circle())
            .contextMenu {
                if ready && steers && !editsQueued {
                    Button("插进这一轮", systemImage: "arrow.turn.down.right") { submit() }
                    Button("等它说完再发", systemImage: "clock") { submit(queue: true) }
                }
            }
            .accessibilityLabel(editsQueued ? "保存修改" : steers ? "发送，插进这一轮" : "发送")
            .accessibilityHint(steers && !editsQueued ? "按住可以选择等它说完再发" : "")
            .disabled(!ready)
            .transition(.opacity)
        }
    }

    private func submit(queue: Bool = false) {
        let text = typing ? trimmed : ""
        Task { await send(text, queue: queue) }
    }

    private var modelButton: some View {
        Button(action: onModel) {
            HStack(spacing: 6) {
                Image(systemName: "sparkle").font(.footnote)
                Text(modelLabel).font(.subheadline).lineLimit(1)
                Image(systemName: "chevron.down").font(.caption2.weight(.semibold))
            }
            .foregroundStyle(Palette.secondary)
            .padding(.horizontal, 8)
            .frame(minHeight: 44)
        }
        .buttonStyle(PressButtonStyle())
        .sheetZoomSource("model", in: sheetZoom, cornerRadius: 18)
        .accessibilityLabel("模型：\(modelLabel)")
    }

    @ViewBuilder private var usageButton: some View {
        if let onUsage, let usage = session?.context?.usage, let fraction = usage.fraction {
            Button(action: onUsage) { UsageRing(fraction: fraction).tapTarget() }
                .buttonStyle(PressButtonStyle())
                .accessibilityLabel("上下文已用 \(usage.summary)")
                .transition(.opacity)
        }
    }

    /// 当前对话的思考强度；模型不能调时不显示。
    @ViewBuilder private var thinkingMenu: some View {
        if let session, let context = session.context, !context.levels.isEmpty {
            Menu { ThinkingPicker(session: session, context: context) } label: {
                Text(ThinkingLevel.title(context.thinking)).font(.subheadline).lineLimit(1).fixedSize()
                    .foregroundStyle(Palette.secondary)
                    .padding(.horizontal, 8)
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
            }
            .disabled(busy)
            .accessibilityLabel("思考强度：\(ThinkingLevel.title(context.thinking))")
            .transition(.opacity)
        }
    }

    @ViewBuilder private func plusMenu(size: CGFloat) -> some View {
        let menu = Menu {
            Group {
                if let pasteable {
                    Button(pasteable.title, systemImage: "doc.on.clipboard") { paste() }
                    Divider()
                }
                Button("照片和视频", systemImage: "photo.on.rectangle") { showPhotos = true }
                if CameraPicker.available { Button("拍照", systemImage: "camera") { showCamera = true } }
                Button("选择文件", systemImage: "folder") { showFiles = true }
            }
            .disabled(session == nil || busy || remainingSlots <= 0)
            if layout == .split {
                Divider()
                Button(modelLabel, systemImage: "sparkle", action: onModel)
                if let session, let context = session.context {
                    if !context.levels.isEmpty { ThinkingPicker(session: session, context: context).pickerStyle(.menu).disabled(busy) }
                    if let usage = context.usage { Section("上下文") { Text(usage.summary) } }
                }
            }
        } label: {
            Image(systemName: "plus").font(.title3).foregroundStyle(Palette.text)
                .frame(width: size, height: size)
                .contentShape(Circle())
        }
        .menuOrder(.fixed)
        .accessibilityLabel(layout == .split ? "附件与模型" : "附件")
        if layout == .split {
            menu.sheetZoomSource("model", in: sheetZoom, cornerRadius: size / 2)
        } else {
            menu
        }
    }

    private func paste() {
        Task {
            do { add(try await AttachmentLoader.paste()) } catch { notice = error.localizedDescription; Haptic.error() }
        }
    }

    /// 把带引用的整段文字拆回引用条和正文。
    private func restore(_ text: String) {
        let parts = MessageQuote.split(text)
        quote = parts.quote.map { Quote(text: $0, fromUser: nil) }
        draft = parts.body
    }

    private func beginEditing(_ target: Editing, _ text: String) {
        if editing == nil { stash = MessageQuote.join(quote?.text, draft) }
        editing = target
        restore(text)
    }

    private func endEditing() {
        editing = nil
        restore(stash)
        stash = ""
    }

    private func add(_ picked: PickedAttachment) {
        guard let session else { return }
        if let problem = session.attach(name: picked.name, mimeType: picked.mimeType, data: picked.data, thumbnail: picked.thumbnail) { notice = problem }
    }

    private var holdGesture: some Gesture {
        DragGesture(minimumDistance: 0, coordinateSpace: .global)
            .onChanged { value in
                if holding {
                    let next = VoiceAim.at(value.location, from: value.startLocation, cancel: cancelFrame, edit: editFrame)
                    guard next != aim else { return }
                    aim = next
                    if next == .send { Haptic.selection() } else { Haptic.impact(.rigid) }
                } else if pressTask == nil, canSend, !recognizing {
                    pressedAt = .now
                    pressTask = Task { @MainActor in
                        try? await Task.sleep(for: .milliseconds(250))
                        guard !Task.isCancelled else { return }
                        await beginHold()
                    }
                }
            }
            .onEnded { _ in
                // 录音途中断线也要照常收尾；发不出去的文字会留在输入框里。
                if holding { endHold() } else if pressTask != nil {
                    pressTask?.cancel()
                    pressTask = nil
                    // 开始录音失败时只显示原因，不顺势弹出键盘。
                    if notice == nil || Date.now.timeIntervalSince(pressedAt) < 0.25 { startTyping() }
                }
            }
    }

    private func beginHold() async {
        notice = nil
        hint = nil
        holding = true
        aim = .send
        Haptic.impact(.medium)
        // 「附带原声」只在有会话时生效：语音要作为附件上传到这个会话。
        let started = await speech.start(keepAudio: session != nil && UserDefaults.standard.bool(forKey: VoiceSettings.keepAudioKey))
        if !started {
            holding = false
            notice = speech.error
            Haptic.error()
        } else if !holding {
            speech.cancel()
        }
    }

    private func endHold() {
        let target = aim
        let tooShort = Date.now.timeIntervalSince(pressedAt) < VoiceAim.minimumHold
        holding = false
        aim = .send
        pressTask = nil
        guard target != .cancel, !tooShort else {
            speech.cancel()
            if target != .cancel { hint = "说话时间太短，没有发送" }
            return
        }
        recognizing = true
        Task {
            let result = await speech.finish()
            recognizing = false
            if let audio = result.audio, let session {
                if let problem = await session.attachVoiceNote(audio) {
                    notice = problem
                    Haptic.error()
                    if !result.text.isEmpty { insert(result.text) }
                    return
                }
            } else if result.text.isEmpty {
                hint = "没有听清，再说一次"
                Haptic.error()
                return
            }
            if target == .edit { insert(result.text) } else { await send(result.text) }
        }
    }

    /// 把识别出的文字接在草稿后面，交给用户修改。
    private func insert(_ text: String) {
        draft = trimmed.isEmpty ? text : "\(draft)\(text)"
        startTyping()
    }

    private func startTyping() {
        typing = true
        DispatchQueue.main.async { focused = true }
    }

    private func send(_ text: String, queue: Bool = false) async {
        notice = nil
        if case .queued(let messageId) = editing {
            guard let session else { return }
            switch await session.editQueued(messageId, MessageQuote.join(quote?.text, text)) {
            case .saved: Haptic.success(); endEditing(); if !focused { typing = !draft.isEmpty }
            case .failed: Haptic.error()
            // 改的时候它已经开始处理：改好的文字留着，再点一次就作为新消息发送。
            case .started: editing = .resend; Haptic.error()
            }
            return
        }
        // 有附件没传完时，语音发送也要等附件；提示后保留这段话，不让它丢失。
        if session?.attachmentsBlocked == true {
            notice = "附件还在上传，传完后再发送。"
            if !text.isEmpty { draft = text; startTyping() }
            return
        }
        Haptic.impact(.light)
        if await onSend(MessageQuote.join(quote?.text, text), queue) {
            history.reset()
            quote = nil
            draft = ""
            if editing != nil { endEditing() }
            if !focused { typing = !draft.isEmpty }
        } else {
            Haptic.error()
            // 说出来的话没发成功时留在输入框里，不用重说。
            if !typing && !text.isEmpty { insert(text) }
        }
    }
}

private struct ListeningKey: Equatable {
    let holding: Bool
    let draft: String
}
