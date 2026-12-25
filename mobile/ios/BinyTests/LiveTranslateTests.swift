import XCTest
@testable import Biny

/// The block cutting matches src/lib/liveTranslateChunks.ts on the shared
/// golden file: the Mac caches translations by block text, so a block cut
/// differently here would be paid for twice.
final class LiveTranslateTests: XCTestCase {
    func testGoldenBlocks() throws {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("shared/lib/__fixtures__/live-translate-chunks.json")
        let cases = try XCTUnwrap(JSONValue.parse(String(contentsOf: url, encoding: .utf8))?.array)
        XCTAssertGreaterThan(cases.count, 10)
        for c in cases {
            let name = c["name"]?.string ?? "?"
            let got = LiveChunks.blocks(c["source"]?.string ?? "", streaming: c["streaming"]?.bool ?? false)
            let want = c["blocks"]?.array ?? []
            XCTAssertEqual(got.count, want.count, "\(name): \(got.map(\.text))")
            for (g, w) in zip(got, want) {
                XCTAssertEqual(g.text, w["text"]?.string, name)
                XCTAssertEqual(g.done, w["done"]?.bool, name)
                XCTAssertEqual(g.translate, w["translate"]?.bool, name)
            }
        }
    }

    func testTranslationTakesEachBlocksPlace() {
        let text = "First line.\n\n- item one\n- item two"
        let blocks = LiveChunks.blocks(text, streaming: false)
        let got = ["First line.": "第一行。", "- item two": "- 第二项"]
        XCTAssertEqual(LiveCompose.replacing(text, blocks: blocks, with: got), "第一行。\n\n- item one\n- 第二项")
    }

    func testRequestCarriesTheLanguages() {
        let body = LiveTranslator.request(["Hello there."], source: "en", target: "ja")
        XCTAssertEqual(body["source"]?.string, "en")
        XCTAssertEqual(body["target"]?.string, "ja")
        XCTAssertEqual(body["segments"]?.array?.compactMap(\.string), ["Hello there."])
    }

    func testSameLanguageIsOff() {
        XCTAssertTrue(LiveLang.same("zh-Hans", "zh-Hans"))
        XCTAssertFalse(LiveLang.same("auto", "zh-Hans"))
        XCTAssertFalse(LiveLang.same("en", "zh-Hans"))
        XCTAssertEqual(LiveLang.sources.first?.code, "auto")
        XCTAssertEqual(Set(LiveLang.sources.dropFirst().map(\.code)), Set(LiveLang.targets.map(\.code)))
    }

    @MainActor
    func testSkippedBlocksGetNoTranslation() {
        let lt = LiveTranslator.shared
        let texts = ["I traced the flicker.", "我先确认了一下。", "All tests pass."]
        lt.take(texts, translations: ["我追到了闪烁。", nil, "测试都过了。"], skipped: [false, true, false])
        XCTAssertTrue(lt.isSkipped("我先确认了一下。"))
        XCTAssertNil(lt.slot("我先确认了一下。").value)
        XCTAssertEqual(lt.slot("I traced the flicker.").value, "我追到了闪烁。")
        // A bilingual line holds only the translated blocks: no blank line for the skipped one.
        let text = texts.joined(separator: "\n\n")
        let blocks = LiveChunks.blocks(text, streaming: false)
        let got = ["I traced the flicker.": "我追到了闪烁。", "All tests pass.": "测试都过了。"]
        XCTAssertEqual(LiveCompose.joined(blocks: blocks, with: got), "我追到了闪烁。\n\n测试都过了。")
        XCTAssertEqual(LiveCompose.replacing(text, blocks: blocks, with: got), "我追到了闪烁。\n\n我先确认了一下。\n\n测试都过了。")
    }

    /// A stand-in Mac whose translations take `hold` seconds and come back
    /// with `status`.
    private final class HeldBackend: Backend, @unchecked Sendable {
        let status: Int
        let hold: Double
        private(set) var asked = 0
        /// Every block sent, in order.
        private(set) var segments: [String] = []
        init(status: Int, hold: Double) { self.status = status; self.hold = hold }
        var displayName: String { "fake" }
        var isEncrypted: Bool { true }
        func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
            guard path == "/api/translate/live" else { return HTTPResponse(status: 404, headers: [:], body: Data()) }
            let sent = body.flatMap { JSONValue.parse($0) }?["segments"]?.array?.compactMap(\.string) ?? []
            await MainActor.run { asked += 1; segments += sent }
            try await Task.sleep(for: .seconds(hold))
            return HTTPResponse(status: status, headers: [:], body: Data(#"{"error":"no model"}"#.utf8))
        }
        func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) {
            throw RelayError.notConnected
        }
        func socket(path: String) async throws -> any BackendSocket { throw RelayError.notConnected }
        func shutdown() async {}
    }

    @MainActor
    private func until(_ what: String, _ ok: () -> Bool) async throws {
        for _ in 0..<100 where !ok() { try await Task.sleep(for: .milliseconds(50)) }
        XCTAssertTrue(ok(), what)
    }

    /// The original shimmers from the moment its block is asked for until
    /// the answer, a failure or nobody looking any more ends it.
    @MainActor
    func testTranslatingLastsWhileTheBlockIsOut() async throws {
        let lt = LiveTranslator.shared
        let (mode, source, target) = (lt.mode, lt.source, lt.target)
        defer { lt.attach(nil); lt.mode = mode; lt.setLanguages(source: source, target: target) }
        lt.setLanguages(source: "auto", target: "zh-Hans")
        let (a, b, c) = ("The cache was cold on the first run.", "Retries back off exponentially.", "The panel closes on Escape.")

        lt.attach(HeldBackend(status: 200, hold: 5))
        lt.mode = .bilingual
        XCTAssertTrue(lt.active)
        XCTAssertFalse(lt.isTranslating(a))
        lt.want([a])
        XCTAssertTrue(lt.isTranslating(a), "asked for: translating")
        XCTAssertTrue(lt.slot(a).translating)
        lt.take([a], translations: ["第一次运行时缓存是冷的。"], skipped: [false])
        XCTAssertFalse(lt.isTranslating(a), "answered: no longer translating")
        XCTAssertEqual(lt.slot(a).value, "第一次运行时缓存是冷的。")
        lt.release([a])

        // A failed request: back to the plain original.
        let failing = HeldBackend(status: 500, hold: 0.1)
        lt.attach(failing)
        lt.want([b])
        XCTAssertTrue(lt.isTranslating(b))
        try await until("the batch went out") { failing.asked == 1 }
        try await until("a failure ends it") { !lt.isTranslating(b) }
        XCTAssertNil(lt.slot(b).value)
        lt.release([b])

        // A batch in flight that nobody looks at any more is cancelled.
        let slow = HeldBackend(status: 200, hold: 30)
        lt.attach(slow)
        lt.want([c])
        try await until("the batch went out") { slow.asked == 1 }
        XCTAssertTrue(lt.isTranslating(c), "in flight: translating")
        lt.release([c])
        XCTAssertFalse(lt.isTranslating(c), "released: no longer translating")

        // Translation turned off drops everything still out.
        lt.attach(HeldBackend(status: 200, hold: 30))
        lt.want([c])
        XCTAssertTrue(lt.isTranslating(c))
        lt.mode = .original
        XCTAssertFalse(lt.isTranslating(c))
        lt.release([c])
    }

    func testModelLine() {
        let own = LiveModelInfo(model: "p1:gpt-5-nano", from: "liveTranslation", label: "OpenAI:gpt-5-nano")
        XCTAssertEqual(own.line, String(localized: "Using \("OpenAI:gpt-5-nano"), from \(String(localized: "the live translation model"))"))
        XCTAssertTrue(own.line.contains("OpenAI:gpt-5-nano"))
        let tool = LiveModelInfo(JSONValue.parse(#"{"model":"m:x","from":"toolModel","label":"magpie:x"}"#))
        XCTAssertTrue(tool.line.contains("magpie:x"))
        XCTAssertTrue(tool.line.contains(String(localized: "the tool model")))
        XCTAssertEqual(LiveModelInfo(model: nil, from: nil, label: nil).line, String(localized: "No model to translate with: set a tool model"))
    }

    /// A reply in two languages: only the block not already in the target is
    /// asked for; the other is skipped before it goes out, so it never
    /// shimmers as if a translation were on its way.
    @MainActor
    func testMixedReplyAsksOnlyForTheForeignBlock() async throws {
        let lt = LiveTranslator.shared
        let (mode, source, target) = (lt.mode, lt.source, lt.target)
        defer { lt.attach(nil); lt.mode = mode; lt.setLanguages(source: source, target: target) }
        let backend = HeldBackend(status: 200, hold: 30)
        lt.attach(backend)
        lt.setLanguages(source: "auto", target: "zh-Hans")
        lt.mode = .bilingual
        XCTAssertTrue(lt.active)

        let en = "The menu animation takes a quarter of a second, so the test tapped Settings too early."
        let zh = "我已经把等待改成等按钮本身出现，测试现在稳定通过。"
        let wanted = LiveChunks.blocks(en + "\n\n" + zh, streaming: false).filter { $0.done && $0.translate }.map(\.text)
        XCTAssertEqual(wanted, [en, zh])
        lt.want(wanted)
        XCTAssertTrue(lt.isTranslating(en), "the English block is on its way")
        XCTAssertTrue(lt.slot(en).translating)
        XCTAssertFalse(lt.isTranslating(zh), "the Chinese block is already in the target")
        XCTAssertFalse(lt.slot(zh).translating)
        XCTAssertTrue(lt.isSkipped(zh))
        try await until("the batch went out") { backend.asked == 1 }
        XCTAssertEqual(backend.segments, [en], "only the English block is asked for")
        XCTAssertFalse(lt.slot(zh).translating)
        XCTAssertNil(lt.slot(zh).value)
        lt.release(wanted)
        XCTAssertFalse(lt.isTranslating(en))
    }

    /// The translate button under a block (LiveProseOnDemand) shows only for
    /// a block the Mac would translate between the languages set.
    @MainActor
    func testOnDemandButtonFollowsTheDetector() {
        let lt = LiveTranslator.shared
        let (source, target) = (lt.source, lt.target)
        defer { lt.setLanguages(source: source, target: target) }
        lt.setLanguages(source: "auto", target: "zh-Hans")
        XCTAssertTrue(lt.wouldTranslate("I traced the flicker to the cache."))
        XCTAssertFalse(lt.wouldTranslate("我追到了闪烁的原因。"))
        // A Chinese line with code and English terms in it is still Chinese.
        XCTAssertFalse(lt.wouldTranslate("用 React 写一个 `useEffect(() => {})` 钩子，见 https://react.dev/reference"))
        XCTAssertTrue(lt.wouldTranslate("キャッシュを確認しました。"))
        XCTAssertFalse(lt.wouldTranslate("`npm run build`"))
        lt.setLanguages(source: "auto", target: "en")
        XCTAssertTrue(lt.wouldTranslate("我追到了闪烁的原因。"))
        XCTAssertFalse(lt.wouldTranslate("I traced the flicker to the cache."), "a verdict is for the languages it was made for")
        // What is kept of a block is for the languages it was cut for too.
        let reply = "I traced the flicker to the cache.\n\n我追到了闪烁的原因。"
        XCTAssertEqual(lt.cut(reply).foreign, ["我追到了闪烁的原因。"])
        XCTAssertEqual(lt.cut(reply).blocks, LiveChunks.blocks(reply, streaming: false))
        lt.setLanguages(source: "auto", target: "zh-Hans")
        XCTAssertEqual(lt.cut(reply).foreign, ["I traced the flicker to the cache."])
        lt.setLanguages(source: "auto", target: "en")
        // Two Latin languages: the detector tells French from English.
        XCTAssertTrue(lt.wouldTranslate("Le test échoue parce que le menu ne est pas prêt pour les clics."))
    }

    /// The quick pass answers as ICU's scripts do, character by character.
    func testScriptsAreICUs() {
        func has(_ r: NSRegularExpression, _ s: String) -> Bool { r.firstMatch(in: s, range: NSRange(location: 0, length: (s as NSString).length)) != nil }
        var off: [String] = []
        for v in Array(UInt32(1)...0xD7FF) + Array(0xE000...0xFFFF) + [0x1F600, 0x20BB7, 0x1B001] {
            guard let c = Unicode.Scalar(v) else { continue }
            let one = String(c), is_ = LiveLanguage.script(c)
            let icu: LiveLanguage.Script = has(LiveLanguage.han, one) ? .han : has(LiveLanguage.kana, one) ? .kana
                : has(LiveLanguage.hangul, one) ? .hangul : has(LiveLanguage.latin, one) ? .latin : .none
            if is_ != icu { off.append(String(v, radix: 16)) }
        }
        XCTAssertEqual(off, [])
    }

    /// A pattern left out for want of its sign would not have matched.
    func testSkippedStripsMatchNothing() {
        let texts = ["Plain words, nothing in them.", "同步很慢，每写一条就读一遍。", "Look at `sync.log`, then a/b/c.", "- one\n- two", "-`x` y", "1.`x` y", "see www.x.io or me@x.io",
                     "call run() on foo.bar", "MenuUITests and camelCase and snake_case", "use --force -x", "v1.2.3 is out", "<b>bold</b> **loud** ~~no~~ | cell |", "[a](https://b.c)", "ok."]
        for t in texts {
            let whole = LiveLanguage.strips.reduce(t) { s, r in
                r.1.stringByReplacingMatches(in: s, range: NSRange(location: 0, length: (s as NSString).length), withTemplate: " ")
            }
            XCTAssertEqual(LiveLanguage.proseOf(t), whole, t)
        }
        XCTAssertTrue(LiveLanguage.signs("Plain words, nothing in them.").isEmpty)
        XCTAssertTrue(LiveLanguage.signs("同步很慢，每写一条就读一遍。").isEmpty)
        XCTAssertEqual(LiveLanguage.words("i am a cat, a1 b _i été"), ["i", "am", "a", "cat", "été"])
    }

}
