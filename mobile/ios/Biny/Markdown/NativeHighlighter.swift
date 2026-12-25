import SwiftUI
import UIKit

/// Pure-Swift O(N) syntax highlighter covering mainstream programming & config
/// languages without spinning up JavaScriptCore (`highlight.js`) or WebKit's
/// HTML DOM parser (`NSAttributedString(.html)`). Typically 50x-200x faster
/// than Highlightr (~0.5 ms vs 40-120 ms on 20 KB code) with 0 MB JSCore RSS.
/// Unrecognized exotic languages fall back to Highlightr in `Highlighter`.
enum NativeHighlighter {
    private enum Family {
        case cLike, hash, sql, json, yaml, xml, css, diff, markdown
    }

    private struct Palette {
        let base: UIColor
        let keyword: UIColor
        let string: UIColor
        let comment: UIColor
        let number: UIColor
        let type: UIColor
        let funcName: UIColor
        let attr: UIColor
        let added: UIColor
        let removed: UIColor
        let hunk: UIColor

        // atom-one-dark (matching Highlightr's dark theme)
        static let dark = Palette(
            base: UIColor(red: 0.671, green: 0.698, blue: 0.749, alpha: 1),     // #abb2bf
            keyword: UIColor(red: 0.776, green: 0.471, blue: 0.867, alpha: 1),  // #c678dd
            string: UIColor(red: 0.596, green: 0.765, blue: 0.475, alpha: 1),   // #98c379
            comment: UIColor(red: 0.361, green: 0.388, blue: 0.439, alpha: 1),  // #5c6370
            number: UIColor(red: 0.820, green: 0.604, blue: 0.400, alpha: 1),   // #d19a66
            type: UIColor(red: 0.898, green: 0.753, blue: 0.482, alpha: 1),     // #e5c07b
            funcName: UIColor(red: 0.380, green: 0.686, blue: 0.937, alpha: 1), // #61afef
            attr: UIColor(red: 0.878, green: 0.424, blue: 0.459, alpha: 1),     // #e06c75
            added: UIColor(red: 0.596, green: 0.765, blue: 0.475, alpha: 1),
            removed: UIColor(red: 0.878, green: 0.424, blue: 0.459, alpha: 1),
            hunk: UIColor(red: 0.380, green: 0.686, blue: 0.937, alpha: 1)
        )

        // xcode (matching Highlightr's light theme)
        static let light = Palette(
            base: UIColor(red: 0.110, green: 0.110, blue: 0.118, alpha: 1),     // #1c1c1e
            keyword: UIColor(red: 0.667, green: 0.051, blue: 0.569, alpha: 1),  // #aa0d91
            string: UIColor(red: 0.769, green: 0.102, blue: 0.086, alpha: 1),   // #c41a16
            comment: UIColor(red: 0.000, green: 0.455, blue: 0.000, alpha: 1),  // #007400
            number: UIColor(red: 0.110, green: 0.000, blue: 0.812, alpha: 1),   // #1c00cf
            type: UIColor(red: 0.247, green: 0.431, blue: 0.455, alpha: 1),     // #3f6e74
            funcName: UIColor(red: 0.173, green: 0.388, blue: 0.545, alpha: 1), // #2c638b
            attr: UIColor(red: 0.514, green: 0.424, blue: 0.157, alpha: 1),     // #836c28
            added: UIColor(red: 0.000, green: 0.455, blue: 0.000, alpha: 1),
            removed: UIColor(red: 0.769, green: 0.102, blue: 0.086, alpha: 1),
            hunk: UIColor(red: 0.110, green: 0.000, blue: 0.812, alpha: 1)
        )
    }

    private static let cLikeKeywords: Set<String> = [
        "abstract", "actor", "as", "async", "await", "bool", "break", "case", "catch", "chan",
        "class", "const", "continue", "default", "defer", "deinit", "delete", "do", "dynamic",
        "else", "enum", "export", "extends", "extension", "extern", "fallthrough", "false",
        "fileprivate", "final", "finally", "fn", "for", "from", "fun", "func", "function",
        "get", "go", "guard", "if", "impl", "implements", "import", "in", "indirect", "infix",
        "init", "inline", "inout", "instanceof", "interface", "internal", "is", "lazy", "let",
        "loop", "macro", "map", "match", "mod", "move", "mut", "mutating", "namespace", "new",
        "nil", "nonisolated", "null", "object", "of", "open", "operator", "optional", "override",
        "package", "private", "protected", "protocol", "pub", "public", "range", "readonly",
        "ref", "repeat", "required", "return", "sealed", "select", "self", "Self", "set",
        "some", "static", "struct", "subscript", "super", "suspend", "switch", "template",
        "this", "throw", "throws", "trait", "true", "try", "type", "typealias", "typedef",
        "typeof", "undefined", "unsafe", "use", "using", "val", "var", "virtual", "void",
        "where", "while", "yield", "any", "never", "unknown", "number", "string", "boolean",
        "int", "int8", "int16", "int32", "int64", "uint", "uint8", "uint16", "uint32", "uint64",
        "float", "float32", "float64", "double", "char", "byte", "rune", "error", "usize", "isize",
    ]

    private static let hashKeywords: Set<String> = [
        "and", "as", "assert", "async", "await", "begin", "break", "case", "class", "continue",
        "def", "del", "do", "done", "echo", "elif", "else", "elsif", "end", "ensure", "esac",
        "except", "exec", "exit", "export", "false", "False", "fi", "finally", "for", "from",
        "function", "global", "if", "import", "in", "is", "lambda", "local", "match", "module",
        "nil", "None", "nonlocal", "not", "or", "pass", "raise", "readonly", "rescue", "return",
        "self", "set", "shift", "super", "then", "true", "True", "try", "unless", "unset",
        "until", "when", "while", "with", "yield",
    ]

    private static let sqlKeywords: Set<String> = [
        "select", "from", "where", "join", "left", "right", "inner", "outer", "cross", "on",
        "group", "by", "order", "asc", "desc", "limit", "offset", "having", "union", "all",
        "distinct", "as", "and", "or", "not", "in", "is", "null", "like", "escape", "glob",
        "match", "between", "case", "when", "then", "else", "end", "insert", "into", "values",
        "update", "set", "delete", "create", "alter", "drop", "table", "index", "view", "virtual",
        "using", "if", "exists", "primary", "key", "foreign", "references", "unique", "default",
        "constraint", "check", "autoincrement", "with", "recursive", "replace", "ignore",
        "begin", "commit", "rollback", "transaction", "pragma", "explain", "query", "plan",
        "count", "sum", "avg", "min", "max", "coalesce", "nullif", "cast", "integer", "text",
        "real", "blob", "boolean", "varchar", "timestamp", "true", "false",
    ]

    private static func family(for rawLang: String) -> Family? {
        switch rawLang.lowercased() {
        case "swift", "ts", "typescript", "js", "javascript", "tsx", "jsx", "mjs", "cjs",
             "go", "golang", "rs", "rust", "kt", "kotlin", "java", "c", "h", "cpp", "c++",
             "cc", "cxx", "hpp", "objc", "objectivec", "objective-c", "m", "mm",
             "cs", "csharp", "c#", "dart", "scala", "php", "zig", "protobuf", "proto":
            return .cLike
        case "py", "python", "py3", "sh", "bash", "zsh", "shell", "fish", "rb", "ruby",
             "ex", "elixir", "perl", "r", "dockerfile", "docker", "makefile", "make", "cmake":
            return .hash
        case "sql", "sqlite", "postgres", "postgresql", "mysql":
            return .sql
        case "json", "jsonc", "jsonl":
            return .json
        case "yaml", "yml", "toml", "ini", "cfg", "conf", "env", "properties":
            return .yaml
        case "html", "htm", "xml", "svg", "plist", "vue", "svelte":
            return .xml
        case "css", "scss", "sass", "less":
            return .css
        case "diff", "patch":
            return .diff
        case "md", "markdown", "mdx":
            return .markdown
        default:
            return nil
        }
    }

    /// Returns a highlighted `AttributedString` for supported languages, or `nil`
    /// so the caller can fall back to `Highlightr`.
    static func highlight(_ code: String, language: String, dark: Bool) -> AttributedString? {
        guard let fam = family(for: language) else { return nil }
        let pal = dark ? Palette.dark : Palette.light
        let ns = NSMutableAttributedString(
            string: code,
            attributes: [.foregroundColor: pal.base]
        )
        let utf16 = Array(code.utf16)
        let n = utf16.count
        if n == 0 {
            var res = AttributedString(ns)
            res.font = .code
            return res
        }

        ns.beginEditing()
        switch fam {
        case .diff:
            paintDiff(ns, utf16, n, pal)
        case .markdown:
            paintMarkdown(ns, utf16, n, pal)
        case .json:
            paintJSON(ns, utf16, n, pal)
        case .yaml:
            paintYAML(ns, utf16, n, pal)
        case .xml:
            paintXML(ns, utf16, n, pal)
        case .css:
            paintCSS(ns, utf16, n, pal)
        case .cLike:
            paintCode(ns, utf16, n, pal, keywords: cLikeKeywords, hashComment: false, sql: false)
        case .hash:
            paintCode(ns, utf16, n, pal, keywords: hashKeywords, hashComment: true, sql: false)
        case .sql:
            paintCode(ns, utf16, n, pal, keywords: sqlKeywords, hashComment: false, sql: true)
        }
        ns.endEditing()

        var result = AttributedString(ns)
        result.font = .code
        return result
    }

    @inline(__always) private static func color(_ ns: NSMutableAttributedString, _ start: Int, _ end: Int, _ c: UIColor) {
        if end > start {
            ns.addAttribute(.foregroundColor, value: c, range: NSRange(location: start, length: end - start))
        }
    }

    @inline(__always) private static func isIdentStart(_ u: UInt16) -> Bool {
        (u >= 65 && u <= 90) || (u >= 97 && u <= 122) || u == 95 || u == 36
    }

    @inline(__always) private static func isIdentCont(_ u: UInt16) -> Bool {
        isIdentStart(u) || (u >= 48 && u <= 57)
    }

    @inline(__always) private static func isDigit(_ u: UInt16) -> Bool {
        u >= 48 && u <= 57
    }

    @inline(__always) private static func isSpace(_ u: UInt16) -> Bool {
        u == 32 || u == 9
    }

    @inline(__always) private static func asciiString(_ buf: [UInt16], _ start: Int, _ end: Int) -> String {
        String(decoding: buf[start..<end], as: UTF16.self)
    }

    private static func scanLineEnd(_ buf: [UInt16], _ i: Int, _ n: Int) -> Int {
        var j = i
        while j < n && buf[j] != 10 { j += 1 }
        return j
    }

    private static func scanQuoted(_ buf: [UInt16], _ start: Int, _ n: Int, quote: UInt16, multiline: Bool) -> Int {
        var j = start + 1
        while j < n {
            let c = buf[j]
            if c == 92 { // '\\'
                j += 2
                continue
            }
            if c == quote {
                return j + 1
            }
            if !multiline && c == 10 {
                return j
            }
            j += 1
        }
        return n
    }

    private static func scanNumber(_ buf: [UInt16], _ start: Int, _ n: Int) -> Int {
        var j = start
        if j + 1 < n && buf[j] == 48 && (buf[j + 1] == 120 || buf[j + 1] == 88 || buf[j + 1] == 98 || buf[j + 1] == 66) {
            j += 2
            while j < n {
                let c = buf[j]
                if isDigit(c) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102) || c == 95 { j += 1 } else { break }
            }
            return j
        }
        while j < n {
            let c = buf[j]
            if isDigit(c) || c == 46 || c == 95 || c == 101 || c == 69 { j += 1 } else { break }
        }
        return j
    }

    private static func paintCode(
        _ ns: NSMutableAttributedString,
        _ buf: [UInt16],
        _ n: Int,
        _ pal: Palette,
        keywords: Set<String>,
        hashComment: Bool,
        sql: Bool
    ) {
        var i = 0
        while i < n {
            let c = buf[i]
            // Line comments: //, #, -- (SQL)
            if !hashComment && c == 47 && i + 1 < n && buf[i + 1] == 47 {
                let end = scanLineEnd(buf, i + 2, n)
                color(ns, i, end, pal.comment)
                i = end
                continue
            }
            if hashComment && c == 35 {
                let end = scanLineEnd(buf, i + 1, n)
                color(ns, i, end, pal.comment)
                i = end
                continue
            }
            if sql && c == 45 && i + 1 < n && buf[i + 1] == 45 {
                let end = scanLineEnd(buf, i + 2, n)
                color(ns, i, end, pal.comment)
                i = end
                continue
            }
            // Block comments /* ... */
            if c == 47 && i + 1 < n && buf[i + 1] == 42 {
                var j = i + 2
                while j + 1 < n && !(buf[j] == 42 && buf[j + 1] == 47) { j += 1 }
                let end = j + 1 < n ? j + 2 : n
                color(ns, i, end, pal.comment)
                i = end
                continue
            }
            // Triple-quoted strings """ / '''
            if (c == 34 || c == 39) && i + 2 < n && buf[i + 1] == c && buf[i + 2] == c {
                var j = i + 3
                while j + 2 < n && !(buf[j] == c && buf[j + 1] == c && buf[j + 2] == c) {
                    if buf[j] == 92 { j += 2 } else { j += 1 }
                }
                let end = j + 2 < n ? j + 3 : n
                color(ns, i, end, pal.string)
                i = end
                continue
            }
            // Regular / template strings ", ', `
            if c == 34 || c == 39 || c == 96 {
                let end = scanQuoted(buf, i, n, quote: c, multiline: c == 96)
                color(ns, i, end, pal.string)
                i = end
                continue
            }
            // Annotations / attributes @foo
            if c == 64 && i + 1 < n && isIdentStart(buf[i + 1]) {
                var j = i + 2
                while j < n && isIdentCont(buf[j]) { j += 1 }
                color(ns, i, j, pal.attr)
                i = j
                continue
            }
            // Numbers
            if isDigit(c) {
                let end = scanNumber(buf, i, n)
                color(ns, i, end, pal.number)
                i = end
                continue
            }
            // Identifiers / keywords / types / function calls
            if isIdentStart(c) {
                var j = i + 1
                while j < n && isIdentCont(buf[j]) { j += 1 }
                let word = asciiString(buf, i, j)
                let key = sql ? word.lowercased() : word
                if keywords.contains(key) {
                    color(ns, i, j, pal.keyword)
                } else {
                    var k = j
                    while k < n && isSpace(buf[k]) { k += 1 }
                    if k < n && buf[k] == 40 { // '('
                        color(ns, i, j, pal.funcName)
                    } else if c >= 65 && c <= 90 { // UpperCamelCase Type
                        color(ns, i, j, pal.type)
                    }
                }
                i = j
                continue
            }
            i += 1
        }
    }

    private static func paintJSON(_ ns: NSMutableAttributedString, _ buf: [UInt16], _ n: Int, _ pal: Palette) {
        var i = 0
        while i < n {
            let c = buf[i]
            if c == 47 && i + 1 < n && buf[i + 1] == 47 {
                let end = scanLineEnd(buf, i + 2, n)
                color(ns, i, end, pal.comment)
                i = end
                continue
            }
            if c == 34 {
                let end = scanQuoted(buf, i, n, quote: 34, multiline: false)
                var k = end
                while k < n && isSpace(buf[k]) { k += 1 }
                let isKey = k < n && buf[k] == 58 // ':'
                color(ns, i, end, isKey ? pal.attr : pal.string)
                i = end
                continue
            }
            if isDigit(c) || (c == 45 && i + 1 < n && isDigit(buf[i + 1])) {
                let end = scanNumber(buf, c == 45 ? i + 1 : i, n)
                color(ns, i, end, pal.number)
                i = end
                continue
            }
            if isIdentStart(c) {
                var j = i + 1
                while j < n && isIdentCont(buf[j]) { j += 1 }
                let w = asciiString(buf, i, j)
                if w == "true" || w == "false" || w == "null" {
                    color(ns, i, j, pal.keyword)
                }
                i = j
                continue
            }
            i += 1
        }
    }

    private static func paintYAML(_ ns: NSMutableAttributedString, _ buf: [UInt16], _ n: Int, _ pal: Palette) {
        var i = 0
        while i < n {
            let lineEnd = scanLineEnd(buf, i, n)
            var p = i
            while p < lineEnd && isSpace(buf[p]) { p += 1 }
            if p < lineEnd && buf[p] == 35 {
                color(ns, p, lineEnd, pal.comment)
            } else if p < lineEnd && buf[p] == 91 { // [section]
                color(ns, p, lineEnd, pal.type)
            } else {
                // Find key: or key =
                var sep = -1
                var k = p
                while k < lineEnd {
                    let ch = buf[k]
                    if ch == 58 || ch == 61 { sep = k; break }
                    if ch == 34 || ch == 39 || ch == 35 { break }
                    k += 1
                }
                if sep > p {
                    color(ns, p, sep, pal.attr)
                    var v = sep + 1
                    while v < lineEnd {
                        let ch = buf[v]
                        if ch == 35 {
                            color(ns, v, lineEnd, pal.comment)
                            break
                        }
                        if ch == 34 || ch == 39 {
                            let end = scanQuoted(buf, v, lineEnd, quote: ch, multiline: false)
                            color(ns, v, end, pal.string)
                            v = end
                            continue
                        }
                        if isDigit(ch) {
                            let end = scanNumber(buf, v, lineEnd)
                            color(ns, v, end, pal.number)
                            v = end
                            continue
                        }
                        if isIdentStart(ch) {
                            var e = v + 1
                            while e < lineEnd && isIdentCont(buf[e]) { e += 1 }
                            let w = asciiString(buf, v, e)
                            if w == "true" || w == "false" || w == "null" || w == "yes" || w == "no" {
                                color(ns, v, e, pal.keyword)
                            }
                            v = e
                            continue
                        }
                        v += 1
                    }
                }
            }
            i = lineEnd < n ? lineEnd + 1 : n
        }
    }

    private static func paintXML(_ ns: NSMutableAttributedString, _ buf: [UInt16], _ n: Int, _ pal: Palette) {
        var i = 0
        while i < n {
            if buf[i] == 60 { // '<'
                // Comment <!-- ... -->
                if i + 3 < n && buf[i + 1] == 33 && buf[i + 2] == 45 && buf[i + 3] == 45 {
                    var j = i + 4
                    while j + 2 < n && !(buf[j] == 45 && buf[j + 1] == 45 && buf[j + 2] == 62) { j += 1 }
                    let end = j + 2 < n ? j + 3 : n
                    color(ns, i, end, pal.comment)
                    i = end
                    continue
                }
                var j = i + 1
                if j < n && (buf[j] == 47 || buf[j] == 33 || buf[j] == 63) { j += 1 }
                let tagStart = j
                while j < n && (isIdentCont(buf[j]) || buf[j] == 45 || buf[j] == 58) { j += 1 }
                color(ns, tagStart, j, pal.attr)
                while j < n && buf[j] != 62 { // '>'
                    let ch = buf[j]
                    if ch == 34 || ch == 39 {
                        let end = scanQuoted(buf, j, n, quote: ch, multiline: true)
                        color(ns, j, end, pal.string)
                        j = end
                    } else if isIdentStart(ch) {
                        var e = j + 1
                        while e < n && (isIdentCont(buf[e]) || buf[e] == 45 || buf[e] == 58) { e += 1 }
                        color(ns, j, e, pal.number)
                        j = e
                    } else {
                        j += 1
                    }
                }
                i = j < n ? j + 1 : n
                continue
            }
            i += 1
        }
    }

    private static func paintCSS(_ ns: NSMutableAttributedString, _ buf: [UInt16], _ n: Int, _ pal: Palette) {
        var i = 0
        var inBlock = false
        while i < n {
            let c = buf[i]
            if c == 47 && i + 1 < n && buf[i + 1] == 42 {
                var j = i + 2
                while j + 1 < n && !(buf[j] == 42 && buf[j + 1] == 47) { j += 1 }
                let end = j + 1 < n ? j + 2 : n
                color(ns, i, end, pal.comment)
                i = end
                continue
            }
            if c == 123 { inBlock = true; i += 1; continue }
            if c == 125 { inBlock = false; i += 1; continue }
            if c == 34 || c == 39 {
                let end = scanQuoted(buf, i, n, quote: c, multiline: false)
                color(ns, i, end, pal.string)
                i = end
                continue
            }
            if c == 35 && inBlock { // #hex
                var j = i + 1
                while j < n && (isDigit(buf[j]) || (buf[j] >= 65 && buf[j] <= 70) || (buf[j] >= 97 && buf[j] <= 102)) { j += 1 }
                color(ns, i, j, pal.number)
                i = j
                continue
            }
            if isDigit(c) {
                var end = scanNumber(buf, i, n)
                while end < n && ((buf[end] >= 97 && buf[end] <= 122) || buf[end] == 37) { end += 1 }
                color(ns, i, end, pal.number)
                i = end
                continue
            }
            if isIdentStart(c) || c == 46 || c == 64 || c == 45 {
                var j = i + 1
                while j < n && (isIdentCont(buf[j]) || buf[j] == 45) { j += 1 }
                if c == 64 {
                    color(ns, i, j, pal.keyword)
                } else if !inBlock {
                    color(ns, i, j, pal.type)
                } else {
                    var k = j
                    while k < n && isSpace(buf[k]) { k += 1 }
                    if k < n && buf[k] == 58 { color(ns, i, j, pal.funcName) }
                }
                i = j
                continue
            }
            i += 1
        }
    }

    private static func paintDiff(_ ns: NSMutableAttributedString, _ buf: [UInt16], _ n: Int, _ pal: Palette) {
        var i = 0
        while i < n {
            let end = scanLineEnd(buf, i, n)
            if i < end {
                let c = buf[i]
                if c == 43 { color(ns, i, end, pal.added) }        // '+'
                else if c == 45 { color(ns, i, end, pal.removed) } // '-'
                else if c == 64 { color(ns, i, end, pal.hunk) }    // '@'
            }
            i = end < n ? end + 1 : n
        }
    }

    private static func paintMarkdown(_ ns: NSMutableAttributedString, _ buf: [UInt16], _ n: Int, _ pal: Palette) {
        var i = 0
        while i < n {
            let end = scanLineEnd(buf, i, n)
            var p = i
            while p < end && isSpace(buf[p]) { p += 1 }
            if p < end && buf[p] == 35 { // # heading
                color(ns, p, end, pal.attr)
            } else if p + 2 < end && buf[p] == 96 && buf[p + 1] == 96 && buf[p + 2] == 96 {
                color(ns, p, end, pal.keyword)
            } else {
                // Keep `> ` blockquotes in readable base foreground (matching liftQuotes intent)
                // and color inline `code` runs.
                var k = p
                while k < end {
                    if buf[k] == 96 {
                        let e = scanQuoted(buf, k, end, quote: 96, multiline: false)
                        color(ns, k, e, pal.string)
                        k = e
                    } else {
                        k += 1
                    }
                }
            }
            i = end < n ? end + 1 : n
        }
    }
}
