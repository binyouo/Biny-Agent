import SwiftUI

/// 工具调用卡：标题行显示状态、桌面端同名的工具名与摘要；展开后显示命令输出、diff、参数与结果。
/// 待批准的授权卡放在折叠区外，与桌面端一致。
struct ToolCardView: View {
    let tool: TimelineTool
    let model: SessionModel
    @State private var expanded: Bool?

    private var isExpanded: Bool { expanded ?? tool.isActive }
    private var pendingPermission: TimelinePermission? {
        guard let permission = tool.permission, !permission.resolved else { return nil }
        return permission
    }

    private var summary: String? {
        if let command = tool.command?.command { return command }
        if let path = tool.path { return path }
        if let description = tool.description { return description }
        return nil
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button {
                withAnimation(.snappy) { expanded = !isExpanded }
            } label: {
                HStack(spacing: 8) {
                    ToolStatusIcon(status: tool.status)
                    Text(tool.displayName).font(.subheadline.weight(.medium)).foregroundStyle(.primary)
                    if let summary {
                        Text(summary).font(.caption.monospaced()).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
                    }
                    Spacer(minLength: 4)
                    if let duration = tool.durationMs { Text(formatDuration(duration)).font(.caption2).foregroundStyle(.tertiary) }
                    Image(systemName: "chevron.right")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(.tertiary)
                        .rotationEffect(.degrees(isExpanded ? 90 : 0))
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

            if isExpanded { ToolDetail(tool: tool, model: model) }

            if let permission = pendingPermission {
                PermissionCardView(permission: permission, model: model)
            } else if let permission = tool.permission {
                ResolvedPermissionLabel(permission: permission)
            }
        }
        .padding(12)
        .background(.quaternary.opacity(0.35), in: RoundedRectangle(cornerRadius: 12))
    }
}

struct ToolStatusIcon: View {
    let status: String

    var body: some View {
        switch status {
        case "running": ProgressView().controlSize(.mini).frame(width: 16)
        case "waiting": Image(systemName: "hand.raised.fill").foregroundStyle(Palette.amber).frame(width: 16)
        case "success": Image(systemName: "checkmark.circle.fill").foregroundStyle(Palette.green).frame(width: 16)
        case "failed": Image(systemName: "xmark.circle.fill").foregroundStyle(Palette.red).frame(width: 16)
        case "denied": Image(systemName: "nosign").foregroundStyle(Palette.red).frame(width: 16)
        case "cancelled", "aborted", "skipped": Image(systemName: "minus.circle").foregroundStyle(.secondary).frame(width: 16)
        default: Image(systemName: "circle.dotted").foregroundStyle(.secondary).frame(width: 16)
        }
    }
}

struct ToolDetail: View {
    let tool: TimelineTool
    let model: SessionModel

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let command = tool.command {
                CommandOutputView(command: command)
            }
            if let diff = tool.diff, !diff.isEmpty {
                DiffView(diff: diff)
            }
            if tool.command == nil && tool.diff == nil, let args = tool.args, args != .null, args != .object([:]) {
                CodeBlock(title: "参数", text: args.displayText)
            }
            if tool.command == nil, let result = tool.result, result != .null {
                CodeBlock(title: "结果", text: result.displayText)
            }
            if let error = tool.error {
                Text(error).font(.caption.monospaced()).foregroundStyle(Palette.red).textSelection(.enabled)
            }
            ForEach(tool.children ?? []) { child in
                ToolCardView(tool: child, model: model)
            }
        }
    }
}

struct CommandOutputView: View {
    let command: TimelineCommand

    private var output: String {
        let text = [command.stdout, command.stderr].filter { !$0.isEmpty }.joined(separator: "\n")
        return text.count > 6000 ? "…\n" + String(text.suffix(6000)) : text
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("$ \(command.command)").font(.caption.monospaced().weight(.medium)).textSelection(.enabled)
            if !output.isEmpty {
                ScrollView(.horizontal) {
                    Text(output).font(.caption2.monospaced()).textSelection(.enabled).fixedSize(horizontal: true, vertical: false)
                }
                .frame(maxHeight: 260)
            }
            if let code = command.exitCode {
                Text("退出码 \(code)").font(.caption2).foregroundStyle(code == 0 ? Palette.secondary : Palette.red)
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.raised, in: RoundedRectangle(cornerRadius: 8))
    }
}

struct DiffView: View {
    let diff: String

    private var lines: [String] {
        let all = diff.components(separatedBy: "\n")
        return all.count > 400 ? Array(all.prefix(400)) + ["…（其余 \(all.count - 400) 行请在电脑上查看）"] : all
    }

    var body: some View {
        ScrollView(.horizontal) {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                    Text(line.isEmpty ? " " : line)
                        .font(.caption2.monospaced())
                        .foregroundStyle(line.hasPrefix("+") && !line.hasPrefix("+++") ? Palette.green : line.hasPrefix("-") && !line.hasPrefix("---") ? Palette.red : line.hasPrefix("@@") ? Palette.blue : Palette.text)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(line.hasPrefix("+") && !line.hasPrefix("+++") ? Palette.green.opacity(0.1) : line.hasPrefix("-") && !line.hasPrefix("---") ? Palette.red.opacity(0.1) : Color.clear)
                }
            }
            .fixedSize(horizontal: true, vertical: false)
            .textSelection(.enabled)
        }
        .frame(maxHeight: 320)
        .padding(8)
        .background(Palette.raised, in: RoundedRectangle(cornerRadius: 8))
    }
}

struct CodeBlock: View {
    let title: String
    let text: String

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.caption2.weight(.medium)).foregroundStyle(.secondary)
            ScrollView(.horizontal) {
                Text(text.count > 4000 ? String(text.prefix(4000)) + "\n…" : text)
                    .font(.caption2.monospaced())
                    .textSelection(.enabled)
                    .fixedSize(horizontal: true, vertical: false)
            }
            .frame(maxHeight: 200)
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.raised, in: RoundedRectangle(cornerRadius: 8))
    }
}

struct ResolvedPermissionLabel: View {
    let permission: TimelinePermission

    private var label: String {
        switch permission.action {
        case "allow_always": return "已在本会话允许"
        case "allow_once": return "已允许一次"
        case "deny_with_reason": return "已拒绝并说明理由"
        case "deny": return "已拒绝"
        default: return permission.approved == true ? "已允许" : "已拒绝"
        }
    }

    var body: some View {
        Label(label, systemImage: permission.approved == true ? "checkmark.shield" : "xmark.shield")
            .font(.caption)
            .foregroundStyle(permission.approved == true ? Palette.green : Palette.red)
    }
}
