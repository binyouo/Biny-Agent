// Progressive disclosure for raw provider / HTTP / transport errors
// (mirrors desktop uxSplitError in ux_principles.go and Android ErrorDisclosure.kt).
//
// Condenses raw JSON payloads, HTTP status walls, and multi-line stack traces
// into a calm 1-line headline while keeping the full raw payload tucked behind
// an optional Details toggle (nil when the error is already concise).

import Foundation

enum ErrorDisclosure {
    static let headlineCap = 120

    struct Split: Equatable, Sendable {
        let headline: String
        let detail: String?
    }

    static func split(_ raw: String) -> Split {
        let s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !s.isEmpty else { return Split(headline: "", detail: nil) }

        // 1. Structured JSON provider payload embedded in error text.
        if let idx = s.firstIndex(of: "{"),
           let parsed = extractJSONError(String(s[idx...])) {
            let prefix = String(s[..<idx])
                .trimmingCharacters(in: CharacterSet(charactersIn: " :-"))
            let friendly = knownHeadline(prefix + " " + parsed) ?? parsed
            if friendly != s {
                return Split(headline: truncate(friendly), detail: s)
            }
        }

        // 2. Well-known HTTP / transport failures.
        if let friendly = knownHeadline(s), friendly != s {
            return Split(headline: friendly, detail: s)
        }

        // 3. Multi-line trace or overly long message.
        if let nl = s.firstIndex(where: { $0 == "\n" || $0 == "\r" }) {
            let first = String(s[..<nl]).trimmingCharacters(in: .whitespaces)
            let chosen = first.isEmpty ? firstNonEmptyLine(s) : first
            return Split(headline: truncate(chosen), detail: s)
        }
        if s.count > headlineCap {
            return Split(headline: truncate(s), detail: s)
        }
        return Split(headline: s, detail: nil)
    }

    private static func extractJSONError(_ chunk: String) -> String? {
        guard let data = chunk.data(using: .utf8),
              let top = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return nil
        }
        if let errObj = top["error"] as? [String: Any] {
            if let msg = errObj["message"] as? String {
                let t = msg.trimmingCharacters(in: .whitespacesAndNewlines)
                if !t.isEmpty { return t }
            }
            if let typ = errObj["type"] as? String {
                let t = typ.trimmingCharacters(in: .whitespacesAndNewlines)
                if !t.isEmpty { return t }
            }
        }
        if let msg = top["message"] as? String {
            let t = msg.trimmingCharacters(in: .whitespacesAndNewlines)
            if !t.isEmpty { return t }
        }
        if let errStr = top["error"] as? String {
            let t = errStr.trimmingCharacters(in: .whitespacesAndNewlines)
            if !t.isEmpty { return t }
        }
        return nil
    }

    private static func knownHeadline(_ s: String) -> String? {
        let lo = s.lowercased()
        if lo.contains("rate_limit") || lo.contains("rate limit") || lo.contains("429") {
            return String(localized: "Rate limit reached — try again in a moment.")
        }
        if lo.contains("overloaded") || lo.contains("529") {
            return String(localized: "The model provider is temporarily overloaded.")
        }
        if lo.contains("invalid_api_key") || lo.contains("invalid x-api-key")
            || lo.contains("unauthorized") || lo.contains("status 401") || lo.contains("http 401") {
            return String(localized: "Authentication failed — check your API key.")
        }
        if lo.contains("context_length_exceeded") || lo.contains("maximum context length")
            || lo.contains("prompt is too long") {
            return String(localized: "Conversation exceeded the model's context limit.")
        }
        if lo.contains("context deadline exceeded") || lo.contains("timed out") || lo.contains("timeout") {
            return String(localized: "The request timed out before the server answered.")
        }
        if lo.contains("connection refused") || lo.contains("econnrefused") {
            return String(localized: "Could not reach the server (connection refused).")
        }
        if lo.contains("502 bad gateway") || lo.contains("503 service unavailable") || lo.contains("504 gateway") {
            return String(localized: "The upstream provider is temporarily unavailable.")
        }
        return nil
    }

    private static func firstNonEmptyLine(_ s: String) -> String {
        for line in s.split(whereSeparator: \.isNewline) {
            let t = line.trimmingCharacters(in: .whitespaces)
            if !t.isEmpty { return t }
        }
        return s
    }

    private static func truncate(_ s: String) -> String {
        var clean = s.trimmingCharacters(in: .whitespacesAndNewlines)
        if let nl = clean.firstIndex(where: { $0 == "\n" || $0 == "\r" }) {
            clean = String(clean[..<nl]).trimmingCharacters(in: .whitespaces)
        }
        guard clean.count > headlineCap else { return clean }
        return String(clean.prefix(headlineCap - 1)).trimmingCharacters(in: .whitespaces) + "…"
    }
}
