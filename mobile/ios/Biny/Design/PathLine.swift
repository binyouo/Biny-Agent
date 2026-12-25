// A folder path on one line. What tells folders apart is the end of the
// path, so when it doesn't fit, whole leading folders give way to "…"
// (`~/…/projects/biny`), never a cut through the middle of a name
// (`~/workspa…rojects/biny` read as neither). Only a last folder too long
// on its own is cut, at its end.

import SwiftUI

enum PathTail {
    /// The path, then shorter and shorter forms that keep its anchor
    /// (`~`, `/` or nothing for a relative path) and its last folders.
    static func candidates(_ path: String) -> [String] {
        var p = path
        while p.count > 1, p.hasSuffix("/") { p.removeLast() }
        let anchor: String
        let rest: Substring
        if p == "~" || p.hasPrefix("~/") {
            anchor = "~/"
            rest = p.dropFirst(min(2, p.count))
        } else if p.hasPrefix("/") {
            anchor = "/"
            rest = p.dropFirst()
        } else {
            anchor = ""
            rest = Substring(p)
        }
        let parts = rest.split(separator: "/", omittingEmptySubsequences: true)
        var out = [p]
        guard parts.count > 1 else { return out }
        for keep in stride(from: parts.count - 1, through: 1, by: -1) {
            out.append(anchor + "…/" + parts.suffix(keep).joined(separator: "/"))
        }
        return out
    }
}

struct PathLine: View {
    let path: String

    init(_ path: String) { self.path = path }

    var body: some View {
        let forms = PathTail.candidates(path)
        ViewThatFits(in: .horizontal) {
            ForEach(Array(forms.enumerated()), id: \.offset) { i, form in
                if i == forms.count - 1 {
                    // The shortest form takes whatever room is left.
                    Text(form).lineLimit(1).truncationMode(.tail)
                } else {
                    Text(form).lineLimit(1).fixedSize(horizontal: true, vertical: false)
                }
            }
        }
        .accessibilityLabel(path)
    }
}
