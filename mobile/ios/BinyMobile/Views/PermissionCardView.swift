import SwiftUI

struct PermissionCardView: View {
    let permission: TimelinePermission
    let model: SessionModel
    @State private var confirmation = ""
    @State private var reason = ""
    @State private var askingReason = false
    @State private var showsFull = false
    private static let previewLines = 6

    private var request: PermissionRequest { permission.request }
    private var confirmed: Bool { !request.requireFullYes || confirmation.trimmingCharacters(in: .whitespaces).lowercased() == "yes" }

    private var title: String {
        if request.riskLevel == "critical" || request.riskLevel == "high" { return "需要你确认这个高风险操作" }
        return request.command != nil ? "允许运行这条命令？" : request.targetPath != nil ? "允许访问这个位置？" : "允许这个操作？"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Label(title, systemImage: "hand.raised.fill")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Palette.amber)
            if let target = request.command ?? request.targetPath {
                Text(target)
                    .font(.footnote.monospaced())
                    .foregroundStyle(Palette.text)
                    .lineLimit(showsFull ? nil : Self.previewLines)
                    .textSelection(.enabled)
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Palette.inset, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                // 授权前要能看到完整内容：可能显示不全时给出展开入口。
                if !showsFull && (target.count > 160 || target.filter { $0 == "\n" }.count >= Self.previewLines) {
                    Button { withAnimation(.liquid) { showsFull = true } } label: {
                        Text("显示全部").font(.footnote.weight(.medium)).foregroundStyle(Palette.accent).tapTarget(alignment: .leading)
                    }
                    .buttonStyle(PressButtonStyle())
                    .padding(.vertical, -8)
                }
            }
            Text(request.reason ?? request.details).font(.subheadline).foregroundStyle(Palette.secondary).textSelection(.enabled)
            if let diff = request.diff ?? request.preview, !diff.isEmpty { DiffView(diff: diff) }
            if request.canRemember == false {
                Text("此操作按设置需要逐次确认。").font(.caption).foregroundStyle(.secondary)
            }
            if askingReason {
                TextField("说明拒绝原因…", text: $reason, axis: .vertical)
                    .lineLimit(1...4)
                    .textFieldStyle(.roundedBorder)
            } else if request.requireFullYes {
                TextField("输入 yes 确认此操作", text: $confirmation)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .textFieldStyle(.roundedBorder)
            }
            if askingReason {
                choices {
                    choice("取消") { askingReason = false; reason = "" }
                    choice("拒绝并说明", primary: true, disabled: reason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty) {
                        answer(approved: false, action: "deny_with_reason", scope: "once", message: reason.trimmingCharacters(in: .whitespacesAndNewlines))
                    }
                }
            } else {
                choices {
                    choice("拒绝") { answer(approved: false, action: "deny", scope: "once", message: nil) }
                    if request.canRemember != false {
                        choice("本会话都允许", disabled: !confirmed) { answer(approved: true, action: "allow_always", scope: request.alwaysScope, message: nil) }
                    }
                    choice("允许", primary: true, disabled: !confirmed) { answer(approved: true, action: "allow_once", scope: "once", message: nil) }
                }
                Button { askingReason = true } label: {
                    Text("拒绝并说明原因").font(.footnote).foregroundStyle(Palette.secondary).frame(maxWidth: .infinity, minHeight: 44)
                }
                .buttonStyle(PressButtonStyle())
                .disabled(model.busy)
                .padding(.vertical, -8)
            }
        }
        .padding(14)
        .background(Palette.card, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 22, style: .continuous).strokeBorder(Palette.orange.opacity(0.35), lineWidth: 1))
    }

    /// 一行放不下（大字号）时改成每个按钮一行。
    private func choices<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 8, content: content)
            VStack(spacing: 8, content: content)
        }
        .padding(.top, 2)
    }

    private func choice(_ title: String, primary: Bool = false, disabled: Bool = false, action: @escaping () -> Void) -> some View {
        let off = disabled || model.busy
        return Button(action: action) {
            Text(title)
                .font(.subheadline.weight(.semibold))
                .fixedSize()
                .foregroundStyle(primary && !off ? Palette.onAccent : off ? Palette.tertiary : Palette.text)
                .padding(.horizontal, 10)
                .frame(maxWidth: .infinity, minHeight: 46)
                .background(primary && !off ? Palette.accent : Palette.controlActive, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        }
        .buttonStyle(PressButtonStyle())
        .disabled(off)
    }

    private func answer(approved: Bool, action: String, scope: String, message: String?) {
        let typed = request.requireFullYes && approved ? confirmation.trimmingCharacters(in: .whitespaces) : nil
        if approved { Haptic.success() } else { Haptic.impact(.medium) }
        Task {
            await model.answerPermission(requestId: permission.requestId, approved: approved, action: action, scope: scope, message: message, confirmation: typed)
        }
    }
}
