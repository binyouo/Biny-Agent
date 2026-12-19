import SwiftUI

struct UserInputCardView: View {
    let tool: TimelineTool
    let model: SessionModel
    @State private var selected: [String: Set<String>] = [:]
    @State private var texts: [String: String] = [:]

    private var questions: [UserInputQuestion] {
        guard let raw = tool.args?["questions"] else { return [] }
        return (try? raw.decode([UserInputQuestion].self)) ?? []
    }
    private var response: JSONValue? { tool.result?["response"] }
    private var pending: Bool { tool.isActive && response == nil && tool.permission.map(\.resolved) != false }
    private var answers: [UserInputAnswer]? { try? response?["answers"]?.decode([UserInputAnswer].self) }
    private var statusLabel: String {
        if pending { return "等待你的回答" }
        if response?["status"]?.string == "answered" { return "已回答" }
        if response?["status"]?.string == "skipped" { return "已跳过" }
        return tool.permission.map(\.resolved) == false ? "等待确认" : "提问已结束"
    }
    private func canSubmit(_ questions: [UserInputQuestion]) -> Bool {
        !questions.isEmpty && questions.allSatisfy { !(selected[$0.id] ?? []).isEmpty || !(texts[$0.id] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    }

    var body: some View {
        let questions = self.questions
        let answers = self.answers
        VStack(alignment: .leading, spacing: 12) {
            Label(statusLabel, systemImage: pending ? "questionmark.bubble" : "checkmark.bubble")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Palette.secondary)
            ForEach(questions) { question in
                VStack(alignment: .leading, spacing: 8) {
                    Text(question.question).font(.headline).foregroundStyle(Palette.text)
                    ForEach(question.options ?? [], id: \.label) { option in optionRow(option, in: question, answers: answers) }
                    if pending {
                        let hasOptions = !(question.options ?? []).isEmpty
                        HStack(spacing: 12) {
                            Image(systemName: "pencil").font(.subheadline).foregroundStyle(Palette.secondary).frame(width: 22)
                            TextField(hasOptions ? "都不是，我来说…" : "你的回答", text: answerText(question), prompt: Text(hasOptions ? "都不是，我来说…" : "你的回答").foregroundStyle(Palette.tertiary), axis: .vertical)
                                .lineLimit(1...4)
                                .foregroundStyle(Palette.text)
                        }
                        .padding(.horizontal, 12)
                        .padding(.vertical, 8)
                        .frame(minHeight: 48)
                        .background(Self.row.fill(Palette.background.opacity(0.45)))
                    } else if let text = answers?.first(where: { $0.id == question.id })?.text {
                        Text(text).font(.callout).foregroundStyle(Palette.secondary)
                    }
                }
            }
            if pending {
                HStack {
                    Button { Task { await model.answerUserInput(tool: tool, answers: nil) } } label: {
                        Text("跳过").foregroundStyle(Palette.secondary).padding(.horizontal, 8).tapTarget()
                    }
                    .disabled(model.busy)
                    Spacer(minLength: 12)
                    let ready = canSubmit(questions) && !model.busy
                    Button { submit(questions) } label: {
                        Text("提交").fontWeight(.semibold).foregroundStyle(ready ? Palette.onAccent : Palette.tertiary)
                            .frame(minWidth: 132, minHeight: 46)
                            .background(ready ? Palette.accent : Palette.controlActive, in: Capsule())
                    }
                    .disabled(!ready)
                }
                .buttonStyle(PressButtonStyle())
            }
            if let permission = tool.permission, !permission.resolved {
                PermissionCardView(permission: permission, model: model)
            }
        }
        .padding(14)
        .background(Palette.card, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
    }

    private static let row = RoundedRectangle(cornerRadius: 14, style: .continuous)

    /// 整行都能点，选中的一行有底色和描边。
    private func optionRow(_ option: UserInputQuestion.Option, in question: UserInputQuestion, answers: [UserInputAnswer]?) -> some View {
        let on = isSelected(option.label, in: question, answers: answers)
        let multiple = question.multiSelect == true
        return Button { toggle(option.label, in: question) } label: {
            HStack(spacing: 12) {
                Image(systemName: on ? (multiple ? "checkmark.square.fill" : "largecircle.fill.circle") : (multiple ? "square" : "circle"))
                    .font(.title3).foregroundStyle(on ? Palette.accent : Palette.tertiary).frame(width: 22)
                VStack(alignment: .leading, spacing: 2) {
                    Text(option.label).foregroundStyle(Palette.text)
                    if let description = option.description { Text(description).font(.footnote).foregroundStyle(Palette.secondary) }
                }
                .multilineTextAlignment(.leading)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .frame(minHeight: 56)
            .background(Self.row.fill(on ? Palette.accent.opacity(0.2) : Palette.inset))
            .overlay(Self.row.strokeBorder(Palette.accent.opacity(on ? 0.55 : 0), lineWidth: 1))
            .animation(.quick, value: on)
        }
        .buttonStyle(PressButtonStyle())
        .disabled(!pending)
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    /// 单选题里自己写答案就不再选中选项，和选选项时清空文字对称。
    private func answerText(_ question: UserInputQuestion) -> Binding<String> {
        Binding(get: { texts[question.id] ?? "" }, set: { value in
            texts[question.id] = value
            if question.multiSelect != true, !value.isEmpty { selected[question.id] = [] }
        })
    }

    private func submit(_ questions: [UserInputQuestion]) {
        Haptic.impact(.light)
        let response = questions.map { question in
            UserInputAnswer(id: question.id, selected: Array(selected[question.id] ?? []).sorted(), text: texts[question.id]?.trimmingCharacters(in: .whitespacesAndNewlines))
        }
        Task { await model.answerUserInput(tool: tool, answers: response) }
    }

    private func isSelected(_ label: String, in question: UserInputQuestion, answers: [UserInputAnswer]?) -> Bool {
        if let answer = answers?.first(where: { $0.id == question.id }) { return answer.selected.contains(label) }
        return selected[question.id]?.contains(label) == true
    }

    private func toggle(_ label: String, in question: UserInputQuestion) {
        Haptic.selection()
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
