import XCTest
@testable import Biny

/// LiveLanguage is electron/live-translate.ts's detector: the table is
/// electron/live-translate.etest.ts's ('live translation language
/// detection'), so the phone skips exactly the blocks the Mac would.
final class LiveTranslateLangTests: XCTestCase {
    func testDetect() {
        let cases: [(String, String)] = [
            // English
            ("I traced the flicker to the reset broadcast.", "en"),
            ("## What I changed", "en"),
            ("- **Fix:** wait for the button itself with `waitForExistence(timeout: 2)` before tapping it.", "en"),
            ("Plan", "en"),
            // Chinese
            ("我把闪烁的原因追到了重置广播上。", "zh-Hans"),
            ("我把閃爍的原因追到了重置廣播上，這個問題已經修好。", "zh-Hant"),
            ("修复在 `src/lib/threadStateLedger.ts` 里，React 组件不再重排。", "zh-Hans"),
            ("- **原因：** 菜单动画 0.25 s，测试太早点了 `Settings`。", "zh-Hans"),
            ("好的", "zh"),
            // Japanese and Korean
            ("メニューが開く前にテストが設定をタップしています。", "ja"),
            ("修正は `src/lib/x.ts` にあります。", "ja"),
            ("메뉴가 열리기 전에 테스트가 설정을 누릅니다.", "ko"),
            // Other Latin languages
            ("La prueba falla porque el menú no está listo para los usuarios.", "es"),
            ("Le test échoue parce que le menu ne est pas prêt pour les clics.", "fr"),
            ("Der Test schlägt fehl, weil das Menü noch nicht bereit ist und die Animation läuft.", "de"),
            // Nothing to translate: code, commands, URLs, paths, identifiers, errors
            ("```ts\nif (!generating) onTurnDone(threadId);\n```", "none"),
            ("`pnpm exec vitest run src/lib/threadStateLedger.test.ts`", "none"),
            ("pnpm exec vitest run src/lib/threadStateLedger.test.ts", "none"),
            ("https://github.com/yetone/alma/pull/123", "none"),
            ("<https://biny.online/docs>", "none"),
            ("src/lib/threadStateLedger.ts", "none"),
            ("- `electron/live-translate.ts`", "none"),
            ("threadStateLedger.reconcileSnapshot()", "none"),
            ("MAX_SEGMENTS", "none"),
            ("MenuUITests", "none"),
            ("Error: expected 3 messages, got 1 (thread t_42 vanished after reset)", "none"),
            ("TypeError: Cannot read properties of undefined", "none"),
            ("v0.4.1263", "none"),
            // Mixed: whichever carries the sentence
            ("The `设置` label in `zh.json` was wrong, so I fixed it.", "en"),
            ("这里的 commit message 和 PR title 都用英文写。", "zh-Hans"),
        ]
        for (block, want) in cases {
            XCTAssertEqual(LiveLanguage.detect(block), want, block)
        }
    }

    func testShouldTranslate() {
        let en = "The test taps Settings too early."
        let zh = "测试点设置点得太早了。"
        let code = "`go test ./...`"
        // auto → zh-Hans: English yes, Chinese (either script) and code no
        XCTAssertEqual([en, zh, "測試點設定點得太早了。", code].map { LiveLanguage.shouldTranslate($0, source: "auto", target: "zh-Hans") }, [true, false, false, false])
        // auto → en: the Chinese is translated, the English is not
        XCTAssertEqual([en, zh].map { LiveLanguage.shouldTranslate($0, source: "auto", target: "en") }, [false, true])
        // en → ja: only English
        XCTAssertEqual([en, zh, "メニューが開く前です。"].map { LiveLanguage.shouldTranslate($0, source: "en", target: "ja") }, [true, false, false])
        // zh-Hant → zh-Hans: Traditional and undecided Chinese, not Simplified
        XCTAssertEqual(["這個問題已經修好。", "好的", "这个问题已经修好。"].map { LiveLanguage.shouldTranslate($0, source: "zh-Hant", target: "zh-Hans") }, [true, true, false])
        // source = target: nothing
        XCTAssertEqual([en, zh].map { LiveLanguage.shouldTranslate($0, source: "en", target: "en") }, [false, false])
    }

    /// JavaScript's \b is ASCII: a Latin word next to a Han character still
    /// starts at a boundary there (ICU's Unicode \b would not see one), so
    /// the identifier in "改了fooBar的逻辑" is taken out as on the Mac.
    func testAsciiWordBoundary() {
        XCTAssertFalse(LiveLanguage.proseOf("改了fooBar的逻辑").contains("fooBar"))
        XCTAssertFalse(LiveLanguage.proseOf("见config.yaml。").contains("config"))
    }
}
