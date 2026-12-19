import SwiftUI

/// 时间线要翻到的位置；每次请求一个新的 id，同一处可以再翻一次。
struct TimelineReveal: Equatable {
    let id = UUID()
    let turn: String
    var step: String?
    /// 没有 step 时，找的是这一轮的回复还是你说的话。
    var reply = false
}

/// 在对话里查找：占用输入框的位置，从最新一处开始，上下箭头逐处翻看。
struct FindBar: View {
    let model: SessionModel
    let onReveal: (TimelineReveal) -> Void
    let onClose: () -> Void
    @State private var query: String
    @State private var found: TimelineHits?
    @State private var index = 0
    @State private var failure: String?
    @FocusState private var focused: Bool

    /// 从搜索结果进来时带着要找的词，直接开始查，不弹键盘。
    init(model: SessionModel, query: String = "", onReveal: @escaping (TimelineReveal) -> Void, onClose: @escaping () -> Void) {
        self.model = model
        self.onReveal = onReveal
        self.onClose = onClose
        _query = State(initialValue: query)
    }

    private var trimmed: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var hits: [TimelineHit] { found?.hits ?? [] }
    private var status: String {
        if let failure { return failure }
        if trimmed.isEmpty { return "" }
        guard let found else { return "正在查找…" }
        if found.hits.isEmpty { return "没有找到" }
        return "\(index + 1) / \(found.total)"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if hits.indices.contains(index) {
                let hit = hits[index]
                Button { reveal() } label: {
                    Text("\(Text(hit.role == "user" ? "你：" : "Biny：").foregroundStyle(Palette.secondary))\(SearchText.marked(hit.excerpt, trimmed))")
                        .font(.footnote).foregroundStyle(Palette.text).lineLimit(2).multilineTextAlignment(.leading)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .buttonStyle(PressButtonStyle())
                .padding(.horizontal, 16)
                .padding(.top, 12)
                .accessibilityHint("翻到这一处")
            }
            HStack(spacing: 4) {
                Image(systemName: "magnifyingglass").font(.subheadline).foregroundStyle(Palette.secondary)
                TextField("在对话中查找", text: $query, prompt: Text("在对话中查找").foregroundStyle(Palette.tertiary))
                    .focused($focused)
                    .submitLabel(.search)
                    .autocorrectionDisabled()
                    .textInputAutocapitalization(.never)
                    .onSubmit { focused = false }
                    .foregroundStyle(Palette.text)
                    .frame(minHeight: 48)
                    .padding(.leading, 4)
                Text(status).font(.footnote.monospacedDigit()).foregroundStyle(failure == nil ? Palette.secondary : Palette.red).lineLimit(1)
                let older = index + 1 < hits.count, newer = index > 0
                Button { move(1) } label: { Image(systemName: "chevron.up").foregroundStyle(older ? Palette.text : Palette.disabled).tapTarget() }
                    .disabled(!older)
                    .accessibilityLabel("更早的一处")
                Button { move(-1) } label: { Image(systemName: "chevron.down").foregroundStyle(newer ? Palette.text : Palette.disabled).tapTarget() }
                    .disabled(!newer)
                    .accessibilityLabel("更新的一处")
                Button(action: onClose) { Image(systemName: "xmark").foregroundStyle(Palette.secondary).tapTarget() }
                    .accessibilityLabel("结束查找")
            }
            .font(.subheadline.weight(.semibold))
            .buttonStyle(PressButtonStyle())
            .padding(.leading, 16)
            .padding(.trailing, 4)
        }
        .glassSurface(RoundedRectangle(cornerRadius: 26, style: .continuous))
        .padding(.horizontal, 16)
        .padding(.bottom, 8)
        .readableWidth()
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        .animation(.liquid, value: hits.isEmpty)
        .onAppear { focused = query.isEmpty }
        // 停下输入才查，换了字就放弃上一次。
        .task(id: trimmed) { await search() }
    }

    private func search() async {
        let query = trimmed
        failure = nil
        found = nil
        index = 0
        guard !query.isEmpty, (try? await Task.sleep(for: .milliseconds(300))) != nil else { return }
        do {
            let result = try await model.find(query)
            guard !Task.isCancelled else { return }
            found = result
            if !result.hits.isEmpty { reveal() }
        } catch {
            if !Task.isCancelled { failure = "没能查找，请再试一次" }
        }
    }

    private func move(_ step: Int) {
        index = min(max(index + step, 0), hits.count - 1)
        Haptic.selection()
        reveal()
    }

    private func reveal() {
        let hit = hits[index]
        onReveal(TimelineReveal(turn: hit.turn, step: hit.step, reply: hit.role == "assistant"))
    }
}

enum SearchText {
    /// 标出命中的文字；分开的几个词没有连在一起时标出第一个词。
    static func marked(_ excerpt: String, _ query: String) -> Text {
        guard !query.isEmpty else { return Text(excerpt) }
        let needles = [query] + query.split(whereSeparator: \.isWhitespace).map(String.init)
        guard let range = needles.lazy.compactMap({ excerpt.range(of: $0, options: .caseInsensitive) }).first else { return Text(excerpt) }
        return Text("\(String(excerpt[..<range.lowerBound]))\(Text(String(excerpt[range])).bold().foregroundStyle(Palette.amber))\(String(excerpt[range.upperBound...]))")
    }
}
