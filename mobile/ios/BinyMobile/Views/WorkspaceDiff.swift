import SwiftUI

struct WorkspaceDiff {
    struct Line: Identifiable {
        let id: Int
        let text: Substring
        let old, new: Int?
        var added: Bool { new != nil && old == nil }
        var removed: Bool { old != nil && new == nil }
    }

    let lines: [Line]
    let hunks: [Int]

    init(_ text: String) {
        var lines: [Line] = [], hunks: [Int] = []
        var old = 1, new = 1, inHunk = false
        var remainingOld: Int?, remainingNew: Int?
        let parts = text.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline)
        for (index, raw) in parts.enumerated() {
            if raw.isEmpty && index == parts.count - 1 { break }
            var left: Int?, right: Int?
            if raw == "@@" || raw.hasPrefix("@@ ") {
                let ranges = raw.split(separator: " ", maxSplits: 3)
                func range(_ position: Int) -> (Int, Int?) {
                    guard position < ranges.count else { return (1, nil) }
                    let numbers = ranges[position].dropFirst().split(separator: ",")
                    let start = numbers.first.flatMap { Int($0) } ?? 1
                    return (min(1_000_000_000, max(0, start)), numbers.count == 2 ? Int(numbers[1]) : 1)
                }
                (old, remainingOld) = range(1)
                (new, remainingNew) = range(2)
                hunks.append(index)
                inHunk = true
            } else if raw.hasPrefix("diff --git ") || (raw.hasPrefix("--- ") && (!inHunk ||
                        (remainingOld == nil && index + 2 < parts.count && parts[index+1].hasPrefix("+++ ") && parts[index+2] == "@@"))) {
                inHunk = false
            } else if !inHunk && raw.hasPrefix("+++ ") {
                // 文件头不占行号。
            } else if let sign = raw.first, sign == " " || sign == "-" || sign == "+" {
                if !inHunk {
                    old = 1; new = 1; remainingOld = nil; remainingNew = nil
                    hunks.append(index)
                    inHunk = true
                }
                if sign != "+" { left = old; old += 1; if let n = remainingOld, n > 0 { remainingOld = n - 1 } }
                if sign != "-" { right = new; new += 1; if let n = remainingNew, n > 0 { remainingNew = n - 1 } }
                if remainingOld == 0 && remainingNew == 0 { inHunk = false }
            }
            lines.append(Line(id: index, text: raw, old: left, new: right))
        }
        self.lines = lines
        self.hunks = hunks
    }
}

struct DiffLines: View {
    let change: FileChange
    let diff: WorkspaceDiff
    let onQuote: (String) -> Void
    @State private var hunk = 0
    @State private var selected: Int?

    var body: some View {
        ScrollViewReader { proxy in
            VStack(spacing: 0) {
                HStack {
                    ChangeCounts(added: change.added, removed: change.removed)
                    Spacer()
                    if !diff.hunks.isEmpty {
                        Text("第 \(hunk + 1) / \(diff.hunks.count) 处").font(.caption).monospacedDigit()
                        Button("上一处", systemImage: "chevron.up") { hunk -= 1; proxy.scrollTo(diff.hunks[hunk], anchor: .top) }.disabled(hunk == 0)
                        Button("下一处", systemImage: "chevron.down") { hunk += 1; proxy.scrollTo(diff.hunks[hunk], anchor: .top) }.disabled(hunk + 1 >= diff.hunks.count)
                    }
                }.labelStyle(.iconOnly).padding(.horizontal).frame(height: 42)
                Divider()
                ScrollView {
                    LazyVStack(spacing: 0) {
                        ForEach(diff.lines) { line in
                            row(line).id(line.id)
                        }
                    }.font(.caption.monospaced()).padding(.bottom, 24)
                }
                if let selected, diff.lines.indices.contains(selected) {
                    let line = diff.lines[selected]
                    HStack {
                        Text(line.removed ? "原文件第 \(line.old ?? 0) 行" : "第 \(line.new ?? 0) 行")
                        Spacer()
                        Button("拷贝") { UIPasteboard.general.string = String(line.text.dropFirst()) }
                        Button("引用到对话") {
                            let place = line.removed ? "原文件第 \(line.old ?? 0) 行" : "第 \(line.new ?? 0) 行"
                            onQuote("\(change.path) \(place)\n> \(line.text)")
                        }
                    }.font(.subheadline).padding().background(.bar)
                }
            }
        }
    }

    private func row(_ line: WorkspaceDiff.Line) -> some View {
        let meta = line.old == nil && line.new == nil
        let tint = line.added ? Palette.moss : line.removed ? Palette.red : meta ? Palette.secondary : Palette.text
        return HStack(alignment: .firstTextBaseline, spacing: 5) {
            if !meta {
                Text(line.old.map(String.init) ?? "").frame(width: 38, alignment: .trailing)
                Text(line.new.map(String.init) ?? "").frame(width: 38, alignment: .trailing)
            }
            Text(verbatim: String(line.text)).foregroundStyle(tint).frame(maxWidth: .infinity, alignment: .leading)
        }
        .foregroundStyle(Palette.tertiary)
        .padding(.horizontal, 6).padding(.vertical, meta ? 6 : 2)
        .background(selected == line.id ? Palette.accent.opacity(0.2) : tint.opacity(line.added || line.removed ? 0.12 : 0))
        .contentShape(Rectangle())
        .onTapGesture {
            if !meta { selected = selected == line.id ? nil : line.id }
            if let index = diff.hunks.lastIndex(where: { $0 <= line.id }) { hunk = index }
        }
    }
}
