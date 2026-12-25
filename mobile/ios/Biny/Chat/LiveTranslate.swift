import Foundation
import MarkdownUI
import SwiftUI

// Live translation of agent output, under each finished block of Biny Chat
// and Herdr replies. The block cutting is a port of
// src/lib/liveTranslateChunks.ts and must cut the same text into the same
// blocks (the Mac caches translations by block text, so a block the desktop
// already paid for is free here); BinyTests/LiveTranslateTests runs the
// shared golden file against it.

struct LiveBlock: Equatable, Sendable {
    let text: String
    let start: Int
    let end: Int
    let done: Bool
    let translate: Bool
}

enum LiveChunks {
    private static func re(_ p: String, _ o: NSRegularExpression.Options = []) -> NSRegularExpression {
        try! NSRegularExpression(pattern: p, options: o)
    }
    nonisolated(unsafe) private static let fence = re("^ {0,3}(`{3,}|~{3,})")
    nonisolated(unsafe) private static let heading = re("^ {0,3}#{1,6}(\\s|$)")
    nonisolated(unsafe) private static let listItem = re("^\\s*([-*+]|\\d{1,9}[.)])\\s+\\S")
    nonisolated(unsafe) private static let quote = re("^ {0,3}>")
    nonisolated(unsafe) private static let table = re("^\\s*\\|")
    nonisolated(unsafe) private static let rule = re("^ {0,3}([-*_])(\\s*\\1){2,}\\s*$")
    nonisolated(unsafe) private static let htmlOnly = re("^\\s*</?[A-Za-z][^>]*>\\s*$")
    nonisolated(unsafe) private static let errorLine = re(
        "^\\s*(?:(?:error|fatal|panic|warning|exception)(?:\\[[^\\]]*\\])?:|Traceback \\(most recent call last\\)|[A-Za-z_.]*(?:Error|Exception):|at\\s+\\S+\\s+\\(.*:\\d+(?::\\d+)?\\)\\s*$)",
        .caseInsensitive)
    nonisolated(unsafe) private static let strips: [(NSRegularExpression, String)] = [
        (re("`+[^`]*`+"), " "),
        (re("\\]\\([^)]*\\)"), "]"),
        (re("https?://\\S+"), " "),
        (re("(?:^|\\s)(?:~|\\.{1,2})?/[^\\s]*"), " "),
        (re("[A-Za-z0-9_.-]+\\.[A-Za-z]{1,5}(?::\\d+)?\\b"), " "),
    ]

    private enum Kind { case para, heading, item, quote, skip }

    private static func has(_ r: NSRegularExpression, _ s: String) -> Bool {
        r.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) != nil
    }

    private static func kind(_ line: String) -> Kind {
        if has(heading, line) { return .heading }
        if has(rule, line) || has(table, line) || has(htmlOnly, line) { return .skip }
        if has(listItem, line) { return .item }
        if has(quote, line) { return .quote }
        return .para
    }

    private static func trim(_ s: String) -> String { s.trimmingCharacters(in: .whitespacesAndNewlines) }

    static func worthTranslating(_ text: String) -> Bool {
        let lines = text.components(separatedBy: "\n").filter { !trim($0).isEmpty }
        guard !lines.isEmpty else { return false }
        if lines.allSatisfy({ has(errorLine, $0) }) { return false }
        var prose = text
        for (r, with) in strips {
            prose = r.stringByReplacingMatches(in: prose, range: NSRange(prose.startIndex..., in: prose), withTemplate: with)
        }
        var letters = 0
        for u in prose.unicodeScalars where isLetter(u.value) { letters += 1 }
        return letters >= 3
    }

    /// Latin (with accents), CJK, kana, Hangul; the server tells which language.
    static func isLetter(_ c: UInt32) -> Bool {
        (65...90).contains(c) || (97...122).contains(c) || ((0xc0...0x24f).contains(c) && c != 0xd7 && c != 0xf7)
            || (0x3040...0x30ff).contains(c) || (0x3400...0x9fff).contains(c) || (0xac00...0xd7af).contains(c) || (0xf900...0xfaff).contains(c)
    }

    static func blocks(_ source: String, streaming: Bool) -> [LiveBlock] {
        let lines = source.components(separatedBy: "\n")
        var out: [LiveBlock] = []
        var cur: (kind: Kind, start: Int, end: Int)?
        var open: (ch: Character, len: Int)?

        func close(_ followed: Bool) {
            guard let c = cur else { return }
            let text = trim(lines[c.start...c.end].joined(separator: "\n"))
            if !text.isEmpty, c.kind != .skip {
                out.append(LiveBlock(text: text, start: c.start, end: c.end, done: followed, translate: worthTranslating(text)))
            }
            cur = nil
        }
        func fenceRun(_ line: String) -> String? {
            guard let m = fence.firstMatch(in: line, range: NSRange(line.startIndex..., in: line)),
                  let r = Range(m.range(at: 1), in: line) else { return nil }
            return String(line[r])
        }

        for (i, line) in lines.enumerated() {
            if let f = open {
                if let run = fenceRun(line), run.first == f.ch, run.count >= f.len, trim(line) == run { open = nil }
                continue
            }
            if let run = fenceRun(line) {
                close(true)
                open = (run.first!, run.count)
                continue
            }
            if trim(line).isEmpty {
                close(true)
                continue
            }
            let k = kind(line)
            if let c = cur {
                let joins: Bool
                switch k {
                case .para: joins = c.kind != .heading && c.kind != .skip
                case .quote: joins = c.kind == .quote
                case .skip: joins = c.kind == .skip
                default: joins = false
                }
                if joins {
                    cur?.end = i
                    continue
                }
                close(true)
            }
            cur = (k, i, i)
        }
        if let c = cur {
            let endedLine = c.end < lines.count - 1
            close(!streaming || (endedLine && c.kind == .heading))
        }
        return out
    }
}

enum LiveMode: String, CaseIterable, Sendable {
    case original, translation, bilingual

    var label: String {
        switch self {
        case .original: return String(localized: "Original")
        case .translation: return String(localized: "Translation")
        case .bilingual: return String(localized: "Bilingual")
        }
    }
}

/// A language live translation reads or writes (electron/live-translate.ts
/// SOURCES / TARGETS).
struct LiveLang: Hashable, Sendable {
    let code: String
    let name: String

    static let auto = "auto"
    static let targets: [LiveLang] = [
        .init(code: "zh-Hans", name: "简体中文"), .init(code: "zh-Hant", name: "繁體中文"), .init(code: "ja", name: "日本語"),
        .init(code: "ko", name: "한국어"), .init(code: "en", name: "English"), .init(code: "fr", name: "Français"),
        .init(code: "de", name: "Deutsch"), .init(code: "es", name: "Español"),
    ]
    static var sources: [LiveLang] {
        [.init(code: auto, name: String(localized: "Auto-detect"))] + [
            .init(code: "en", name: "English"), .init(code: "zh-Hans", name: "简体中文"), .init(code: "zh-Hant", name: "繁體中文"),
            .init(code: "ja", name: "日本語"), .init(code: "ko", name: "한국어"), .init(code: "es", name: "Español"),
            .init(code: "fr", name: "Français"), .init(code: "de", name: "Deutsch"),
        ]
    }

    /// The source is the target: nothing to translate, the feature is off.
    static func same(_ source: String, _ target: String) -> Bool { source != auto && source == target }
}

/// The model the Mac translates with, and which setting it comes from
/// (GET /api/translate/live/model).
struct LiveModelInfo: Equatable, Sendable {
    var model: String?
    var from: String?
    var label: String?

    init(model: String?, from: String?, label: String?) {
        self.model = model
        self.from = from
        self.label = label
    }

    init(_ json: JSONValue?) {
        model = json?["model"]?.string
        from = json?["from"]?.string
        label = json?["label"]?.string
    }

    /// "Using magpie:deepseek-v4-flash, from the tool model", as Settings says it.
    var line: String {
        guard let model, !model.isEmpty else { return String(localized: "No model to translate with: set a tool model") }
        let name = label.flatMap { $0.isEmpty ? nil : $0 } ?? model
        let source: String
        switch from {
        case "liveTranslation": source = String(localized: "the live translation model")
        case "toolModelAuto": source = String(localized: "the tool model (picked automatically)")
        default: source = String(localized: "the tool model")
        }
        return String(localized: "Using \(name), from \(source)")
    }
}

/// One block's translation, observed on its own so a translation arriving
/// redraws only the block it belongs to.
@MainActor @Observable
final class LiveSlot {
    var value: String?
    /// Asked of the Mac (queued or in flight) and not back yet: the
    /// original shimmers meanwhile. A block still being written is not asked.
    var translating = false
}

/// Queues the blocks on screen, sends them to the Mac in small batches (two
/// at a time), and keeps what comes back for the session. Blocks scrolled off
/// or replaced are dropped from the queue, and a batch nobody waits for any
/// more is cancelled. Failures leave the original showing, silently.
@MainActor @Observable
final class LiveTranslator {
    static let shared = LiveTranslator()
    static let modeKey = "liveTranslation.mode"
    static let sourceKey = "liveTranslation.source"
    static let targetKey = "liveTranslation.target"

    var mode: LiveMode {
        didSet {
            UserDefaults.standard.set(mode.rawValue, forKey: Self.modeKey)
            if mode == .original { dropAll() }
            Log.translate.info("mode → \(mode.rawValue)")
        }
    }

    /// The languages, the Mac's (Settings → Chat → Live translation there
    /// and here write the same liveTranslation settings); kept here too for
    /// when the Mac is away.
    private(set) var source: String
    private(set) var target: String
    /// The model the Mac translates with; nil until it says.
    private(set) var model: LiveModelInfo?

    /// The Mac translates at all: it has said with which model.
    var available: Bool { model != nil }
    var same: Bool { LiveLang.same(source, target) }
    /// "source>target", for views to notice a change of languages.
    var languages: String { source + ">" + target }
    /// Translating at all: a mode on, and two different languages.
    var active: Bool { mode != .original && !same }

    @ObservationIgnored private var backend: (any Backend)?
    /// Blocks the Mac says need no translating (already the target
    /// language, code, a URL): never asked again, shown as they are.
    private var skip: Set<String> = []
    /// Blocks the reader translated with the button under them while
    /// translation is off (LiveProseOnDemand): asked for whatever the mode.
    private(set) var asked: Set<String> = []
    /// Blocks asked for with nothing back yet (the button's spinner).
    private(set) var asking: Set<String> = []
    @ObservationIgnored private var slots: [String: LiveSlot] = [:]
    @ObservationIgnored private var interest: [String: Int] = [:]
    @ObservationIgnored private var queue: [String] = []
    @ObservationIgnored private var pending: Set<String> = [] {
        // Every way out of `pending` (an answer, a failure, a cancelled or
        // dropped batch) ends the slot's shimmer.
        didSet {
            for t in oldValue.subtracting(pending) { slots[t]?.translating = false }
            for t in pending.subtracting(oldValue) { slot(t).translating = true }
        }
    }
    @ObservationIgnored private var failedAt: [String: Date] = [:]
    /// wouldTranslate's answers for the languages set.
    @ObservationIgnored private var verdicts: [String: Bool] = [:]
    /// cut's, by the text of a whole block of a reply.
    @ObservationIgnored private var cuts: [String: Cut] = [:]
    @ObservationIgnored private var batches: [Int: (texts: [String], task: Task<Void, Never>)] = [:]
    @ObservationIgnored private var nextBatch = 0
    @ObservationIgnored private var flushTask: Task<Void, Never>?
    @ObservationIgnored private var unsupported = false

    private init() {
        mode = LiveMode(rawValue: UserDefaults.standard.string(forKey: Self.modeKey) ?? "") ?? .original
        source = UserDefaults.standard.string(forKey: Self.sourceKey) ?? LiveLang.auto
        target = UserDefaults.standard.string(forKey: Self.targetKey) ?? "zh-Hans"
    }

    func attach(_ backend: (any Backend)?) {
        dropAll()
        self.backend = backend
        unsupported = false
        model = nil
        guard let backend else { return }
        Task { [weak self] in
            // The Mac's languages: launch arguments (the UI tests') win.
            let r = try? await backend.get("/api/settings")
            guard let self, let lt = r?.json?["liveTranslation"] else { return }
            let argSource = ProcessInfo.processInfo.arguments.contains("-" + Self.sourceKey)
            let argTarget = ProcessInfo.processInfo.arguments.contains("-" + Self.targetKey)
            self.adopt(source: argSource ? nil : lt["source"]?.string, target: argTarget ? nil : lt["target"]?.string)
        }
        refreshModel()
    }

    /// Asks the Mac which model it translates with (Settings shows it).
    func refreshModel() {
        guard let backend else { return }
        Task { [weak self] in
            guard let r = try? await backend.get("/api/translate/live/model"), r.isOK else { return }
            self?.model = LiveModelInfo(r.json)
        }
    }

    /// Settings: the languages, here and on the Mac.
    func setLanguages(source: String, target: String) {
        adopt(source: source, target: target)
        guard let backend else { return }
        Task {
            _ = try? await backend.put("/api/settings", json: .object(["liveTranslation": .object(["source": .string(source), "target": .string(target)])]))
        }
    }

    private func adopt(source newSource: String?, target newTarget: String?) {
        let s = newSource.flatMap { $0.isEmpty ? nil : $0 } ?? source
        let t = newTarget.flatMap { $0.isEmpty ? nil : $0 } ?? target
        guard s != source || t != target else { return }
        source = s
        target = t
        UserDefaults.standard.set(s, forKey: Self.sourceKey)
        UserDefaults.standard.set(t, forKey: Self.targetKey)
        // Every translation was into the old target: start over.
        dropAll()
        for slot in slots.values { slot.value = nil }
        skip = []
        failedAt = [:]
        verdicts = [:]
        cuts = [:]
        Log.translate.info("languages → \(s) > \(t)\(LiveLang.same(s, t) ? " (the same: off)" : "")")
    }

    func slot(_ text: String) -> LiveSlot {
        if let s = slots[text] { return s }
        let s = LiveSlot()
        slots[text] = s
        return s
    }

    /// The view showing `texts` is on screen.
    func want(_ texts: [String]) {
        guard active || texts.allSatisfy(asked.contains), backend != nil, !unsupported, !texts.isEmpty else { return }
        var hits = 0
        for t in texts {
            interest[t, default: 0] += 1
            if slots[t]?.value != nil { hits += 1; continue }
            if pending.contains(t) || skip.contains(t) { continue }
            // Already in the target language, or nothing to translate: the
            // Mac would skip it, so it is skipped here before it is asked
            // for (and before it shimmers as if on its way).
            if !wouldTranslate(t) { skip.insert(t); continue }
            if let at = failedAt[t], Date().timeIntervalSince(at) < 120 { continue }
            pending.insert(t)
            queue.append(t)
            asking.insert(t)
        }
        if hits > 0 { Log.translate.debug("\(hits) block(s) from the session cache") }
        scheduleFlush()
    }

    /// The view showing `texts` left the screen or changed.
    func release(_ texts: [String]) {
        for t in texts {
            guard let n = interest[t] else { continue }
            if n <= 1 { interest[t] = nil } else { interest[t] = n - 1 }
        }
        for (id, b) in batches where b.texts.allSatisfy({ interest[$0] == nil }) {
            b.task.cancel()
            batches[id] = nil
            for t in b.texts { pending.remove(t); asking.remove(t) }
            Log.translate.info("cancelled a batch of \(b.texts.count) nobody is looking at")
        }
    }

    private func dropAll() {
        for b in batches.values { b.task.cancel() }
        batches = [:]
        queue = []
        pending = []
        asking = []
        flushTask?.cancel()
        flushTask = nil
    }

    private func scheduleFlush() {
        guard flushTask == nil, !queue.isEmpty else { return }
        flushTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(250))
            guard let self, !Task.isCancelled else { return }
            self.flushTask = nil
            self.flush()
        }
    }

    private func flush() {
        while batches.count < 2, !queue.isEmpty {
            var texts: [String] = []
            var chars = 0
            while let t = queue.first, texts.count < 12, chars + t.count <= 4000 || texts.isEmpty {
                queue.removeFirst()
                if interest[t] == nil || slots[t]?.value != nil || skip.contains(t) { pending.remove(t); asking.remove(t); continue }
                texts.append(t)
                chars += t.count
            }
            if texts.isEmpty { continue }
            send(texts)
        }
    }

    private func send(_ texts: [String]) {
        guard let backend else { return }
        let id = nextBatch
        nextBatch += 1
        let started = Date()
        let (source, target) = (source, target)
        let task = Task { [weak self] in
            var got: [String?] = Array(repeating: nil, count: texts.count)
            var skipped = Array(repeating: false, count: texts.count)
            var hits = 0
            var gone = false
            do {
                let r = try await backend.post("/api/translate/live", json: Self.request(texts, source: source, target: target))
                if r.status == 404 { gone = true }
                if r.isOK, let arr = r.json?["translations"]?.array, arr.count == texts.count {
                    got = arr.map(\.string)
                    hits = r.json?["hits"]?.int ?? 0
                    if let s = r.json?["skipped"]?.array, s.count == texts.count { skipped = s.map { $0.bool ?? false } }
                }
            } catch {}
            // The languages changed while it was out: it was for the old ones.
            guard let self, !Task.isCancelled, self.source == source, self.target == target else { return }
            self.batches[id] = nil
            if gone, !self.unsupported {
                self.unsupported = true
                Log.translate.info("this Mac has no live translation (update Biny on it)")
            }
            var failed = 0
            var none = 0
            for (i, t) in texts.enumerated() {
                self.pending.remove(t)
                self.asking.remove(t)
                if skipped[i] { self.skip.insert(t); none += 1 } else if let v = got[i] { self.slot(t).value = v } else { self.failedAt[t] = Date(); failed += 1 }
            }
            Log.translate.info("\(texts.count) block(s) \(source) > \(target): \(none) not to translate, \(hits) from the Mac's cache, \(failed) failed, \(Int(Date().timeIntervalSince(started) * 1000))ms")
            self.flush()
            self.scheduleFlush()
        }
        batches[id] = (texts, task)
    }

    /// The body of POST /api/translate/live.
    nonisolated static func request(_ texts: [String], source: String, target: String) -> JSONValue {
        .object(["segments": .array(texts.map { .string($0) }), "source": .string(source), "target": .string(target)])
    }

    /// Tests: what the Mac said of a batch, as send takes it in.
    func take(_ texts: [String], translations: [String?], skipped: [Bool]) {
        for (i, t) in texts.enumerated() {
            pending.remove(t)
            asking.remove(t)
            if skipped[i] { skip.insert(t) } else if let v = translations[i] { slot(t).value = v }
        }
    }

    func isSkipped(_ text: String) -> Bool { skip.contains(text) }

    /// Whether the Mac would translate this block between the languages set
    /// (its own detector, LiveLanguage); what it says of a batch still wins.
    func wouldTranslate(_ text: String) -> Bool {
        if let v = verdicts[text] { return v }
        if verdicts.count > 4000 { verdicts = [:] }
        let v = LiveLanguage.shouldTranslate(text, source: source, target: target)
        verdicts[text] = v
        return v
    }

    /// A finished block of a reply as LiveProseOnDemand asks about it.
    struct Cut {
        let blocks: [LiveBlock]
        /// Those the Mac would translate between the languages set.
        let foreign: [String]
    }

    /// Kept: a row is made again each time it scrolls in, and would have its
    /// blocks split and judged again each time.
    func cut(_ text: String) -> Cut {
        if let hit = cuts[text] { return hit }
        if cuts.count > 2000 { cuts = [:] }
        let blocks = LiveChunks.blocks(text, streaming: false)
        let made = Cut(blocks: blocks, foreign: blocks.filter { $0.done && $0.translate && wouldTranslate($0.text) }.map(\.text))
        cuts[text] = made
        return made
    }

    /// The button under a block: translate these, or put the translation away.
    func ask(_ texts: [String]) {
        asked.formUnion(texts)
        for t in texts { failedAt[t] = nil }
    }

    func unask(_ texts: [String]) { asked.subtract(texts) }

    /// On its way: asked for, nothing back yet (the button's spinner, the
    /// original's shimmer).
    func isTranslating(_ text: String) -> Bool { asking.contains(text) && slots[text]?.value == nil && !skip.contains(text) }
}

extension EnvironmentValues {
    /// Set by the chat views whose assistant text may be translated.
    @Entry var liveTranslatable = false
}

/// A prose block of an assistant reply, with its translation under it (or in
/// its place). Outside a chat, or with translation off, it is the block alone.
struct LiveProse<Original: View>: View {
    let text: String
    let live: Bool
    @ViewBuilder let original: () -> Original
    @Environment(\.liveTranslatable) private var translatable

    var body: some View {
        let translatable = translatable && LiveTranslator.shared.available
        if translatable, LiveTranslator.shared.active {
            LiveProseTranslated(text: text, live: live, mode: LiveTranslator.shared.mode, original: original)
        } else if translatable, !LiveTranslator.shared.same {
            LiveProseOnDemand(text: text, live: live, original: original)
        } else {
            original()
        }
    }
}

/// Translation off: prose in another language than the target (by the
/// Mac's own detector, LiveLanguage) gets a small translate button under it,
/// and its translation shows under it on a tap (a second tap puts it away).
/// Asked for by Been on Discord: the long-press mode was hard to find.
private struct LiveProseOnDemand<Original: View>: View {
    let text: String
    let live: Bool
    @ViewBuilder let original: () -> Original
    /// Set once there was something to put under the block, or may yet be
    /// (still being written): from then on the original keeps its place in
    /// the stack, so it is never made again under the reader.
    private final class Stacked { var on = false }
    @State private var stacked = Stacked()

    var body: some View {
        // Still being written: no button until it stands.
        let cut = live ? nil : LiveTranslator.shared.cut(text)
        // Most blocks read in the reader's own language: just themselves.
        if !stacked.on, let cut, cut.foreign.isEmpty {
            original()
        } else {
            let _ = stacked.on = true
            LiveProseStack(cut: cut ?? .init(blocks: [], foreign: []), original: original)
        }
    }
}

private struct LiveProseStack<Original: View>: View {
    let cut: LiveTranslator.Cut
    @ViewBuilder let original: () -> Original
    /// The blocks this view asked the translator for (want / release pairs).
    @State private var held: [String] = []

    var body: some View {
        let lt = LiveTranslator.shared
        let blocks = cut.blocks
        let open = cut.foreign.filter { !lt.isSkipped($0) }
        let on = !open.isEmpty && open.allSatisfy(lt.asked.contains)
        let got = Dictionary(open.compactMap { t in lt.slot(t).value.map { (t, $0) } }, uniquingKeysWith: { a, _ in a })
        let busy = on && open.contains(where: lt.isTranslating)
        VStack(alignment: .leading, spacing: 6) {
            original()
            if on, !got.isEmpty {
                LiveTranslationText(text: LiveCompose.joined(blocks: blocks, with: got), muted: true)
                    .transition(.opacity)
            }
            if !open.isEmpty {
                Button {
                    if on, !busy, got.count == open.count { lt.unask(open) } else { lt.ask(open); hold(open, force: true) }
                } label: {
                    ZStack {
                        if busy {
                            Spinner(size: .mini)
                        } else {
                            Image(systemName: on && !got.isEmpty ? "character.bubble.fill" : "character.bubble")
                                .font(.system(size: 13))
                                .foregroundStyle(.secondary)
                        }
                    }
                    .frame(width: 30, height: 24)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .padding(.leading, -7)
                .accessibilityLabel(on && !got.isEmpty ? String(localized: "Hide translation") : String(localized: "Translate"))
            }
        }
        .animation(.timingCurve(0.23, 1, 0.32, 1, duration: 0.22), value: got.count)
        .onAppear { hold(on ? open : []) }
        .onDisappear { hold([]) }
        .onChange(of: on ? open : []) { _, new in hold(new) }
        // New languages dropped every translation: ask again for these.
        .onChange(of: lt.languages) {
            let h = held
            hold([])
            hold(h)
        }
    }

    /// Keeps the translator asked for exactly `texts`; `force` asks again
    /// for blocks already held (a retry after a failure).
    private func hold(_ texts: [String], force: Bool = false) {
        guard texts != held || force else { return }
        LiveTranslator.shared.want(texts)
        LiveTranslator.shared.release(held)
        held = texts
    }
}

private struct LiveProseTranslated<Original: View>: View {
    let text: String
    let live: Bool
    let mode: LiveMode
    @ViewBuilder let original: () -> Original
    /// The text as it last stood still for LiveCompose.settle; nil until
    /// first seen (a reply seen first is settled). A herdr reply grows
    /// without `live`, so one still changing holds its last block back:
    /// it may be half a sentence.
    @State private var settled: String?
    /// A translation was seen on its way here: it fades in when it lands.
    /// One already cached when the reply is first shown just stands there.
    @State private var fades = false
    /// The band, from LiveTranslating.wait into `translating` until the
    /// original is back to full: it leaves with the dimming instead of
    /// cutting off, and the original is not rebuilt mid-ease.
    @State private var shimmering = false
    /// Set a frame after `shimmering`, so the dim eases in on the view the
    /// band runs on (turning the band on rebuilds the original).
    @State private var dimmed = false

    var body: some View {
        let writing = settled != nil && settled != text
        let blocks = LiveChunks.blocks(text, streaming: live || writing)
        let wanted = blocks.filter { $0.done && $0.translate }.map(\.text)
        let slots = wanted.map { LiveTranslator.shared.slot($0) }
        let got = Dictionary(zip(wanted, slots.map(\.value)), uniquingKeysWith: { a, _ in a }).compactMapValues { $0 }
        let translating = slots.contains { $0.translating && $0.value == nil }
        Group {
            if mode == .translation, !got.isEmpty {
                // A list half translated still shimmers for the rest.
                LiveTranslationText(text: LiveCompose.replacing(text, blocks: blocks, with: got), muted: false)
                    .modifier(LiveTranslating(dimmed: dimmed, shimmering: shimmering))
                    .modifier(LiveFadeIn(on: fades))
            } else {
                VStack(alignment: .leading, spacing: 6) {
                    original()
                        .modifier(LiveTranslating(dimmed: dimmed, shimmering: shimmering))
                    if mode == .bilingual, !got.isEmpty {
                        LiveTranslationText(text: LiveCompose.joined(blocks: blocks, with: got), muted: true)
                            .modifier(LiveFadeIn(on: fades))
                    }
                }
            }
        }
        .onChange(of: translating, initial: true) {
            if translating { fades = true }
        }
        .task(id: translating) {
            if translating {
                // As on desktop: an answer inside the wait (the batching
                // plus a quick cache hit) never flashes a dim, only fades in.
                try? await Task.sleep(for: LiveTranslating.wait)
                guard !Task.isCancelled else { return }
                shimmering = true
                try? await Task.sleep(for: .milliseconds(20))
                if !Task.isCancelled { dimmed = true }
            } else {
                dimmed = false
                guard shimmering else { return }
                try? await Task.sleep(for: LiveTranslating.back)
                if !Task.isCancelled { shimmering = false }
            }
        }
        .onAppear { LiveTranslator.shared.want(wanted) }
        .onDisappear { LiveTranslator.shared.release(wanted) }
        .onChange(of: wanted) { old, new in
            LiveTranslator.shared.want(new)
            LiveTranslator.shared.release(old)
        }
        // New languages dropped every translation: ask again for these.
        .onChange(of: LiveTranslator.shared.languages) {
            LiveTranslator.shared.release(wanted)
            LiveTranslator.shared.want(wanted)
        }
        .task(id: text) {
            if settled == nil { settled = text; return }
            try? await Task.sleep(for: LiveCompose.settle)
            if !Task.isCancelled { settled = text }
        }
    }
}

/// A block whose translation is on its way: past `wait`, the original eases
/// to dimmed under the "Thinking…" shimmer (Reduce Motion: dimmed, still),
/// and eases back to full when it lands. Timings are the desktop's.
private struct LiveTranslating: ViewModifier {
    let dimmed: Bool
    let shimmering: Bool

    static let wait: Duration = .milliseconds(450)
    static let back: Duration = .milliseconds(150)

    func body(content: Content) -> some View {
        // Dimmed under the band, not over it: the band lights the text's own
        // pixels, and on text at full strength there is nothing to light.
        content
            .opacity(dimmed ? 0.55 : 1)
            .animation(.timingCurve(0.23, 1, 0.32, 1, duration: dimmed ? 0.25 : 0.15), value: dimmed)
            .shimmer(active: shimmering, translucent: true)
    }
}

/// A translation that landed while on screen fades in, opacity only
/// (cubic-bezier(.23, 1, .32, 1), as on desktop and Android).
private struct LiveFadeIn: ViewModifier {
    /// Decided once, as it is first shown: a translation already there
    /// stays put when a later block of the same text goes out.
    @State private var shown: Bool

    init(on: Bool) { _shown = State(initialValue: !on) }

    func body(content: Content) -> some View {
        content
            .opacity(shown ? 1 : 0)
            .onAppear {
                guard !shown else { return }
                withAnimation(.timingCurve(0.23, 1, 0.32, 1, duration: 0.22)) { shown = true }
            }
    }
}

/// Puts translations into a reply's prose (LiveProse).
enum LiveCompose {
    /// How long a reply's text stands still before its last block counts as done.
    static let settle: Duration = .milliseconds(1200)

    /// The block with each translated piece put where it stood.
    static func replacing(_ text: String, blocks: [LiveBlock], with got: [String: String]) -> String {
        var lines = text.components(separatedBy: "\n")
        for b in blocks.reversed() {
            guard let t = got[b.text], b.end < lines.count else { continue }
            lines.replaceSubrange(b.start...b.end, with: [t])
        }
        return lines.joined(separator: "\n")
    }

    /// The translations alone, in order (list items stay one list).
    static func joined(blocks: [LiveBlock], with got: [String: String]) -> String {
        var out = ""
        var prevItem = false
        for b in blocks {
            guard let t = got[b.text] else { continue }
            let item = b.text.first.map { "-*+0123456789".contains($0) } ?? false
            if !out.isEmpty { out += (item && prevItem) ? "\n" : "\n\n" }
            out += t
            prevItem = item
        }
        return out
    }
}

private struct LiveTranslationText: View {
    let text: String
    let muted: Bool

    @Environment(\.dynamicTypeSize) private var typeSize

    @MainActor static func muted(_ typeSize: DynamicTypeSize) -> MarkdownUI.Theme {
        MarkdownUI.Theme.biny(typeSize).text {
            FontSize(typeSize.markdownThemePoints(typeSize.markdownBody - 1))
            ForegroundColor(.secondary)
        }
    }

    var body: some View {
        let mathSize = muted ? max(12, typeSize.markdownBody - 1) : typeSize.markdownBody
        // In the theme: a text style outside it is overwritten by the theme's.
        let md = Markdown(MarkdownCache.content(text))
            .markdownTheme(muted ? Self.muted(typeSize) : .biny(typeSize))
            .markdownImageProvider(BinyImageProvider(fontSize: mathSize))
            .markdownInlineImageProvider(BinyInlineImageProvider(fontSize: mathSize))
            .modifier(SelectableUnlessLinked(linked: MarkdownCache.hasLink(text)))
        if muted {
            md
                .padding(.leading, 10)
                .overlay(alignment: .leading) {
                    RoundedRectangle(cornerRadius: 1).fill(Color.secondary.opacity(0.25)).frame(width: 2)
                }
        } else {
            md
        }
    }
}
