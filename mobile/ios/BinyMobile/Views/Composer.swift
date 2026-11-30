import SwiftUI
import UIKit

/// 底部单胶囊输入：默认「按住 说话」，点按切换成键盘输入；右侧「+」打开附件与模型菜单。
/// 按住说话松开即发送，按住时上滑取消。附件入口首版只展示，暂不可用。
struct VoiceComposer: View {
    let running: Bool
    let busy: Bool
    let modelLabel: String
    let onSend: (String) async -> Bool
    let onModel: () -> Void
    var onStop: (() -> Void)?

    @State private var typing = false
    @State private var draft = ""
    @FocusState private var focused: Bool
    @State private var speech = SpeechRecognizer()
    @State private var holding = false
    @State private var cancelling = false
    @State private var pressTask: Task<Void, Never>?
    @State private var notice: String?

    init(running: Bool, busy: Bool, modelLabel: String, onSend: @escaping (String) async -> Bool, onModel: @escaping () -> Void, onStop: (() -> Void)? = nil) {
        self.running = running
        self.busy = busy
        self.modelLabel = modelLabel
        self.onSend = onSend
        self.onModel = onModel
        self.onStop = onStop
    }

    private var canSend: Bool { !running && !busy }
    private var trimmed: String { draft.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        VStack(spacing: 8) {
            if holding { listeningCard }
            if let notice {
                Text(notice).font(.footnote).foregroundStyle(Palette.red).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 8)
            }
            HStack(spacing: 6) {
                if typing {
                    TextField("发消息给电脑上的 Biny", text: $draft, axis: .vertical)
                        .lineLimit(1...6)
                        .focused($focused)
                        .font(.system(size: 17))
                        .foregroundStyle(Palette.text)
                        .disabled(!canSend)
                        .padding(.vertical, 14)
                } else {
                    Text(running ? "正在运行…" : "按住 说话")
                        .font(.system(size: 17))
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
            .background(RoundedRectangle(cornerRadius: 26, style: .continuous).fill(Palette.control))
            .overlay(RoundedRectangle(cornerRadius: 26, style: .continuous).strokeBorder(Palette.controlBorder, lineWidth: 0.75))
            .shadow(color: .black.opacity(0.45), radius: 12, y: 8)
        }
        .padding(.horizontal, 16)
        .padding(.bottom, 8)
        .onChange(of: focused) { _, isFocused in
            if !isFocused && trimmed.isEmpty { typing = false }
        }
    }

    @ViewBuilder private var trailing: some View {
        if running, let onStop {
            Button(action: onStop) {
                Image(systemName: "stop.fill").font(.system(size: 14, weight: .bold)).foregroundStyle(.white)
                    .frame(width: 36, height: 36).background(Circle().fill(Palette.red))
            }
            .buttonStyle(.plain)
            .disabled(busy)
            .accessibilityLabel("停止")
        } else if typing && !trimmed.isEmpty {
            Button {
                let text = trimmed
                Task { await send(text) }
            } label: {
                Image(systemName: "arrow.up").font(.system(size: 16, weight: .semibold)).foregroundStyle(Palette.background)
                    .frame(width: 36, height: 36).background(Circle().fill(Palette.text))
            }
            .buttonStyle(.plain)
            .disabled(!canSend)
            .accessibilityLabel("发送")
        } else {
            Menu {
                Button("选择文件", systemImage: "folder") {}.disabled(true)
                Button("拍照", systemImage: "camera") {}.disabled(true)
                Button("照片和视频", systemImage: "photo.on.rectangle") {}.disabled(true)
                Divider()
                Button(modelLabel, systemImage: "cpu", action: onModel)
            } label: {
                Image(systemName: "plus").font(.system(size: 22, weight: .regular)).foregroundStyle(Palette.text)
                    .frame(width: 36, height: 36)
            }
            .menuOrder(.fixed)
            .accessibilityLabel("附件与模型")
        }
    }

    private var listeningCard: some View {
        VStack(spacing: 6) {
            Text(speech.transcript.isEmpty ? "正在听…" : speech.transcript)
                .font(.system(size: 17))
                .foregroundStyle(Palette.text)
                .frame(maxWidth: .infinity, alignment: .leading)
            Text(cancelling ? "松开取消" : "松开发送，上滑取消")
                .font(.footnote)
                .foregroundStyle(cancelling ? Palette.red : Palette.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(16)
        .background(RoundedRectangle(cornerRadius: 22, style: .continuous).fill(cancelling ? Palette.red.opacity(0.18) : Palette.control))
    }

    /// 按下 0.25 秒后开始录音；在此之前抬起算点按，切换成键盘输入。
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
        let started = await speech.start()
        if !started {
            holding = false
            pressTask = nil
            notice = speech.error
        } else if !holding {
            // 权限弹窗期间手指已经抬起：这次录音作废。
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
            let text = await speech.finish()
            if !text.isEmpty { await send(text) }
        }
    }

    private func startTyping() {
        typing = true
        DispatchQueue.main.async { focused = true }
    }

    private func send(_ text: String) async {
        notice = nil
        if await onSend(text) {
            draft = ""
            if !focused { typing = false }
        }
    }
}
