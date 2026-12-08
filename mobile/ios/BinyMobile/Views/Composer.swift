import PhotosUI
import SwiftUI
import UIKit

/// 按住说话松开即发送，按住时上滑取消。运行中照常输入，消息排在当前回合之后发送，有草稿时右侧是发送、否则是停止。
/// 选好的附件立即上传到电脑，显示在输入框上方，随下一条消息发送；只有附件没有文字也可以发送。
struct VoiceComposer: View {
    let running: Bool
    let busy: Bool
    let modelLabel: String
    let onSend: (String) async -> Bool
    let onModel: () -> Void
    var onStop: (() -> Void)?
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
    @State private var cancelling = false
    @State private var pressTask: Task<Void, Never>?
    @State private var notice: String?
    @State private var showPhotos = false
    @State private var photoItems: [PhotosPickerItem] = []
    @State private var showCamera = false
    @State private var showFiles = false
    @State private var history = HistoryCursor()
    @State private var swipeStart: Date?

    init(running: Bool, busy: Bool, modelLabel: String, draftRequest: DraftRequest? = nil, sheetZoom: Namespace.ID? = nil, session: SessionModel? = nil,
         onSend: @escaping (String) async -> Bool, onModel: @escaping () -> Void, onStop: (() -> Void)? = nil) {
        self.draftRequest = draftRequest
        self.sheetZoom = sheetZoom
        self.session = session
        self.running = running
        self.busy = busy
        self.modelLabel = modelLabel
        self.onSend = onSend
        self.onModel = onModel
        self.onStop = onStop
    }

    private var canSend: Bool { !busy }
    private var hasAttachments: Bool { !(session?.attachments.isEmpty ?? true) }
    private var hasDraft: Bool { (typing && !trimmed.isEmpty) || hasAttachments }
    private var remainingSlots: Int { SessionModel.maxAttachments - (session?.attachments.count ?? 0) }
    /// 右侧按钮在发送、停止和「+」之间切换时按这个值做过渡。
    private var trailingKind: Int { hasDraft ? 0 : running && onStop != nil ? 1 : 2 }
    private var trimmed: String { draft.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        VStack(spacing: 8) {
            if holding { listeningCard.transition(.move(edge: .bottom).combined(with: .opacity)) }
            if let session, hasAttachments { AttachmentTray(session: session) }
            if let notice {
                Text(notice).font(.footnote).foregroundStyle(Palette.red).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 8)
                    .transition(.opacity)
            }
            HStack(spacing: 6) {
                if typing {
                    TextField(running ? "运行中，消息会排在这一轮之后" : "发消息给电脑上的 Biny", text: $draft, axis: .vertical)
                        .lineLimit(1...6)
                        .focused($focused)
                        .font(.body)
                        .foregroundStyle(Palette.text)
                        .disabled(!canSend)
                        .padding(.vertical, 14)
                        .simultaneousGesture(historySwipe)
                } else {
                    Text(running ? "按住 说话，排在这一轮之后" : "按住 说话")
                        .font(.body)
                        .foregroundStyle(Palette.tertiary)
                        .frame(maxWidth: .infinity, minHeight: 52, alignment: .leading)
                        .contentShape(Rectangle())
                        .gesture(holdGesture)
                        .accessibilityLabel("按住说话，点按打字")
                        .accessibilityAction { startTyping() }
                }
                trailing
            }
            .padding(.leading, 20)
            .padding(.trailing, 8)
            .frame(minHeight: 52)
            .glassSurface(RoundedRectangle(cornerRadius: 26, style: .continuous))
            .intelligenceGlow(running, in: RoundedRectangle(cornerRadius: 26, style: .continuous))
        }
        .padding(.horizontal, 16)
        .padding(.bottom, 8)
        .readableWidth()
        .animation(.liquid, value: holding)
        .animation(.liquid, value: cancelling)
        .animation(.liquid, value: typing)
        .animation(.liquid, value: trailingKind)
        .animation(.liquid, value: notice)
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
            if request.quoting {
                let quote = request.text.split(separator: "\n", omittingEmptySubsequences: false).map { "> \($0)" }.joined(separator: "\n")
                let existing = draft.trimmingCharacters(in: .whitespacesAndNewlines)
                draft = existing.isEmpty ? "\(quote)\n\n" : "\(existing)\n\n\(quote)\n\n"
            } else {
                draft = request.text
            }
            startTyping()
        }
        .onChange(of: focused) { _, isFocused in
            if !isFocused && trimmed.isEmpty { typing = false }
        }
        // 每次改动都存成这条对话的草稿；换页、退到后台或被系统关掉后回来接着写。只在输入框为空时恢复，不覆盖正在写的内容。
        .onChange(of: draft) { _, text in session?.saveDraft(text) }
        .task(id: session?.sessionId) {
            guard draft.isEmpty, let saved = session?.savedDraft else { return }
            draft = saved
            typing = true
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
                UISelectionFeedbackGenerator().selectionChanged()
            }
    }

    @ViewBuilder private var trailing: some View {
        if hasDraft {
            HStack(spacing: 2) {
                // 已有附件时仍可以继续添加。
                if hasAttachments { plusMenu }
                Button {
                    let text = typing ? trimmed : ""
                    Task { await send(text) }
                } label: {
                    Image(systemName: "arrow.up").font(.callout.weight(.semibold)).foregroundStyle(Palette.background)
                        .frame(width: 36, height: 36).background(Circle().fill(Palette.text))
                }
                .buttonStyle(.plain)
                // 附件没传完时不能发送，避免消息先于附件发出。
                .disabled(!canSend || session?.attachmentsBlocked == true)
                .accessibilityLabel("发送")
            }
            .transition(.scale.combined(with: .opacity))
        } else if running, let onStop {
            Button(action: onStop) {
                Image(systemName: "stop.fill").font(.subheadline.weight(.bold)).foregroundStyle(.white)
                    .frame(width: 36, height: 36).background(Circle().fill(Palette.red))
            }
            .buttonStyle(.plain)
            .disabled(busy)
            .accessibilityLabel("停止")
            .transition(.scale.combined(with: .opacity))
        } else {
            plusMenu.transition(.scale.combined(with: .opacity))
        }
    }

    private var plusMenu: some View {
        Menu {
            Group {
                Button("选择文件", systemImage: "folder") { showFiles = true }
                if CameraPicker.available { Button("拍照", systemImage: "camera") { showCamera = true } }
                Button("照片和视频", systemImage: "photo.on.rectangle") { showPhotos = true }
            }
            .disabled(session == nil || busy || remainingSlots <= 0)
            Divider()
            Button(modelLabel, systemImage: "cpu", action: onModel)
        } label: {
            Image(systemName: "plus").font(.title2).foregroundStyle(Palette.text)
                .frame(width: 36, height: 36)
        }
        .menuOrder(.fixed)
        .sheetZoomSource("model", in: sheetZoom, cornerRadius: 18)
        .accessibilityLabel("附件与模型")
    }

    private func add(_ picked: PickedAttachment) {
        guard let session else { return }
        if let problem = session.attach(name: picked.name, mimeType: picked.mimeType, data: picked.data, thumbnail: picked.thumbnail) { notice = problem }
    }

    private var listeningCard: some View {
        VStack(spacing: 6) {
            Text(speech.transcript.isEmpty ? "正在听…" : speech.transcript)
                .font(.body)
                .foregroundStyle(Palette.text)
                .frame(maxWidth: .infinity, alignment: .leading)
            Text(cancelling ? "松开取消" : "松开发送，上滑取消")
                .font(.footnote)
                .foregroundStyle(cancelling ? Palette.red : Palette.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(16)
        .background(RoundedRectangle(cornerRadius: 22, style: .continuous).fill(Palette.red.opacity(cancelling ? 0.18 : 0)))
        .glassSurface(RoundedRectangle(cornerRadius: 22, style: .continuous))
    }

    private var holdGesture: some Gesture {
        DragGesture(minimumDistance: 0)
            .onChanged { value in
                guard canSend else { return }
                if holding {
                    cancelling = value.translation.height < -60
                } else if pressTask == nil {
                    pressTask = Task { @MainActor in
                        try? await Task.sleep(for: .milliseconds(250))
                        guard !Task.isCancelled else { return }
                        await beginHold()
                    }
                }
            }
            .onEnded { _ in
                guard canSend else { return }
                if holding { endHold() } else {
                    pressTask?.cancel()
                    pressTask = nil
                    startTyping()
                }
            }
    }

    private func beginHold() async {
        notice = nil
        holding = true
        cancelling = false
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        // 「附带原声」只在有会话时生效：语音要作为附件上传到这个会话。
        let started = await speech.start(keepAudio: session != nil && UserDefaults.standard.bool(forKey: VoiceSettings.keepAudioKey))
        if !started {
            holding = false
            pressTask = nil
            notice = speech.error
        } else if !holding {
            speech.cancel()
        }
    }

    private func endHold() {
        let discard = cancelling
        holding = false
        cancelling = false
        pressTask = nil
        Task {
            if discard { speech.cancel(); return }
            let result = await speech.finish()
            if let audio = result.audio, let session {
                if let problem = await session.attachVoiceNote(audio) {
                    notice = problem
                    if !result.text.isEmpty { draft = result.text; startTyping() }
                    return
                }
                await send(result.text)
            } else if !result.text.isEmpty {
                await send(result.text)
            }
        }
    }

    private func startTyping() {
        typing = true
        DispatchQueue.main.async { focused = true }
    }

    private func send(_ text: String) async {
        notice = nil
        // 有附件没传完时，语音发送也要等附件；提示后保留这段话，不让它丢失。
        if session?.attachmentsBlocked == true {
            notice = "附件还在上传，传完后再发送。"
            if !text.isEmpty { draft = text; startTyping() }
            return
        }
        if await onSend(text) {
            history.reset()
            draft = ""
            if !focused { typing = false }
        }
    }
}
