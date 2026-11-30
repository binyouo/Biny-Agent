import MarkdownUI
import SwiftUI

/// 一问一答回合；步骤顺序与桌面 MessageTimeline 一致。连续的工具调用（以及夹在其间的思考）
/// 收成一个「使用了 N 个工具」的叠放图标栈，展开后按顺序列出；待处理的授权始终显示在栈下方。
struct TurnView: View {
    let turn: TimelineTurn
    let model: SessionModel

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
        VStack(alignment: .leading, spacing: 16) {
            if !turn.user.isEmpty { UserBubble(text: turn.user, steering: false) }
            ForEach(segments) { segment in
                switch segment {
                case .user(_, let text, let steering): UserBubble(text: text, steering: steering)
                case .reasoning(_, let text, let live): ThoughtRow(text: text, live: live)
                case .assistant(_, let text): AssistantMarkdown(text: text)
                case .tools(_, let steps): ToolStackView(steps: steps, turnRunning: turn.isRunning, model: model)
                case .question(_, let tool): UserInputCardView(tool: tool, model: model)
                }
            }
            TurnFooter(turn: turn)
        }
    }
}

struct UserBubble: View {
    let text: String
    let steering: Bool

    var body: some View {
        VStack(alignment: .trailing, spacing: 4) {
            if steering { Text("↳ 补充本轮").font(.caption2).foregroundStyle(Palette.secondary) }
            Text(text)
                .font(.system(size: 17))
                .foregroundStyle(Palette.text)
                .textSelection(.enabled)
                .padding(.horizontal, 15)
                .padding(.vertical, 11)
                .background(RoundedRectangle(cornerRadius: 24, style: .continuous).fill(Palette.bubble))
                .overlay(RoundedRectangle(cornerRadius: 24, style: .continuous).strokeBorder(Palette.controlBorder, lineWidth: 0.75))
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.leading, 49)
    }
}

/// 回合开头的思考：圆形脑图标 + 「已思考」，点开看全文。主机不提供每段思考的耗时，所以不显示秒数。
struct ThoughtRow: View {
    let text: String
    let live: Bool
    @State private var expanded = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button { withAnimation(.snappy) { expanded.toggle() } } label: {
                HStack(spacing: 10) {
                    Image(systemName: "brain").font(.system(size: 13)).foregroundStyle(Palette.secondary)
                        .frame(width: 24, height: 24).background(Circle().fill(Palette.controlActive))
                    Text(live ? "思考中…" : "已思考").font(.system(size: 17)).foregroundStyle(Palette.text)
                    Image(systemName: expanded ? "chevron.up" : "chevron.down").font(.system(size: 13, weight: .semibold)).foregroundStyle(Palette.tertiary)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if expanded {
                Text(text).font(.system(size: 16)).foregroundStyle(Palette.secondary).textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading).padding(.leading, 34)
            }
        }
    }
}

/// 叠放工具图标栈。运行中默认展开，结束后默认收起；用户点过之后以用户选择为准。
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
                    Text("使用了 \(tools.count) 个工具").font(.system(size: 17, weight: .medium)).foregroundStyle(Palette.text)
                    Image(systemName: isExpanded ? "chevron.up" : "chevron.down").font(.system(size: 13, weight: .semibold)).foregroundStyle(Palette.tertiary)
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
                                    Text("已思考").font(.system(size: 17)).foregroundStyle(Palette.text)
                                    Text(content).font(.system(size: 16)).foregroundStyle(Palette.secondary).textSelection(.enabled)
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
                Text("+\(hidden)").font(.system(size: 12, weight: .semibold)).foregroundStyle(Palette.secondary)
                    .frame(minWidth: 32, minHeight: 25).background(Capsule().fill(Palette.controlActive))
                    .overlay(Capsule().strokeBorder(Palette.background, lineWidth: 1.5))
            }
            ForEach(shown) { step in
                Image(systemName: Self.icon(for: step)).font(.system(size: 12)).foregroundStyle(Palette.secondary)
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

/// 工具栈里的一行：状态、工具名与摘要；点开显示命令输出、diff、参数与结果。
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
                        Image(systemName: "xmark.circle").font(.system(size: 15)).foregroundStyle(Palette.toolError)
                    } else if tool.isActive {
                        ProgressView().controlSize(.mini)
                    }
                    Text(tool.displayName).font(.system(size: 17)).foregroundStyle(failed ? Palette.toolError : Palette.text).lineLimit(1).layoutPriority(1)
                    if let summary { Text(summary).font(.system(size: 17)).foregroundStyle(Palette.secondary).lineLimit(1) }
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
            .textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct TurnFooter: View {
    let turn: TimelineTurn

    var body: some View {
        switch turn.status {
        case "running":
            HStack(spacing: 8) { ProgressView().controlSize(.mini); Text("运行中") }.font(.caption).foregroundStyle(Palette.secondary)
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
