// The replies a finished turn suggests, as a row of chips over the
// composer: Claude Code's own next prompt, then the replies the Mac's tool
// model wrote for the turn (POST /api/herdr/replies), each sent with one
// tap. Without a tool model (or from an older Mac) they are read out of the
// agent's last message: what it offered to do ("我可以把…", "Want me to
// push it?"), as the person would ask for it. The desktop's
// herdr/replies.go; Android's AgentReplies.kt.

import Foundation

enum AgentReplies {
    /// At most this many chips: a row, not a list.
    static let limit = 3

    /// The chips for a turn: the suggestion first, then `replies`, without
    /// repeats, at most `limit` in all.
    static func chips(suggestion: String?, replies: [String]) -> [String] {
        var out: [String] = []
        for s in [suggestion].compactMap({ $0 }).map(stripCode) + replies {
            let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
            let key = t.lowercased()
            if !t.isEmpty, out.count < limit, !out.contains(where: { $0.lowercased() == key }) { out.append(t) }
        }
        return out
    }

    /// The chips with the replies read from the agent's last message.
    static func chips(suggestion: String?, lastReply text: String?) -> [String] {
        chips(suggestion: suggestion, replies: offers(in: text ?? ""))
    }

    /// The agent's last message, the user's ask before it and its id, when
    /// the chat ends on that message (nil when the user spoke since).
    static func lastTurn(_ items: [HerdrChatItem]) -> (id: String, reply: String, ask: String)? {
        guard let i = items.lastIndex(where: { $0.kind == .assistant && !($0.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty })
        else { return nil }
        if let u = items.lastIndex(where: { $0.kind == .user }), u > i { return nil }
        let ask = items[..<i].last(where: { $0.kind == .user && !$0.queued })?.text ?? ""
        return (items[i].id, items[i].text ?? "", ask)
    }

    /// What the Mac answered to POST /api/herdr/replies: the replies when
    /// its tool model wrote them (even none), [] when suggestions are off,
    /// nil when the client reads its own (no tool model, it failed).
    static func answer(_ j: JSONValue?) -> [String]? {
        guard let j, j["error"] == nil else { return nil }
        if j["made"]?.bool == true {
            return (j["replies"]?.array ?? []).compactMap { $0.string?.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
        }
        return j["reason"]?.string == "off" ? [] : nil
    }

    /// What the agent offered to do next, as the person would ask for it.
    static func offers(in text: String) -> [String] {
        var out: [String] = []
        for sentence in sentences(of: stripCode(text)) {
            guard let offer = offer(in: sentence) else { continue }
            if !out.contains(offer) { out.append(offer) }
            if out.count == limit { break }
        }
        return out
    }

    // MARK: - Parsing

    /// Code says nothing about offers, and its "?" ends no sentence. A chip
    /// is plain text, sent as typed: an offer's **bold**, ~~strike~~ and
    /// [links](…) are their words alone (the chip read "顺手把 **TestFlight…").
    private static func stripCode(_ text: String) -> String {
        text.replacing(/```[\s\S]*?```/, with: "\n").replacing(/`([^`\n]*)`/) { String($0.output.1) }
            .replacing(/\[([^\]\n]*)\]\([^)\n]*\)/) { String($0.output.1) }
            .replacing(/\*\*(.+?)\*\*|__(.+?)__|~~(.+?)~~/) { String($0.output.1 ?? $0.output.2 ?? $0.output.3 ?? "") }
            .replacing(/(^|[^\w*])\*([^\s*][^*\n]*?)\*/) { String($0.output.1) + String($0.output.2) }
    }

    private static func sentences(of text: String) -> [String] {
        var out: [String] = []
        var cur = ""
        for ch in text {
            if ch == "\n" || ch == "。" || ch == "！" || ch == "？" || ch == "?" || ch == "!" {
                if ch == "？" || ch == "?" { cur.append("?") }
                out.append(cur)
                cur = ""
            } else if ch == ".", cur.last.map({ !$0.isNumber }) ?? true {
                // "0.4.1444" stays one word; ". " ends an English sentence.
                out.append(cur)
                cur = ""
            } else {
                cur.append(ch)
            }
        }
        out.append(cur)
        return out.map { $0.trimmingCharacters(in: .whitespaces).replacing(/^[-*•>\s]+|^\d+[.)、]\s*/, with: "") }
            .filter { !$0.isEmpty }
    }

    /// Chinese openers, longest first: what follows is the offer.
    private static let zhTriggers = ["需要的话我可以", "如果需要我可以", "我也可以", "我还可以", "我可以再", "要不要我", "需要我", "我可以", "要我", "要不要"]
    /// These offer only in a question: "要不要" alone is as often "要不要紧".
    private static let zhAskOnly: Set<String> = ["要不要我", "需要我", "要我", "要不要"]
    /// An opener starts a clause after these too ("你愿意的话我可以…").
    private static let zhAfter = ["的话", "愿意", "如果", "要是", "另外", "然后", "接下来", "下一步", "此外", "或者", "所以", "现在", "之后", "你"]
    private static let zhLeads = ["再帮你", "帮你", "顺手", "顺便", "再", "直接", "接着", "继续"]
    /// "我可以确认…" reports, it doesn't offer.
    private static let zhNonOffers = ["确认", "肯定", "保证", "看到", "看出", "想到", "推测", "判断", "说明", "告诉你", "理解", "说"]
    /// English openers, matched case-insensitively at a word's start.
    private static let enTriggers = ["would you like me to ", "do you want me to ", "let me know if you'd like me to ", "let me know if you want me to ",
                                     "if you'd like, i can ", "if you want, i can ", "if you like, i can ", "want me to ", "should i ", "shall i ",
                                     "i can also ", "i could also ", "i can ", "i could "]
    /// These offer only as a clause's start: "This means I can drop it" offers nothing.
    private static let enClauseOnly: Set<String> = ["i can also ", "i could also ", "i can ", "i could "]
    private static let enNonOffers = ["confirm", "see ", "tell ", "say ", "understand", "not ", "only ", "think", "imagine", "guess", "also see"]

    private static func zhClauseStart(_ before: Substring) -> Bool {
        guard let last = before.last else { return true }
        return "，,：:；;、（( ".contains(last) || zhAfter.contains { before.hasSuffix($0) }
    }

    /// nil when the sentence holds no Chinese opener; .some(nil) when it
    /// does but offers nothing (it is then not read as English).
    private static func zhOffer(in sentence: String) -> String?? {
        let asks = sentence.hasSuffix("?")
        var i = sentence.startIndex
        while i < sentence.endIndex {
            let tail = sentence[i...]
            for t in zhTriggers where tail.hasPrefix(t) && zhClauseStart(sentence[..<i]) {
                var rest = String(tail.dropFirst(t.count))
                // "不需要我们手动处理" is no offer, nor is "需要我们…".
                if rest.hasPrefix("们") || (zhAskOnly.contains(t) && !asks) { continue }
                for lead in zhLeads where rest.hasPrefix(lead) && rest.count > lead.count + 3 {
                    rest.removeFirst(lead.count)
                    break
                }
                if zhNonOffers.contains(where: rest.hasPrefix) { return .some(nil) }
                rest = rest.replacing(/(吗|呢|吧|嘛)?\??$/, with: "")
                    .replacing(/[，,]\s*(你看|你觉得|要不要|如何|怎么样|可以吗|好吗).*$/, with: "")
                return .some(tidy(rest, zh: true))
            }
            i = sentence.index(after: i)
        }
        return nil
    }

    private static func offer(in sentence: String) -> String? {
        if let zh = zhOffer(in: sentence) { return zh }
        let chars = Array(sentence)
        let lower = String(chars.map { ch -> Character in
            if ch == "’" { return "'" }
            let l = ch.lowercased()
            return l.count == 1 ? Character(l) : ch
        })
        let lowerChars = Array(lower)
        guard lowerChars.count == chars.count else { return nil }
        for t in enTriggers {
            var from = lower.startIndex
            while let r = lower.range(of: t, range: from..<lower.endIndex) {
                from = lower.index(after: r.lowerBound)
                let start = lower.distance(from: lower.startIndex, to: r.lowerBound)
                if start > 0 {
                    if enClauseOnly.contains(t) {
                        let before = lower[..<r.lowerBound].trimmingCharacters(in: .whitespaces)
                        if let b = before.last, !",;:(—–".contains(b) { continue }
                    } else {
                        let b = lowerChars[start - 1]
                        guard b == " " || b == "," || b == "(" else { continue }
                    }
                }
                var rest = String(chars[(start + t.count)...])
                if enNonOffers.contains(where: rest.lowercased().hasPrefix) { return nil }
                rest = rest.replacing(/\s*\??$/, with: "")
                    .replacing(/(?i)\s+(if you (like|want|'d like)|too|as well|next|for you|instead)\s*$/, with: "")
                    .replacing(/(?i)\s*[,—–-]\s*(just )?let me know.*$/, with: "")
                return tidy(rest, zh: false)
            }
        }
        return nil
    }

    private static func tidy(_ s: String, zh: Bool) -> String? {
        var t = s.trimmingCharacters(in: .whitespacesAndNewlines.union(.init(charactersIn: "，,：:；;")))
        // An offer to talk about it, not do it, isn't a reply to send.
        guard t.count >= (zh ? 2 : 4), t.count <= 120 else { return nil }
        if !zh, let f = t.first { t = f.uppercased() + t.dropFirst() }
        return t
    }
}
