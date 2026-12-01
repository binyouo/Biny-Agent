import SwiftUI

/// 与桌面 ToolPermission 相同的处理：拒绝、拒绝并说明理由、允许一次、本会话允许；
/// 高风险操作须输入 yes，按设置需要逐次确认的请求不提供本会话允许。
struct PermissionCardView: View {
    let permission: TimelinePermission
    let model: SessionModel
    @State private var confirmation = ""
    @State private var reason = ""
    @State private var askingReason = false

    private var request: PermissionRequest { permission.request }
    private var confirmed: Bool { !request.requireFullYes || confirmation.trimmingCharacters(in: .whitespaces).lowercased() == "yes" }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Label(request.riskLevel == "critical" || request.riskLevel == "high" ? "需要你确认这个高风险操作" : "需要你的授权", systemImage: "hand.raised.fill")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Palette.amber)
            if let target = request.command ?? request.targetPath {
                Text(target)
                    .font(.caption.monospaced())
                    .textSelection(.enabled)
                    .padding(8)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Palette.raised, in: RoundedRectangle(cornerRadius: 8))
            }
            Text(request.reason ?? request.details).font(.callout).foregroundStyle(.secondary).textSelection(.enabled)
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
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) { actions }
                VStack(alignment: .leading, spacing: 8) { actions }
            }
        }
        .padding(12)
        .background(Palette.amber.opacity(0.08), in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Palette.amber.opacity(0.3), lineWidth: 0.75))
    }

    @ViewBuilder private var actions: some View {
        if askingReason {
            Button("取消") { askingReason = false; reason = "" }.buttonStyle(.bordered)
            Button("提交拒绝理由", role: .destructive) {
                answer(approved: false, action: "deny_with_reason", scope: "once", message: reason.trimmingCharacters(in: .whitespacesAndNewlines))
            }
            .buttonStyle(.borderedProminent)
            .disabled(model.busy || reason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        } else {
            Button("拒绝", role: .destructive) { answer(approved: false, action: "deny", scope: "once", message: nil) }
                .buttonStyle(.bordered).disabled(model.busy)
            Button("说明理由") { askingReason = true }
                .buttonStyle(.bordered).disabled(model.busy)
            Button("允许一次") { answer(approved: true, action: "allow_once", scope: "once", message: nil) }
                .buttonStyle(.borderedProminent).disabled(model.busy || !confirmed)
            if request.canRemember != false {
                Button("本会话允许") { answer(approved: true, action: "allow_always", scope: request.alwaysScope, message: nil) }
                    .buttonStyle(.bordered).disabled(model.busy || !confirmed)
            }
        }
    }

    private func answer(approved: Bool, action: String, scope: String, message: String?) {
        let typed = request.requireFullYes && approved ? confirmation.trimmingCharacters(in: .whitespaces) : nil
        Task {
            await model.answerPermission(requestId: permission.requestId, approved: approved, action: action, scope: scope, message: message, confirmation: typed)
        }
    }
}
