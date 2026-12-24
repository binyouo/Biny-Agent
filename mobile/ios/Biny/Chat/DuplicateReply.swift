import Foundation

/// "Biny said the same thing twice." Mirrors shared/lib/duplicateReply.ts
/// (`isNearDuplicateReply`): the phone uses it to drop a bubble of a reply
/// that only restates an earlier bubble of the same reply.
enum DuplicateReply {
    /// Below this many characters (normalized) a text is too short to call a repeat.
    static let minChars = 12
    /// Share of the later text's character bigrams already in the earlier one.
    static let overlap = 0.7

    /// Lowercased letters and digits only: whitespace, punctuation, markdown and emoji don't count.
    static func normalize(_ text: String) -> [Character] {
        Array(text.lowercased().unicodeScalars
            .filter { CharacterSet.letters.contains($0) || CharacterSet.decimalDigits.contains($0) }
            .map(Character.init))
    }

    private static func bigrams(_ chars: [Character]) -> [String: Int] {
        var out: [String: Int] = [:]
        guard chars.count > 1 else { return out }
        for i in 0..<(chars.count - 1) { out[String([chars[i], chars[i + 1]]), default: 0] += 1 }
        return out
    }

    /// Whether `later` mostly repeats `earlier` (and adds little of its own).
    static func isNearDuplicate(_ earlier: String, _ later: String) -> Bool {
        let a = normalize(earlier), b = normalize(later)
        guard a.count >= minChars, b.count >= minChars else { return false }
        if a == b { return true }
        let ga = bigrams(a), gb = bigrams(b)
        var total = 0, shared = 0
        for (g, n) in gb {
            total += n
            shared += min(n, ga[g] ?? 0)
        }
        guard total > 0, Double(shared) / Double(total) >= overlap else { return false }
        return total - shared <= max(20, Int(Double(total) * 0.3))
    }

    /// A text's paragraphs (split on blank lines), trimmed, empty ones dropped.
    static func paragraphs(_ text: String) -> [String] {
        text.replacingOccurrences(of: "\r\n", with: "\n")
            .components(separatedBy: "\n\n")
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
    }
}
