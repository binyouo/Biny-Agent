import Foundation

/// How full the model's context window is: GET /api/threads/:id/context-usage
/// and the `context_usage_update` broadcast, as the composer's ring shows it.
struct ContextUsage: Equatable, Sendable {
    var percent: Double
    var totalTokens: Int
    var contextWindow: Int

    init(percent: Double, totalTokens: Int, contextWindow: Int) {
        self.percent = percent
        self.totalTokens = totalTokens
        self.contextWindow = contextWindow
    }

    init?(_ json: JSONValue) {
        guard let percent = json["usagePercent"]?.double else { return nil }
        self.percent = percent
        totalTokens = json["totalTokens"]?.int ?? 0
        contextWindow = json["contextWindow"]?.int ?? 0
    }

    /// Rounded half up, as the desktop's gauge rounds it.
    var shown: Int { Int((percent + 0.5).rounded(.down)) }

    static func tokens(_ n: Int) -> String {
        if n >= 1_000_000 { return String(format: "%.1fM", Double(n) / 1e6) }
        if n >= 1000 { return String(format: "%.1fK", Double(n) / 1e3) }
        return "\(n)"
    }

    /// The figure on its own in a composer's tools row: "48K", "1.2M".
    static func brief(_ n: Int) -> String {
        if n >= 999_500 {
            let m = String(format: "%.1f", Double(n) / 1e6)
            return (m.hasSuffix(".0") ? String(m.dropLast(2)) : m) + "M"
        }
        if n >= 1000 { return "\(Int((Double(n) / 1e3).rounded()))K" }
        return "\(n)"
    }
}
