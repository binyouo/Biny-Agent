import SwiftUI

/// agent 提问（AskUserQuestion）：与桌面 UserInputCard 相同，可选项或自填回答，也可以跳过。
struct UserInputCardView: View {
    let tool: TimelineTool
    let model: SessionModel
    @State private var selected: [String: Set<String>] = [:]
    @State private var texts: [String: String] = [:]

    private var questions: [UserInputQuestion] {
        guard let raw = tool.args?["questions"] else { return [] }
        return (try? raw.decode([UserInputQuestion].self)) ?? []
    }
    /// 与桌面一致：已有回答或授权未处理时都不接受新回答。
    private var response: JSONValue? { tool.result?["response"] }
    private var pending: Bool { tool.isActive && response == nil && tool.permission.map(\.resolved) != false }
    private var answers: [UserInputAnswer]? { try? response?["answers"]?.decode([UserInputAnswer].self) }
    private var statusLabel: String {
        if pending { return "等待你的回答" }
        if response?["status"]?.string == "answered" { return "已回答" }
        if response?["status"]?.string == "skipped" { return "已跳过" }
        return tool.permission.map(\.resolved) == false ? "等待确认" : "提问已结束"
    }
    private var canSubmit: Bool {
        !questions.isEmpty && questions.allSatisfy { !(selected[$0.id] ?? []).isEmpty || !(texts[$0.id] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Label(statusLabel, systemImage: pending ? "questionmark.bubble" : "checkmark.bubble")
                .font(.subheadline.weight(.semibold))
            ForEach(questions) { question in
                VStack(alignment: .leading, spacing: 6) {
                    Text(question.question).font(.callout.weight(.medium))
                    ForEach(question.options ?? [], id: \.label) { option in
                        Button { toggle(option.label, in: question) } label: {
                            HStack(alignment: .top, spacing: 8) {
                                Image(systemName: isSelected(option.label, in: question) ? (question.multiSelect == true ? "checkmark.square.fill" : "largecircle.fill.circle") : (question.multiSelect == true ? "square" : "circle"))
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(option.label).foregroundStyle(.primary)
                                    if let description = option.description { Text(description).font(.caption).foregroundStyle(.secondary) }
                                }
                            }
                        }
                        .buttonStyle(.plain)
                        .disabled(!pending)
                    }
                    if pending {
                        TextField((question.options ?? []).isEmpty ? "你的回答" : "其他答案", text: Binding(get: { texts[question.id] ?? "" }, set: { texts[question.id] = $0 }), axis: .vertical)
                            .lineLimit(1...4)
                            .textFieldStyle(.roundedBorder)
                    } else if let text = answers?.first(where: { $0.id == question.id })?.text {
                        Text(text).font(.callout).foregroundStyle(.secondary)
                    }
                }
            }
            if pending {
                HStack {
                    Button("跳过") { Task { await model.answerUserInput(tool: tool, answers: nil) } }
                        .buttonStyle(.bordered).disabled(model.busy)
                    Button("提交回答") {
                        let response = questions.map { question in
                            UserInputAnswer(id: question.id, selected: Array(selected[question.id] ?? []).sorted(), text: texts[question.id]?.trimmingCharacters(in: .whitespacesAndNewlines))
                        }
                        Task { await model.answerUserInput(tool: tool, answers: response) }
                    }
                    .buttonStyle(.borderedProminent).disabled(model.busy || !canSubmit)
                }
            }
            if let permission = tool.permission, !permission.resolved {
                PermissionCardView(permission: permission, model: model)
            }
        }
        .padding(12)
        .background(.quaternary.opacity(0.35), in: RoundedRectangle(cornerRadius: 12))
    }

    private func isSelected(_ label: String, in question: UserInputQuestion) -> Bool {
        if let answer = answers?.first(where: { $0.id == question.id }) { return answer.selected.contains(label) }
        return selected[question.id]?.contains(label) == true
    }

    private func toggle(_ label: String, in question: UserInputQuestion) {
        var current = selected[question.id] ?? []
        if question.multiSelect == true {
            if current.contains(label) { current.remove(label) } else { current.insert(label) }
        } else {
            current = [label]
            texts[question.id] = ""
        }
        selected[question.id] = current
    }
}
