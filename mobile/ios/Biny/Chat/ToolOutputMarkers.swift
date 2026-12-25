import Foundation

/// Markers Biny splices into tool output for the MODEL, never for the
/// reader: `...[biny compacted N chars — INCOMPLETE MODEL-VISIBLE OUTPUT; …
/// Full output saved to /…/tool-overflow/….log …]...` and
/// `[TRUNCATED for storage: …]`. The stored text keeps them (the model reads
/// the archive path from them); the phone drops them where it parses a part
/// and leaves a quiet "…" where text was cut. Mirrors
/// src/lib/toolOutputMarkers.ts.
enum ToolOutputMarkers {
    private static let compactedDotted = try! NSRegularExpression(pattern: #"\n?\.{3}\[biny compacted\b[^\n]*?\]\.{3}\n?"#)
    private static let compactedBare = try! NSRegularExpression(pattern: #"\.{0,3}\[biny compacted\b[^\]\n]*\]\.{0,3}"#)
    private static let storageTruncated = try! NSRegularExpression(pattern: #"\n*\[TRUNCATED for storage:[^\n]*\]"#)

    static func hasMarkers(_ text: String) -> Bool {
        text.contains("[biny compacted") || text.contains("[TRUNCATED for storage:")
    }

    /// `text` with the model-only markers replaced by "…".
    static func strip(_ text: String) -> String {
        guard hasMarkers(text) else { return text }
        var out = text
        for (re, with) in [(compactedDotted, "\n…\n"), (compactedBare, "…"), (storageTruncated, "\n…")] {
            out = re.stringByReplacingMatches(in: out, range: NSRange(out.startIndex..., in: out), withTemplate: with)
        }
        return out
    }

    /// Fast read-only check so tool outputs without compaction markers never
    /// allocate replacement arrays or dictionaries during decode.
    static func containsMarkers(_ value: JSONValue) -> Bool {
        switch value {
        case .string(let s): return hasMarkers(s)
        case .array(let a): return a.contains(where: containsMarkers)
        case .object(let o): return o.values.contains(where: containsMarkers)
        default: return false
        }
    }

    /// Every string in a tool output, stripped.
    static func strip(_ value: JSONValue) -> JSONValue {
        guard containsMarkers(value) else { return value }
        return stripAssumingMarkers(value)
    }

    private static func stripAssumingMarkers(_ value: JSONValue) -> JSONValue {
        switch value {
        case .string(let s): return hasMarkers(s) ? .string(strip(s)) : value
        case .array(let a): return .array(a.map { stripAssumingMarkers($0) })
        case .object(let o): return .object(o.mapValues { stripAssumingMarkers($0) })
        default: return value
        }
    }
}
