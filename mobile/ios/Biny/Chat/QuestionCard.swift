// AskUserQuestion, phone edition. While the Mac is blocked the card is
// live: tap options, type something else, Submit or Skip. Afterwards the
// same spot shows what was chosen, read from the tool part, so history
// reads the same after a reload as it did in the moment.

import SwiftUI

struct QuestionCard: View {
    let part: Part
    @AppEnvironment private var app

    private var pending: PendingQuestion? {
        let mine = (part.threadIdHint?.isEmpty == false) ? app.pendingQuestions(for: part.threadIdHint!) : app.pendingQuestions
        if let byCall = mine.first(where: { $0.toolCallId != nil && $0.toolCallId == part.toolCallId }) { return byCall }
        guard part.state != "output-available", part.state != "output-error" else { return nil }
        let firstText = part.input["questions"]?[0]?["question"]?.string
        return mine.first { $0.questions.first?.question == firstText }
    }

    var body: some View {
        if let p = pending {
            PendingQuestionCard(request: p)
        } else {
            AnsweredQuestionCard(part: part)
        }
    }
}

// MARK: - Live

struct PendingQuestionCard: View {
    let request: PendingQuestion
    @AppEnvironment private var app
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var answers: [QuestionAnswer] = []
    @State private var sending = false
    @FocusState private var focused: Int?

    private var complete: Bool { !answers.isEmpty && answers.allSatisfy(\.isAnswered) }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(request.questions) { q in
                QuestionBlock(question: q, answer: binding(q.id), counter: request.questions.count > 1 ? "\(q.id + 1)/\(request.questions.count)" : nil,
                              focus: $focused) { returned(from: q.id) }
                if q.id != request.questions.last?.id { Divider().padding(.horizontal, 14) }
            }
            HStack {
                Button("Skip") { submit(nil) }
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(.secondary)
                Spacer()
                Button { submit(answers) } label: {
                    HStack(spacing: 6) {
                        if sending { Spinner(size: .mini, tint: .white) }
                        Text("Submit").font(.subheadline.weight(.semibold))
                    }
                    .foregroundStyle(.white)
                    .padding(.horizontal, 16)
                    .frame(height: 34)
                    .background(complete ? Theme.accent : Theme.Palette.mutedForeground.opacity(0.35), in: Capsule())
                }
                .buttonStyle(.pressable)
                .disabled(!complete || sending)
                .animation(Motion.snappy, value: complete)
            }
            .padding(.horizontal, 14)
            .padding(.top, 10)
            .padding(.bottom, 12)
        }
        .background(Theme.Surface.code, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(Theme.accent.opacity(0.35), lineWidth: 1))
        .onAppear { if answers.count != request.questions.count { answers = request.questions.map { _ in QuestionAnswer() } } }
        .onChange(of: request.requestId) { _, _ in answers = request.questions.map { _ in QuestionAnswer() } }
    }

    private func binding(_ i: Int) -> Binding<QuestionAnswer> {
        Binding(get: { answers.indices.contains(i) ? answers[i] : QuestionAnswer() },
                set: { if answers.indices.contains(i) { answers[i] = $0 } })
    }

    /// Return on a hardware keyboard in an own answer: on to the next
    /// question, or the answers go from the last (Discord: chasezhang.).
    private func returned(from i: Int) {
        switch QuestionReturn.after(i, questions: request.questions, answers: answers) {
        case .stay:
            TextComposition.keepEditing()
        case .focus(let next):
            focused = next
            // The field Return was pressed in lets go a beat later on iPadOS
            // (TextComposition.keepEditing); the next one takes the cursor back.
            Task { @MainActor in
                for ms in [100, 200, 300] {
                    try? await Task.sleep(for: .milliseconds(ms))
                    if focused == nil { focused = next }
                }
            }
        case .endEditing:
            focused = nil
        case .submit:
            focused = nil
            submit(answers)
        }
    }

    private func submit(_ a: [QuestionAnswer]?) {
        guard !sending else { return }
        sending = true
        Haptics.impact(a == nil ? .light : .rigid)
        Task {
            await Hitstop.commit(reduceMotion: reduceMotion)
            await app.answerQuestion(request, answers: a)
            sending = false
        }
    }
}

private struct QuestionBlock: View {
    let question: UserQuestion
    @Binding var answer: QuestionAnswer
    let counter: String?
    var focus: FocusState<Int?>.Binding
    let onReturn: () -> Void
    private var customFocused: Bool { focus.wrappedValue == question.id }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                if !question.header.isEmpty { HeaderChip(text: question.header) }
                Spacer()
                if let counter { Text(counter).font(.caption2.monospacedDigit()).foregroundStyle(.tertiary) }
            }
            Text(question.question)
                .font(.body.weight(.medium))
                .fixedSize(horizontal: false, vertical: true)
            VStack(spacing: 4) {
                ForEach(question.options) { o in
                    OptionRow(option: o, multi: question.multiSelect, checked: answer.selected.contains(o.label)) { toggle(o.label) }
                }
                if question.allowCustomAnswer {
                    HStack(spacing: 10) {
                        Image(systemName: "pencil.line")
                            .font(.footnote)
                            .foregroundStyle(customFocused || !answer.custom.isEmpty ? Theme.accent : .secondary)
                            .frame(width: 18)
                        Group {
                            if question.isSecret {
                                SecureField("Something else…", text: $answer.custom)
                            } else {
                                TextField("Something else…", text: $answer.custom, axis: .vertical).lineLimit(1...4)
                            }
                        }
                        .font(.subheadline)
                        .focused(focus, equals: question.id)
                        .answersOnReturn(secret: question.isSecret, onReturn)
                        .onChange(of: answer.custom) { _, v in if !v.isEmpty, !question.multiSelect { answer.selected = [] } }
                    }
                    .padding(.horizontal, 10)
                    .padding(.vertical, 8)
                    .background(Theme.Surface.background.opacity(0.6), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.top, 12)
        .padding(.bottom, 10)
    }

    private func toggle(_ label: String) {
        Haptics.selection()
        if question.multiSelect {
            if let i = answer.selected.firstIndex(of: label) { answer.selected.remove(at: i) } else { answer.selected.append(label) }
        } else {
            answer.selected = answer.selected == [label] ? [] : [label]
            if !answer.selected.isEmpty {
                answer.custom = ""
                if customFocused { focus.wrappedValue = nil }
            }
        }
    }
}

extension View {
    /// Return on a hardware keyboard answers and moves on; Shift-Return
    /// breaks the line. Left to SwiftUI, a vertical field just let go of the
    /// cursor. Return while an input method composes commits the word.
    func answersOnReturn(secret: Bool, _ onReturn: @escaping () -> Void) -> some View {
        onKeyPress(.return, phases: .down) { press in
            guard press.modifiers.isDisjoint(with: [.option, .control, .command]) else { return .ignored }
            if TextComposition.isComposing {
                TextComposition.commitComposition()
                return .handled
            }
            if press.modifiers.contains(.shift) {
                guard !secret else { return .handled }
                TextComposition.keepEditing()
                TextComposition.insertNewline()
                return .handled
            }
            onReturn()
            return .handled
        }
    }
}

private struct OptionRow: View {
    let option: UserQuestion.Option
    let multi: Bool
    let checked: Bool
    let toggle: () -> Void

    var body: some View {
        Button(action: toggle) {
            HStack(alignment: .top, spacing: 10) {
                ZStack {
                    if multi {
                        RoundedRectangle(cornerRadius: 5, style: .continuous)
                            .strokeBorder(checked ? Theme.accent : Color.secondary.opacity(0.5), lineWidth: 1.5)
                            .background(checked ? Theme.accent : .clear, in: RoundedRectangle(cornerRadius: 5, style: .continuous))
                    } else {
                        Circle()
                            .strokeBorder(checked ? Theme.accent : Color.secondary.opacity(0.5), lineWidth: 1.5)
                            .background(checked ? Theme.accent : .clear, in: Circle())
                    }
                    if checked { Image(systemName: "checkmark").font(.system(size: 10, weight: .bold)).foregroundStyle(.white) }
                }
                .frame(width: 18, height: 18)
                .padding(.top, 1)
                VStack(alignment: .leading, spacing: 2) {
                    Text(option.label)
                        .font(.subheadline.weight(checked ? .semibold : .regular))
                        .foregroundStyle(.primary)
                    if let d = option.description, !d.isEmpty {
                        Text(d).font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    }
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
            .background(checked ? Theme.accent.opacity(0.10) : Theme.Surface.background.opacity(0.6), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(.pressableRow)
        .animation(Motion.snappy, value: checked)
    }
}

private struct HeaderChip: View {
    let text: String
    var body: some View {
        Text(text.uppercased())
            .font(.caption2.weight(.semibold))
            .tracking(0.6)
            .foregroundStyle(Theme.accent)
            .padding(.horizontal, 7)
            .padding(.vertical, 3)
            .background(Theme.accent.opacity(0.12), in: Capsule())
    }
}

// MARK: - Answered

struct AnsweredQuestionCard: View {
    let part: Part

    private struct Row: Identifiable {
        let id: Int
        let header: String
        let question: String
        let answer: String?
    }

    private var skipped: Bool {
        part.state == "output-error" || (part.output["skipped"]?.bool ?? false)
    }

    private var waiting: Bool { part.state != "output-available" && part.state != "output-error" }

    private var rows: [Row] {
        let answers = part.output["answers"]?.object ?? [:]
        return (part.input["questions"]?.array ?? []).enumerated().map { i, q in
            let text = q["question"]?.string ?? ""
            let a = answers[text]?.string
            return Row(id: i, header: q["header"]?.string ?? "", question: text, answer: (a?.isEmpty ?? true) ? nil : a)
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(rows) { r in
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        if !r.header.isEmpty { HeaderChip(text: r.header) }
                        Spacer()
                        if r.id == 0 { statusTag }
                    }
                    Text(r.question).font(.subheadline).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    if let a = r.answer {
                        HStack(alignment: .top, spacing: 6) {
                            Image(systemName: "checkmark").font(.caption.weight(.bold)).foregroundStyle(Theme.accent).padding(.top, 2)
                            Text(a).font(.body.weight(.medium)).fixedSize(horizontal: false, vertical: true)
                        }
                    } else if !waiting {
                        Text("No answer").font(.subheadline).foregroundStyle(.tertiary)
                    }
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                if r.id != rows.count - 1 { Divider().padding(.horizontal, 14) }
            }
        }
        .padding(.vertical, 2)
        .background(Theme.Surface.code, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
    }

    @ViewBuilder private var statusTag: some View {
        if waiting {
            HStack(spacing: 5) {
                Spinner(size: .mini)
                Text("Waiting…").font(.caption2).foregroundStyle(.secondary)
            }
        } else if skipped {
            Text("Skipped").font(.caption2.weight(.medium)).foregroundStyle(.secondary)
                .padding(.horizontal, 7).padding(.vertical, 3)
                .background(Color.secondary.opacity(0.12), in: Capsule())
        }
    }
}

extension Part {
    static let questionToolNames: Set<String> = ["AskUserQuestion", "ask_user_question"]
    var isQuestion: Bool { isTool && Self.questionToolNames.contains(toolName ?? "") }
}

/// Where Return in question i's own answer goes: nowhere while it is
/// unanswered, then to the next question (its field, when it has one),
/// then back to one left unanswered, and from the last, all answered, the
/// answers go.
enum QuestionReturn: Equatable {
    case stay, focus(Int), endEditing, submit

    static func after(_ i: Int, questions: [UserQuestion], answers: [QuestionAnswer]) -> QuestionReturn {
        func answered(_ j: Int) -> Bool { answers.indices.contains(j) && answers[j].isAnswered }
        guard answered(i) else { return .stay }
        let target = questions.first { $0.id > i } ?? questions.first { !answered($0.id) }
        guard let q = target else { return .submit }
        return q.allowCustomAnswer ? .focus(q.id) : .endEditing
    }
}
