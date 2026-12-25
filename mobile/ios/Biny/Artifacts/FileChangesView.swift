// Every change the agent made to one file, oldest first, each as a line
// diff. A rewrite with a known previous version diffs against it; a fresh
// write shows all lines as added; an edit diffs old string against new.

import SwiftUI
import UIKit

struct FileChangesView: View {
    let ws: WorkspaceModel
    let filePath: String

    private var group: FileChangeGroup? { ws.groups.first { $0.filePath == filePath } }

    var body: some View {
        ScrollView {
            if let group {
                VStack(alignment: .leading, spacing: 20) {
                    HStack(spacing: 8) {
                        DiffCount(added: group.added, removed: group.removed)
                        if !group.folder.isEmpty {
                            PathLine(group.folder).foregroundStyle(.secondary)
                        }
                    }
                    .font(.footnote)
                    ForEach(Array(group.writes.enumerated()), id: \.element.id) { i, w in
                        VStack(alignment: .leading, spacing: 8) {
                            HStack(spacing: 6) {
                                Image(systemName: w.isEdit ? "pencil.line" : "square.and.pencil")
                                    .font(.caption.weight(.semibold))
                                Text(w.isEdit ? "Edited" : "Wrote")
                                    .font(.subheadline.weight(.semibold))
                                Text(w.timestamp, format: .dateTime.hour().minute())
                                    .font(.footnote).foregroundStyle(.secondary)
                                Spacer()
                                if group.writes.count > 1 {
                                    Text("\(i + 1) of \(group.writes.count)").font(.caption.monospacedDigit()).foregroundStyle(.tertiary)
                                }
                            }
                            diff(for: w)
                        }
                    }
                }
                .padding(.horizontal, Theme.Spacing.gutter)
                .padding(.vertical, 12)
            } else {
                ContentUnavailableView("No changes", systemImage: "pencil.slash")
            }
        }
        .background(Theme.Surface.background.ignoresSafeArea())
        .navigationTitle((filePath as NSString).lastPathComponent)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if let rel = group?.relativePath, ws.workspaceId != nil {
                ToolbarItem(placement: .topBarTrailing) {
                    NavigationLink(value: WorkspaceRoute.file(rel)) {
                        Image(systemName: "doc.text")
                    }
                    .accessibilityLabel("Open file")
                }
            }
        }
    }

    private func diff(for w: FileWrite) -> AsyncFileWriteDiffView {
        AsyncFileWriteDiffView(write: w, filePath: filePath)
    }
}

private struct AsyncFileWriteDiffView: View {
    let write: FileWrite
    let filePath: String
    @State private var computed: (id: String, rows: [LineDiff.Row])?

    private var sides: (old: String, new: String) {
        switch write.kind {
        case .write(let content, let previous): return (previous ?? "", content)
        case .edit(let o, let n, _): return (o, n)
        }
    }

    var body: some View {
        let s = sides
        Group {
            if let computed, computed.id == write.id {
                DiffView(rows: computed.rows, path: filePath, old: s.old, new: s.new)
            } else {
                ProgressView()
                    .controlSize(.small)
                    .frame(maxWidth: .infinity, minHeight: 48)
                    .background(Theme.Surface.code, in: RoundedRectangle(cornerRadius: Theme.Radius.code, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: Theme.Radius.code, style: .continuous).strokeBorder(Theme.Surface.separator.opacity(0.5)))
            }
        }
        .task(id: write.id) {
            if computed?.id == write.id { return }
            let old = s.old, new = s.new, id = write.id
            let rows = await Task.detached(priority: .userInitiated) {
                LineDiff.rows(LineDiff.diff(old, new))
            }.value
            guard !Task.isCancelled else { return }
            computed = (id, rows)
        }
    }
}

struct DiffView: View {
    let rows: [LineDiff.Row]
    /// The file the diff is of, for its highlighting language; with the
    /// two sides diffed, each line takes its colours from the side it is on.
    var path = ""
    var old = ""
    var new = ""
    /// The file line the diff's first line is (an edit's start_line): the
    /// gutter counts from it, the highlighting still by the sides' lines.
    var firstLine = 1
    @Environment(\.colorScheme) private var scheme
    @State private var width: CGFloat = 0
    @State private var colors: Colors?

    /// Each side highlighted whole (a line alone loses the string or
    /// comment it sits inside), then split into lines like `LineDiff.lines`.
    private struct Colors {
        let key: Int
        let old: [AttributedString]
        let new: [AttributedString]
    }

    /// Past this a side stays plain, as `SourceView` does.
    private static let highlightCap = 40_000

    private static let font = Font.system(.footnote, design: .monospaced)
    private var gutterWidth: CGFloat {
        let maxNo = rows.compactMap { r -> Int? in
            if case .line(let l) = r { return max(l.oldNumber ?? 0, l.newNumber ?? 0) }
            return nil
        }.max() ?? 1
        return CGFloat(max(2, String(maxNo + firstLine - 1).count)) * 8 + 10
    }

    /// The widest line's width, worked out from the text (the font is
    /// monospaced) rather than measured by the lazy stack: measured, it
    /// changed as rows of other widths scrolled in, the box laid itself out
    /// again every frame, and with lines of many widths the app hung and was
    /// killed (Discord: tuantuantrader).
    private var contentWidth: CGFloat {
        let ui = UIFont.monospacedSystemFont(ofSize: UIFont.preferredFont(forTextStyle: .footnote).pointSize, weight: .regular)
        let em = ui.pointSize, advance = ("0" as NSString).size(withAttributes: [.font: ui]).width
        var widest: CGFloat = 0
        for row in rows {
            guard case .line(let l) = row else { continue }
            var w: CGFloat = 0
            var n = 0
            for u in l.text.unicodeScalars {
                w += u == "\t" ? advance * 4 : u.isASCII ? advance : em
                n += 1
                if n > Self.lineCap + 2 { break }
            }
            widest = max(widest, w)
        }
        return (gutterWidth * 2 + 18 + 12 + widest + 8).rounded(.up)
    }

    var body: some View {
        let gutter = gutterWidth
        let key = colorKey
        ScrollView(.horizontal, showsIndicators: false) {
            LazyVStack(alignment: .leading, spacing: 0) {
                ForEach(rows) { row in
                    switch row {
                    case .line(let l): line(l, gutter: gutter, key: key)
                    case .gap(_, let count): gap(count, gutter: gutter)
                    }
                }
            }
            .frame(width: max(width, contentWidth), alignment: .leading)
        }
        // At least as wide as the box: the screen's width overflowed a box
        // in an iPad's narrower detail column.
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        .task(id: key) { await highlight(key: key) }
        .background(Theme.Surface.code)
        .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.code, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Theme.Radius.code, style: .continuous).strokeBorder(Theme.Surface.separator.opacity(0.5)))
    }

    private func line(_ l: LineDiff.Line, gutter: CGFloat, key: Int) -> some View {
        HStack(spacing: 0) {
            Text(l.oldNumber.map { String($0 + firstLine - 1) } ?? "")
                .frame(width: gutter, alignment: .trailing)
            Text(l.newNumber.map { String($0 + firstLine - 1) } ?? "")
                .frame(width: gutter, alignment: .trailing)
            Text(l.op == .insert ? "+" : l.op == .delete ? "−" : " ")
                .frame(width: 18)
                .foregroundStyle(l.op == .insert ? Diff.addedText : l.op == .delete ? Diff.removedText : Color.clear)
            code(l, key: key)
                .lineLimit(1)
                .fixedSize(horizontal: true, vertical: false)
                .padding(.trailing, 12)
        }
        .font(Self.font)
        .foregroundStyle(.tertiary)
        .padding(.vertical, 1.5)
        // Every row as wide as the box at least: a short diff's fills
        // stopped at its longest line.
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(l.op == .insert ? Diff.addedFill : l.op == .delete ? Diff.removedFill : Color.clear)
    }

    /// A line drawn only this far: one line of a minified bundle or a
    /// data file ran to hundreds of thousands of characters, laid out and
    /// drawn as a single run far wider than any screen.
    private static let lineCap = 1_000

    private static func clipped(_ text: String) -> String? {
        guard text.utf16.count > lineCap else { return nil }
        return String(text.prefix(lineCap)) + " …"
    }

    @ViewBuilder private func code(_ l: LineDiff.Line, key: Int) -> some View {
        if let short = Self.clipped(l.text) {
            Text(short)
                .foregroundStyle(Theme.Text.primary)
        } else if let c = colored(l, key: key) {
            Text(c)
        } else {
            // A colour, not .primary: under the row's .tertiary a
            // hierarchical .primary resolved to tertiary grey.
            Text(l.text.isEmpty ? " " : l.text)
                .foregroundStyle(Theme.Text.primary)
        }
    }

    /// The line's highlighted text, from the side it is on; nil (plain)
    /// until the colours land, or if that side's line is not this text.
    private func colored(_ l: LineDiff.Line, key: Int) -> AttributedString? {
        guard let colors, colors.key == key, !l.text.isEmpty else { return nil }
        let side = l.op == .delete ? colors.old : colors.new
        guard let n = l.op == .delete ? l.oldNumber : l.newNumber, n >= 1, n <= side.count else { return nil }
        let line = side[n - 1]
        return String(line.characters) == l.text ? line : nil
    }

    private var language: String { Highlighter.language(forPath: path) }

    private var colorKey: Int {
        var h = Hasher()
        h.combine(old); h.combine(new); h.combine(language); h.combine(scheme == .dark)
        return h.finalize()
    }

    private func highlight(key: Int) async {
        guard !language.isEmpty, colors?.key != key else { return }
        let lang = language, dark = scheme == .dark
        func side(_ text: String) async -> [AttributedString] {
            guard !text.isEmpty, text.utf8.count <= Self.highlightCap else { return [] }
            return Self.lines(await Highlighter.shared.highlight(text, language: lang, dark: dark))
        }
        let o = await side(old)
        let n = await side(new)
        if !Task.isCancelled { colors = Colors(key: key, old: o, new: n) }
    }

    /// `text` split on newlines as `LineDiff.lines` splits it, each line in
    /// the diff's font.
    private static func lines(_ text: AttributedString) -> [AttributedString] {
        var out: [AttributedString] = []
        let chars = text.characters
        var start = chars.startIndex
        var i = chars.startIndex
        func emit(_ end: AttributedString.Index) {
            var line = AttributedString(text[start..<end])
            line.uiKit.font = nil
            line.font = font
            out.append(line)
        }
        while i < chars.endIndex {
            if chars[i] == "\n" {
                emit(i)
                start = chars.index(after: i)
            }
            i = chars.index(after: i)
        }
        if start < chars.endIndex { emit(chars.endIndex) }
        return out
    }

    private func gap(_ count: Int, gutter: CGFloat) -> some View {
        HStack(spacing: 6) {
            Image(systemName: "ellipsis").font(.caption2.weight(.bold))
            Text("\(count) unchanged line\(count == 1 ? "" : "s")").font(.caption)
        }
        .foregroundStyle(.tertiary)
        .padding(.vertical, 5)
        .padding(.leading, gutter * 2 + 18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.Surface.separator.opacity(0.25))
    }
}
