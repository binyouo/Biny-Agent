import AVFoundation
import MarkdownUI
import SwiftUI
import Translation
import UIKit

struct TurnView: View {
    @Environment(AppModel.self) private var app
    let turn: TimelineTurn
    let model: SessionModel
    var onReveal: ((String) -> Void)?

    /// 表情回应只在个人助手主对话里开。
    private var reactionsOn: Bool { app.hostPersonalPages && model.sessionId == app.personalSessionId }

    private enum Segment: Identifiable {
        case user(id: String, text: String, steering: Bool)
        case reasoning(id: String, text: String, live: Bool)
        case assistant(id: String, text: String)
        case tools(id: String, steps: [TimelineStep])
        case question(id: String, tool: TimelineTool)

        var id: String {
            switch self {
            case .user(let id, _, _), .reasoning(let id, _, _), .assistant(let id, _), .tools(let id, _), .question(let id, _): return id
            }
        }
    }

    private var segments: [Segment] {
        var result: [Segment] = []
        var group: [TimelineStep] = []
        func flush() {
            if let first = group.first { result.append(.tools(id: first.id, steps: group)); group = [] }
        }
        for step in turn.steps {
            switch step {
            case .reasoning(let id, let content, let completed):
                guard !content.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { continue }
                if group.isEmpty { result.append(.reasoning(id: id, text: content, live: turn.isRunning && completed != true)) } else { group.append(step) }
            case .assistant(let id, let content, _):
                guard !content.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { continue }
                flush()
                result.append(.assistant(id: id, text: content))
            case .tool(let id, let tool):
                if tool.tool == "AskUserQuestion" { flush(); result.append(.question(id: id, tool: tool)) } else { group.append(step) }
            case .user(let id, let content, let delivery):
                flush()
                result.append(.user(id: id, text: content, steering: delivery == "steer"))
            }
        }
        flush()
        if !result.contains(where: { if case .assistant = $0 { return true } else { return false } }), !turn.assistant.isEmpty {
            result.append(.assistant(id: "\(turn.id)-final", text: turn.assistant))
        }
        return result
    }

    var body: some View {
        let segments = self.segments
        VStack(alignment: .leading, spacing: 16) {
            // 后台贴回的结论：标出来源和时间，回应的是你哪句话。
            if let notice = turn.notice {
                VStack(alignment: .leading, spacing: 4) {
                    Label(turn.timestamp.map { "\(notice.label) · \(RelativeTime.clock($0))" } ?? notice.label, systemImage: "tray.and.arrow.down")
                    if let reply = notice.replyTo {
                        Button { onReveal?(reply.messageId) } label: {
                            Label("回复自「\(reply.text)」", systemImage: "arrow.turn.down.right").lineLimit(1)
                        }.buttonStyle(.plain).foregroundStyle(Palette.secondary)
                    }
                }
                .font(.caption)
                .foregroundStyle(Palette.secondary)
            } else if turn.automated == true {
                // 定时触发的轮次，用户消息是内部提示词：不显示成用户气泡，只标出触发时间。
                Label(turn.timestamp.map { "定时触发 · \(RelativeTime.clock($0))" } ?? "定时触发", systemImage: "clock")
                    .font(.caption)
                    .foregroundStyle(Palette.secondary)
            } else if !turn.user.isEmpty || !(turn.userAttachments ?? []).isEmpty {
                UserBubble(text: turn.user, steering: false, model: model, attachments: turn.userAttachments ?? [])
                if reactionsOn { ReactionRow(messageId: turn.userMessageId, reactions: turn.userReactions ?? [], fromUser: true, model: model).padding(.top, -10) }
            }
            ForEach(segments) { segment in
                Group {
                    switch segment {
                    case .user(_, let text, let steering): UserBubble(text: text, steering: steering, model: model)
                    case .reasoning(_, let text, let live): ThoughtRow(text: text, live: live)
                    case .assistant(_, let text): AssistantMarkdown(text: text).messageActions(text, fromUser: false, model: model)
                    case .tools(_, let steps): ToolStackView(steps: steps, turnRunning: turn.isRunning, model: model)
                    case .question(_, let tool): UserInputCardView(tool: tool, model: model)
                    }
                }
                .transition(.messageAppear)
            }
            if reactionsOn && !turn.isRunning && !turn.assistant.isEmpty {
                ReactionRow(messageId: turn.assistantMessageId, reactions: turn.assistantReactions ?? [], fromUser: false, model: model).padding(.top, -8)
            }
            TurnFooter(turn: turn)
        }
        // 只在回合进行中给新出现的思考、工具、回复加过渡；打开历史对话时直接呈现。
        .animation(turn.isRunning ? .easeOut(duration: 0.3) : nil, value: segments.map(\.id))
    }
}

struct UserBubble: View {
    let text: String
    let steering: Bool
    let model: SessionModel
    var attachments: [AttachmentRef] = []

    var body: some View {
        VStack(alignment: .trailing, spacing: 4) {
            if steering { Text("↳ 补充本轮").font(.caption2).foregroundStyle(Palette.secondary) }
            ForEach(attachments, id: \.path) { AttachmentChip(attachment: $0, model: model) }
            if !text.isEmpty { bubble }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.leading, 49)
    }

    private var bubble: some View {
            Text(text)
                .font(.body)
                .foregroundStyle(Palette.text)
                .padding(.horizontal, 15)
                .padding(.vertical, 11)
                .background(RoundedRectangle(cornerRadius: 24, style: .continuous).fill(Palette.bubble)
                    .overlay(RoundedRectangle(cornerRadius: 24, style: .continuous).fill(Palette.userBubble)))
                .overlay(RoundedRectangle(cornerRadius: 24, style: .continuous).strokeBorder(Palette.controlBorder, lineWidth: 0.75))
                // 只把气泡本身抬起来，不带上左侧留白。
                .contentShape(.contextMenuPreview, RoundedRectangle(cornerRadius: 24, style: .continuous))
                .messageActions(text, fromUser: true, model: model)
    }
}

/// 用户消息里的附件：图片按需向电脑读取缩略图，读到前和读不到时与其它附件一样显示图标和文件名。
struct AttachmentChip: View {
    let attachment: AttachmentRef
    let model: SessionModel
    @State private var loaded: UIImage?

    var body: some View {
        content
            .task(id: "\(attachment.path)\n\(model.openGeneration)") {
                guard attachment.isImage, loaded == nil, let image = await model.thumbnail(for: attachment) else { return }
                loaded = image
            }
    }

    @ViewBuilder private var content: some View {
        if let image = loaded ?? model.cachedThumbnail(for: attachment) {
            Image(uiImage: image)
                .resizable()
                .scaledToFill()
                .frame(width: 132, height: 132)
                .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
                .accessibilityLabel("图片 \(attachment.name)")
        } else {
            HStack(spacing: 8) {
                Image(systemName: attachment.isImage ? "photo" : "doc").font(.subheadline).foregroundStyle(Palette.secondary)
                VStack(alignment: .leading, spacing: 1) {
                    Text(attachment.name).font(.subheadline).foregroundStyle(Palette.text).lineLimit(1).truncationMode(.middle)
                    if let size = attachment.size {
                        Text(ByteCountFormatter.string(fromByteCount: Int64(size), countStyle: .file)).font(.caption).foregroundStyle(Palette.secondary)
                    }
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Palette.bubble))
            .accessibilityElement(children: .combine)
        }
    }
}

struct ThoughtRow: View {
    let text: String
    let live: Bool
    @State private var expanded = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button { withAnimation(.snappy) { expanded.toggle() } } label: {
                HStack(spacing: 10) {
                    Image(systemName: "brain").font(.footnote).foregroundStyle(Palette.secondary)
                        .frame(width: 24, height: 24).background(Circle().fill(Palette.controlActive))
                    Text(live ? "思考中…" : "已思考").font(.body).foregroundStyle(live ? Palette.secondary : Palette.text).shimmering(live)
                    Image(systemName: expanded ? "chevron.up" : "chevron.down").font(.footnote.weight(.semibold)).foregroundStyle(Palette.tertiary)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if expanded {
                Text(text).font(.callout).foregroundStyle(Palette.secondary).textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading).padding(.leading, 34)
            }
        }
    }
}

struct ToolStackView: View {
    let steps: [TimelineStep]
    let turnRunning: Bool
    let model: SessionModel
    @State private var expanded: Bool?

    private var tools: [TimelineTool] { steps.compactMap { if case .tool(_, let tool) = $0 { return tool } else { return nil } } }
    private var isExpanded: Bool { expanded ?? (turnRunning || tools.contains(where: \.isActive)) }
    private var pending: [TimelineTool] { tools.filter { $0.permission.map { !$0.resolved } == true } }
    private static let visibleIcons = 8

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Button { withAnimation(.snappy) { expanded = !isExpanded } } label: {
                HStack(spacing: 10) {
                    iconStack
                    Text("使用了 \(tools.count) 个工具").font(.body.weight(.medium)).foregroundStyle(Palette.text)
                    Image(systemName: isExpanded ? "chevron.up" : "chevron.down").font(.footnote.weight(.semibold)).foregroundStyle(Palette.tertiary)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("使用了 \(tools.count) 个工具，\(isExpanded ? "点按收起" : "点按展开")")

            if isExpanded {
                HStack(alignment: .top, spacing: 16) {
                    Rectangle().fill(Palette.traceLine).frame(width: 1)
                    VStack(alignment: .leading, spacing: 10) {
                        ForEach(steps) { step in
                            switch step {
                            case .tool(_, let tool): TraceToolRow(tool: tool, model: model)
                            case .reasoning(_, let content, _):
                                VStack(alignment: .leading, spacing: 4) {
                                    Text("已思考").font(.body).foregroundStyle(Palette.text)
                                    Text(content).font(.callout).foregroundStyle(Palette.secondary).textSelection(.enabled)
                                }
                            default: EmptyView()
                            }
                        }
                    }
                }
                .padding(.leading, 12)
            }

            ForEach(pending) { tool in
                if let permission = tool.permission { PermissionCardView(permission: permission, model: model) }
            }
        }
    }

    private var iconStack: some View {
        let shown = Array(steps.suffix(Self.visibleIcons))
        let hidden = steps.count - shown.count
        return HStack(spacing: -8) {
            if hidden > 0 {
                Text("+\(hidden)").font(.caption.weight(.semibold)).foregroundStyle(Palette.secondary)
                    .frame(minWidth: 32, minHeight: 25).background(Capsule().fill(Palette.controlActive))
                    .overlay(Capsule().strokeBorder(Palette.background, lineWidth: 1.5))
            }
            ForEach(shown) { step in
                Image(systemName: Self.icon(for: step)).font(.caption).foregroundStyle(Palette.secondary)
                    .frame(width: 25, height: 25)
                    .background(Circle().fill(Palette.controlActive))
                    .overlay(Circle().strokeBorder(Palette.background, lineWidth: 1.5))
            }
        }
    }

    private static func icon(for step: TimelineStep) -> String {
        guard case .tool(_, let tool) = step else { return "brain" }
        if tool.status == "failed" || tool.status == "denied" { return "xmark" }
        if tool.command != nil { return "terminal" }
        if tool.diff != nil { return "pencil" }
        return "wrench.adjustable"
    }
}

struct TraceToolRow: View {
    let tool: TimelineTool
    let model: SessionModel
    @State private var expanded = false

    private var failed: Bool { tool.status == "failed" || tool.status == "denied" }
    private var summary: String? { tool.command?.command ?? tool.path ?? tool.description }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button { withAnimation(.snappy) { expanded.toggle() } } label: {
                HStack(spacing: 8) {
                    if failed {
                        Image(systemName: "xmark.circle").font(.subheadline).foregroundStyle(Palette.toolError)
                    } else if tool.isActive {
                        ProgressView().controlSize(.mini)
                    }
                    Text(tool.displayName).font(.body).foregroundStyle(failed ? Palette.toolError : Palette.text).lineLimit(1).layoutPriority(1)
                    if let summary { Text(summary).font(.body).foregroundStyle(Palette.secondary).lineLimit(1) }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if expanded { ToolDetail(tool: tool, model: model) }
        }
    }
}

struct AssistantMarkdown: View {
    let text: String

    var body: some View {
        Markdown(text)
            .markdownTheme(.basic)
            .foregroundStyle(Palette.text)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct TurnFooter: View {
    let turn: TimelineTurn

    var body: some View {
        switch turn.status {
        case "running":
            Text(turn.steps.isEmpty && turn.assistant.isEmpty ? "思考中…" : "运行中…").font(.caption).foregroundStyle(Palette.secondary).shimmering(true)
        case "waiting_permission":
            Label("等待你的授权", systemImage: "hand.raised.fill").font(.caption).foregroundStyle(Palette.amber)
        case "failed":
            Label(turn.error ?? "生成失败", systemImage: "xmark.octagon.fill").font(.caption).foregroundStyle(Palette.toolError)
        case "cancelled", "aborted":
            Label("已停止", systemImage: "stop.circle").font(.caption).foregroundStyle(Palette.secondary)
        case "incomplete", "blocked":
            Label(turn.error ?? "未完成", systemImage: "exclamationmark.circle").font(.caption).foregroundStyle(Palette.amber)
        default:
            EmptyView()
        }
    }
}

func formatDuration(_ milliseconds: Double) -> String {
    let seconds = milliseconds / 1000
    if seconds < 60 { return String(format: "%.1fs", seconds) }
    return "\(Int(seconds) / 60)m \(Int(seconds) % 60)s"
}

// MARK: - 长按消息

extension View {
    /// 长按消息弹出系统菜单：引用、（自己的消息）编辑后重发与再发一次、复制、选择文本、分享、翻译、朗读。
    /// 主机没有单条消息的删除、重新生成和表情回应，所以菜单里不放这些。
    func messageActions(_ text: String, fromUser: Bool, model: SessionModel) -> some View {
        modifier(MessageActions(text: text, fromUser: fromUser, model: model))
    }
}

private struct MessageActions: ViewModifier {
    @Environment(AppModel.self) private var app
    let text: String
    let fromUser: Bool
    let model: SessionModel
    @State private var selecting = false
    @State private var translating = false

    /// 朗读和翻译用去掉 Markdown 标记后的纯文本；复制、分享与引用保留原文。
    private var plain: String {
        (try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))).map { String($0.characters) } ?? text
    }

    func body(content: Content) -> some View {
        Group {
            if fromUser {
                content.contextMenu { items }
            } else {
                // 回复可能很长，预览只取开头一段，避免整条回复被抬起来缩成一团。
                content.contextMenu { items } preview: {
                    Text(plain)
                        .font(.body)
                        .foregroundStyle(Palette.text)
                        .lineLimit(14)
                        .padding(16)
                        .frame(width: 320, alignment: .leading)
                        .background(Palette.raised)
                }
            }
        }
        .sheet(isPresented: $selecting) { SelectTextSheet(text: text) }
        .modifier(TranslationPresenter(isPresented: $translating, text: plain))
    }

    @ViewBuilder private var items: some View {
        Section {
            Button("引用", systemImage: "text.quote") { model.requestDraft(text, quoting: true) }
            if fromUser {
                Button("编辑后重发", systemImage: "pencil") { model.requestDraft(text, quoting: false) }
                Button("再发一次", systemImage: "arrow.clockwise") { Task { _ = await model.send(text) } }
                    .disabled(model.busy || app.phase != .connected)
            }
        }
        Section {
            Button("复制", systemImage: "doc.on.doc") { UIPasteboard.general.string = text }
            Button("选择文本", systemImage: "character.cursor.ibeam") { selecting = true }
            ShareLink(item: text) { Label("分享", systemImage: "square.and.arrow.up") }
            if TranslationPresenter.available {
                Button("翻译", systemImage: "translate") { translating = true }
            }
            if MessageSpeaker.shared.speaking {
                Button("停止朗读", systemImage: "speaker.slash") { MessageSpeaker.shared.stop() }
            } else {
                Button("朗读", systemImage: "speaker.wave.2") { MessageSpeaker.shared.speak(plain) }
            }
        }
    }
}

/// 系统翻译面板（iOS 17.4 起），在本机翻译，不经过电脑。
private struct TranslationPresenter: ViewModifier {
    @Binding var isPresented: Bool
    let text: String

    static var available: Bool {
        if #available(iOS 17.4, *) { return true } else { return false }
    }

    @ViewBuilder func body(content: Content) -> some View {
        if #available(iOS 17.4, *) {
            content.translationPresentation(isPresented: $isPresented, text: text)
        } else {
            content
        }
    }
}

/// 选择文本：只读文本视图，可以拖动选中任意一段再复制或查询。
private struct SelectTextSheet: View {
    let text: String

    var body: some View {
        NavigationStack {
            SelectableText(text: text)
                .navigationTitle("选择文本")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .confirmationAction) { SheetDoneButton() } }
        }
        .presentationDetents([.medium, .large])
    }
}

private struct SelectableText: UIViewRepresentable {
    let text: String

    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.isEditable = false
        view.isSelectable = true
        view.backgroundColor = .clear
        view.font = .preferredFont(forTextStyle: .body)
        view.adjustsFontForContentSizeCategory = true
        view.textColor = .label
        view.textContainerInset = UIEdgeInsets(top: 16, left: 12, bottom: 24, right: 12)
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        if view.text != text { view.text = text }
    }
}

/// 朗读消息：同一时间只读一条，开始新的一条会打断上一条。
/// 录音时语音识别把音频会话切到录音，这里朗读前切回播放，静音开关打开时也能听到。
@MainActor
@Observable
final class MessageSpeaker: NSObject, AVSpeechSynthesizerDelegate {
    static let shared = MessageSpeaker()
    private(set) var speaking = false
    private let synthesizer = AVSpeechSynthesizer()

    private override init() {
        super.init()
        synthesizer.delegate = self
    }

    func speak(_ text: String) {
        synthesizer.stopSpeaking(at: .immediate)
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio, options: .duckOthers)
        try? AVAudioSession.sharedInstance().setActive(true)
        speaking = true
        synthesizer.speak(AVSpeechUtterance(string: text))
    }

    func stop() {
        synthesizer.stopSpeaking(at: .immediate)
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        Task { @MainActor in self.finished() }
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
        Task { @MainActor in self.finished() }
    }

    private func finished() {
        guard !synthesizer.isSpeaking else { return }
        speaking = false
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
}
