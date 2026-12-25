import CryptoKit
import Foundation
import Observation

/// Localized one-line human summary for a collapsed run of thinking and tool
/// calls, persisted once on the Mac in SQLite (`tool_group_summaries`) and
/// shared across Biny Chat and Herdr Chat.
struct ToolGroupSummaryText: Sendable, Equatable {
    var en: String
    var zh: String
    var ja: String
    var ru: String

    init(en: String, zh: String, ja: String, ru: String = "") {
        self.en = en
        self.zh = zh
        self.ja = ja
        self.ru = ru
    }

    init?(_ json: JSONValue?) {
        guard let j = json else { return nil }
        let en = j["en"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let zh = j["zh"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let ja = j["ja"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let ru = j["ru"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard !en.isEmpty || !zh.isEmpty || !ja.isEmpty || !ru.isEmpty else { return nil }
        self.en = en
        self.zh = zh
        self.ja = ja
        self.ru = ru
    }

    /// Read once (PM-391): `summary(for:)` runs in message rows' bodies, and
    /// `Locale.preferredLanguages` reads the preferences on every call. The
    /// app restarts when the language changes.
    static let preferredLanguages: [String] = Bundle.main.preferredLocalizations + Locale.preferredLanguages

    func localized(preferred: [String] = ToolGroupSummaryText.preferredLanguages) -> String {
        for raw in preferred {
            let lang = raw.lowercased()
            if lang.hasPrefix("zh"), !zh.isEmpty { return zh }
            if lang.hasPrefix("ja"), !ja.isEmpty { return ja }
            if lang.hasPrefix("ru"), !ru.isEmpty { return ru }
            if lang.hasPrefix("en"), !en.isEmpty { return en }
        }
        if !en.isEmpty { return en }
        if !zh.isEmpty { return zh }
        if !ja.isEmpty { return ja }
        return ru
    }
}

enum ToolGroupSummaries {
    /// Canonical cross-platform cache key: `<scope>:<first 16 hex chars of SHA-256>`.
    /// Bit-for-bit identical across Go, TypeScript, Swift, and Kotlin.
    static func segmentKey(scope: String, ids: [String]) -> String {
        let clean = ids.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
        guard !clean.isEmpty else { return "" }
        let input = scope + ":" + clean.joined(separator: "|")
        let digest = SHA256.hash(data: Data(input.utf8))
        let hex = digest.prefix(8).map { String(format: "%02x", $0) }.joined()
        return scope + ":" + hex
    }

    static func binyKey(for parts: [Part]) -> String {
        let ids = parts.compactMap { $0.kind == .tool ? $0.toolCallId : nil }.filter { !$0.isEmpty }
        return segmentKey(scope: "biny", ids: ids)
    }

    static func herdrKey(for items: [HerdrChatItem]) -> String {
        let ids = items.compactMap { item -> String? in
            guard item.kind == .tool, let t = item.tool else { return nil }
            let id = t.id.isEmpty ? item.id : t.id
            return id.isEmpty ? nil : id
        }
        return segmentKey(scope: "herdr", ids: ids)
    }
}

/// Process-wide in-memory cache and batched resolver for tool-group summaries.
@MainActor @Observable
final class ToolGroupSummaryStore {
    static let shared = ToolGroupSummaryStore()

    private(set) var cache: [String: ToolGroupSummaryText] = [:]
    @ObservationIgnored private var asked: Set<String> = []
    @ObservationIgnored private var binyOff = false
    @ObservationIgnored private var herdrOff = false

    func summary(for key: String) -> String? {
        guard !key.isEmpty, let entry = cache[key] else { return nil }
        let text = entry.localized()
        return text.isEmpty ? nil : text
    }

    func apply(_ key: String, _ text: ToolGroupSummaryText) {
        guard !key.isEmpty else { return }
        if cache[key] != text {
            cache[key] = text
        }
    }

    func applyJSON(key: String?, json: JSONValue?) {
        guard let key, !key.isEmpty, let text = ToolGroupSummaryText(json) else { return }
        apply(key, text)
    }

    func resetForTests() {
        cache.removeAll()
        asked.removeAll()
        binyOff = false
        herdrOff = false
    }

    func resolveBiny(backend: any Backend, threadId: String, messages: [ChatMessage]) async {
        guard !binyOff else { return }
        var payload: [JSONValue] = []
        var reqKeys: [String] = []
        for m in messages where m.role == .assistant {
            for parts in MessageRow.activitySegments(of: m) {
                let settled = parts.allSatisfy { p in
                    if p.kind == .reasoning { return p.state != "streaming" }
                    return ["output-available", "output-error", "output-denied"].contains(p.state ?? "")
                }
                guard settled else { continue }
                let toolIds = parts.compactMap { $0.kind == .tool ? $0.toolCallId : nil }.filter { !$0.isEmpty }
                guard !toolIds.isEmpty else { continue }
                let key = ToolGroupSummaries.segmentKey(scope: "biny", ids: toolIds)
                guard !key.isEmpty, cache[key] == nil, !asked.contains(key) else { continue }
                asked.insert(key)
                reqKeys.append(key)
                payload.append(.object([
                    "segmentKey": .string(key),
                    "messageId": .string(m.id),
                    "toolCallIds": .array(toolIds.map(JSONValue.string)),
                ]))
                if payload.count >= 100 { break }
            }
            if payload.count >= 100 { break }
        }
        guard !payload.isEmpty else { return }
        await runBinyBatch(backend: backend, threadId: threadId, segments: payload, reqKeys: reqKeys, generate: true, pollAttempt: 0)
    }

    private func runBinyBatch(
        backend: any Backend,
        threadId: String,
        segments: [JSONValue],
        reqKeys: [String],
        generate: Bool,
        pollAttempt: Int
    ) async {
        let body: JSONValue = .object([
            "threadId": .string(threadId),
            "generate": .bool(generate),
            "segments": .array(segments),
        ])
        guard let resp = try? await backend.post("/api/tool-group-summary/batch", json: body) else {
            if generate { for k in reqKeys { asked.remove(k) } }
            return
        }
        if resp.status == 404 {
            binyOff = true
            return
        }
        guard resp.isOK, let obj = resp.json?.object else { return }
        if let sums = obj["summaries"]?.object {
            for (k, v) in sums {
                applyJSON(key: k, json: v)
            }
        }
        guard pollAttempt < 2, let pending = obj["pending"]?.array?.compactMap(\.string), !pending.isEmpty else { return }
        let delay: Duration = pollAttempt == 0 ? .milliseconds(3500) : .seconds(6)
        Task { [weak self] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled, let self else { return }
            let still = pending.filter { self.cache[$0] == nil }
            guard !still.isEmpty else { return }
            let nextSegs = still.map { JSONValue.object(["segmentKey": .string($0)]) }
            await self.runBinyBatch(backend: backend, threadId: threadId, segments: nextSegs, reqKeys: [], generate: false, pollAttempt: pollAttempt + 1)
        }
    }

    func resolveHerdr(backend: any Backend, paneId: String, sessionId: String?, groups: [AgentChatGroup], working: Bool) async {
        guard !herdrOff else { return }
        let trailingID = working ? groups.last?.id : nil
        var payload: [JSONValue] = []
        var reqKeys: [String] = []
        for g in groups where g.isSteps {
            if g.id == trailingID { continue }
            let tools = g.items.compactMap(\.tool)
            guard !tools.isEmpty, tools.allSatisfy(\.done) else { continue }
            let key = ToolGroupSummaries.herdrKey(for: g.items)
            guard !key.isEmpty, cache[key] == nil, !asked.contains(key) else { continue }
            asked.insert(key)
            reqKeys.append(key)
            let toolPayload: [JSONValue] = g.items.prefix(40).compactMap { item in
                guard item.kind == .tool, let t = item.tool else { return nil }
                var o: [String: JSONValue] = [
                    "id": .string(t.id.isEmpty ? item.id : t.id),
                    "name": .string(t.name),
                ]
                if let s = t.summary, !s.isEmpty { o["summary"] = .string(String(s.prefix(120))) }
                if let arg = Self.herdrToolArg(t), !arg.isEmpty { o["arg"] = .string(arg) }
                if t.isError { o["is_error"] = .bool(true) }
                return .object(o)
            }
            let thinking: [JSONValue] = g.items.compactMap { item in
                guard item.kind == .thinking, let t = item.text?.trimmingCharacters(in: .whitespacesAndNewlines), !t.isEmpty else { return nil }
                return .string(String(t.prefix(240)))
            }.prefix(3).map { $0 }
            var gObj: [String: JSONValue] = [
                "segment_key": .string(key),
                "first_item_id": .string(g.id),
                "tools": .array(Array(toolPayload.prefix(24))),
            ]
            if !thinking.isEmpty { gObj["thinking"] = .array(thinking) }
            payload.append(.object(gObj))
            if payload.count >= 100 { break }
        }
        guard !payload.isEmpty else { return }
        await runHerdrBatch(backend: backend, paneId: paneId, sessionId: sessionId, groups: payload, reqKeys: reqKeys, generate: true, pollAttempt: 0)
    }

    private func runHerdrBatch(
        backend: any Backend,
        paneId: String,
        sessionId: String?,
        groups: [JSONValue],
        reqKeys: [String],
        generate: Bool,
        pollAttempt: Int
    ) async {
        var reqObj: [String: JSONValue] = [
            "pane_id": .string(paneId),
            "generate": .bool(generate),
            "groups": .array(groups),
        ]
        if let sessionId, !sessionId.isEmpty { reqObj["session_id"] = .string(sessionId) }
        guard let resp = try? await backend.post("/api/herdr/step-summaries", json: .object(reqObj)) else {
            if generate { for k in reqKeys { asked.remove(k) } }
            return
        }
        if resp.status == 404 {
            herdrOff = true
            return
        }
        guard resp.isOK, let obj = resp.json?.object else { return }
        if let sums = obj["summaries"]?.object {
            for (k, v) in sums {
                applyJSON(key: k, json: v)
            }
        }
        guard pollAttempt < 2, let pending = obj["pending"]?.array?.compactMap(\.string), !pending.isEmpty else { return }
        let delay: Duration = pollAttempt == 0 ? .milliseconds(3500) : .seconds(6)
        Task { [weak self] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled, let self else { return }
            let still = pending.filter { self.cache[$0] == nil }
            guard !still.isEmpty else { return }
            let nextGroups = still.map { JSONValue.object(["segment_key": .string($0)]) }
            await self.runHerdrBatch(backend: backend, paneId: paneId, sessionId: sessionId, groups: nextGroups, reqKeys: [], generate: false, pollAttempt: pollAttempt + 1)
        }
    }

    private static func herdrToolArg(_ t: HerdrToolCall) -> String? {
        for k in ["toolSummary", "description", "command", "CommandLine", "file_path", "filePath", "TargetFile", "path", "pattern", "query", "url", "prompt"] {
            if let s = t.string(k)?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty {
                let single = s.split(whereSeparator: \.isWhitespace).joined(separator: " ")
                return String(single.prefix(90))
            }
        }
        return nil
    }
}
