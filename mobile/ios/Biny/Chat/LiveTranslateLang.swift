import Foundation

/// Which language a block of a reply is in, and whether live translation
/// asks for it: a port of electron/live-translate.ts (proseOf,
/// detectLiveLang, liveLangIs, sameFamily, shouldTranslate), so a block the
/// Mac would skip (already in the target language, code, a command, a URL)
/// is never asked for and never shimmers while the Mac says so. The Mac's
/// "skipped" stays the last word. BinyTests/LiveTranslateLangTests runs the
/// server's table against it.
///
/// The patterns are the server's with JavaScript's meaning spelled out for
/// ICU: `\b`, `\w` and `\d` are ASCII there, `\s` is JavaScript's white
/// space, `$` without the m flag is the very end, and /i on ASCII classes
/// matches ASCII only.
enum LiveLanguage {
    /// JavaScript's \s (WhiteSpace and LineTerminator), as class content.
    private static let ws = #"\t\n\u000B\f\r    -     　﻿"#
    private static let s = "[\(ws)]"
    private static let S = "[^\(ws)]"
    /// JavaScript's \w, as class content.
    private static let w = "A-Za-z0-9_"
    /// JavaScript's \b: an ASCII word boundary.
    private static let b = "(?:(?<=[\(w)])(?![\(w)])|(?<![\(w)])(?=[\(w)]))"

    private static func re(_ p: String) -> NSRegularExpression { try! NSRegularExpression(pattern: p) }

    /// /i on ASCII letters, as JavaScript does it without the u flag: the
    /// letter's two cases and nothing else (ICU would let ſ match s).
    private static func ci(_ p: String) -> String {
        p.map { c in c.isASCII && c.isLetter ? "[\(c.lowercased())\(c.uppercased())]" : String(c) }.joined()
    }

    private static let exts = ci("ts|tsx|js|mjs|jsx|go|swift|kt|kts|py|rs|json|ya?ml|toml|md|sh|css|html|sql|txt|log|lock|plist|xml|gradle")

    /// What a block has in it, read in one pass. A pattern of `strips` cannot
    /// match without its sign, and a strip only ever puts a space where
    /// something was: a sign the block did not start with never comes up later.
    struct Signs: OptionSet {
        let rawValue: UInt16
        static let tick = Signs(rawValue: 1 << 0), angle = Signs(rawValue: 1 << 1), target = Signs(rawValue: 1 << 2)
        static let scheme = Signs(rawValue: 1 << 3), www = Signs(rawValue: 1 << 4), at = Signs(rawValue: 1 << 5)
        static let slash = Signs(rawValue: 1 << 6), dotted = Signs(rawValue: 1 << 7), call = Signs(rawValue: 1 << 8)
        static let underscore = Signs(rawValue: 1 << 9), hump = Signs(rawValue: 1 << 10), dash = Signs(rawValue: 1 << 11)
        static let mark = Signs(rawValue: 1 << 12), rule = Signs(rawValue: 1 << 13)
    }

    static func signs(_ text: String) -> Signs {
        var out: Signs = []
        var text = text
        text.withUTF8 { bytes in
            var was: UInt8 = 0
            for c in bytes {
                switch c {
                case UInt8(ascii: "a")...UInt8(ascii: "z"), UInt8(ascii: "$"):
                    if was == UInt8(ascii: ".") { out.insert(.dotted) }
                case UInt8(ascii: "A")...UInt8(ascii: "Z"):
                    if was == UInt8(ascii: ".") { out.insert(.dotted) }
                    if (UInt8(ascii: "a")...UInt8(ascii: "z")).contains(was) || (UInt8(ascii: "0")...UInt8(ascii: "9")).contains(was) { out.insert(.hump) }
                case UInt8(ascii: "0")...UInt8(ascii: "9"):
                    if was == UInt8(ascii: ".") { out.insert(.dotted) }
                case UInt8(ascii: "`"): out.insert(.tick)
                case UInt8(ascii: "<"): out.insert(.angle)
                case UInt8(ascii: "("): if was == UInt8(ascii: "]") { out.insert(.target) }
                case UInt8(ascii: ")"):
                    if was == UInt8(ascii: "(") { out.insert(.call) }
                    if (UInt8(ascii: "0")...UInt8(ascii: "9")).contains(was) { out.insert(.mark) }
                case UInt8(ascii: "."):
                    if was | 0x20 == UInt8(ascii: "w") { out.insert(.www) }
                    if (UInt8(ascii: "0")...UInt8(ascii: "9")).contains(was) { out.insert(.mark) }
                case UInt8(ascii: "/"):
                    out.insert(.slash)
                    if was == UInt8(ascii: ":") { out.insert(.scheme) }
                case UInt8(ascii: "@"): out.insert(.at)
                case UInt8(ascii: "_"):
                    out.formUnion([.underscore, .rule])
                    if was == UInt8(ascii: ".") { out.insert(.dotted) }
                case UInt8(ascii: "-"): out.formUnion([.dash, .mark])
                case UInt8(ascii: "*"): out.formUnion([.mark, .rule])
                case UInt8(ascii: "#"), UInt8(ascii: ">"), UInt8(ascii: "+"): out.insert(.mark)
                case UInt8(ascii: "~"), UInt8(ascii: "|"): out.insert(.rule)
                default: break
                }
                was = c
            }
        }
        return out
    }

    nonisolated(unsafe) static let strips: [(needs: Signs, NSRegularExpression)] = [
        (.tick, re(#"```[\s\S]*?(?:```|\z)"#)),
        (.tick, re(#"`[^`\n]*`?"#)),
        (.angle, re(#"<[^>\n]+>"#)),
        (.target, re(#"\]\([^)\#(ws)]*\)"#)),
        (.scheme, re(#"\#(b)[A-Za-z][A-Za-z0-9+.-]*://\#(S)+"#)),
        (.www, re(#"\#(b)[Ww][Ww][Ww]\.\#(S)+"#)),
        (.at, re(#"\#(S)+@\#(S)+\.[\#(w)]+"#)),
        (.slash, re(#"(?:~|\.{1,2})?/?(?:[\#(w).@-]+/)+[\#(w).@-]*"#)), // paths: a/b, ./x, ~/y/z
        (.dotted, re(#"\#(b)[\#(w)-]+\.(?:\#(exts))\#(b)"#)),
        (.dotted, re(#"\#(b)[A-Za-z_\$][\#(w)\$]*(?:\.[A-Za-z_\$][\#(w)\$]*)+(?:\(\))?"#)), // a.b.c, obj.method()
        (.call, re(#"\#(b)[A-Za-z_\$][\#(w)\$]*\(\)"#)), // fn()
        (.underscore, re(#"\#(b)[\#(w)]*_[\#(w)]+\#(b)"#)), // snake_case, SCREAMING_CASE
        (.hump, re(#"\#(b)[a-z]+[A-Z][A-Za-z0-9]*\#(b)"#)), // camelCase
        (.hump, re(#"\#(b)[A-Z][a-z0-9]+(?:[A-Z]+[a-z0-9]*)+\#(b)"#)), // PascalCase words, MenuUITests
        (.dash, re(#"(?:^|\#(s))--?[\#(w)-]+"#)), // flags
        (.dotted, re(#"\#(b)v?[0-9]+(?:\.[0-9]+)+\#(b)"#)), // versions
        // /gm: ^ at the start of each line (JavaScript's line terminators).
        (.mark, re(#"(?<![^\n\r  ])\#(s)*(?:#{1,6}|>+|[-*+]|[0-9]+[.)])\#(s)+"#)),
        (.rule, re(#"[*_~|]"#)),
    ]

    nonisolated(unsafe) private static let listMark = re(#"^\#(s)*(?:[-*+]|[0-9]+[.)])\#(s)+"#)
    nonisolated(unsafe) private static let command = re(
        #"^\$?\#(s)*(?:sudo\#(s)+)?(?:pnpm|npm|npx|yarn|bun|bunx|git|go|cargo|rustc|make|cd|ls|cat|rm|mv|cp|mkdir|curl|wget|python3?|pip3?|node|deno|brew|docker|kubectl|ssh|scp|xcodebuild|xcrun|swift|gradle|\./gradlew|\./\#(S)+)\#(s)"#)
    // A sentence ends in one of these; a command line does not (its dots are in paths).
    nonisolated(unsafe) private static let sentenceEnd = re(#"[.!?](?:\#(s)|\z)|[。！？]"#)
    nonisolated(unsafe) private static let errorLine = re(
        #"^(?:[A-Z][\#(w)]*(?:Error|Exception)|Error|panic|fatal|FATAL|ERROR|WARN(?:ING)?|Traceback|E[0-9]{3,}|npm ERR!)(?::|\#(s)\(|\#(s)*\z)"#)
    nonisolated(unsafe) static let han = re(#"\p{Script=Han}"#)
    nonisolated(unsafe) static let kana = re(#"(?![ー・])[\p{Script=Hiragana}\p{Script=Katakana}]"#)
    nonisolated(unsafe) static let hangul = re(#"\p{Script=Hangul}"#)
    nonisolated(unsafe) static let latin = re(#"\p{Script=Latin}"#)

    enum Script { case none, han, kana, hangul, latin }

    /// The script of one character: the ranges chats are written in at once,
    /// the rest as ICU has it.
    static func script(_ c: Unicode.Scalar) -> Script {
        switch c.value {
        case 0x41...0x5A, 0x61...0x7A: return .latin
        case 0..<0x80: return .none
        case 0x4E00...0x9FA5: return .han
        case 0x3001...0x3004, 0x3008...0x3020, 0x2010...0x2027, 0xFF01...0xFF20: return .none
        case 0x3041...0x3096, 0x30A1...0x30FA: return .kana
        case 0xAC00...0xD7A3: return .hangul
        default:
            let one = String(c)
            return has(han, one) ? .han : has(kana, one) ? .kana : has(hangul, one) ? .hangul : has(latin, one) ? .latin : .none
        }
    }

    struct Tally: Equatable { var han = 0, hans = 0, hant = 0, kana = 0, hangul = 0, latin = 0, german = false }

    static func tally(_ prose: String) -> Tally {
        var n = Tally()
        for c in prose.unicodeScalars {
            switch script(c) {
            case .none: break
            case .latin:
                n.latin += 1
                if !c.isASCII, "äöüßÄÖÜ".unicodeScalars.contains(c) { n.german = true }
            case .han:
                n.han += 1
                if zhHans.contains(c) { n.hans += 1 } else if zhHant.contains(c) { n.hant += 1 }
            case .kana: n.kana += 1
            case .hangul: n.hangul += 1
            }
        }
        return n
    }

    /// The words of a lowercased text: two Latin letters or more, or an i or
    /// an a on its own (JavaScript's \b, so not beside a digit or a _).
    static func words(_ lower: String) -> [String] {
        let u = lower.unicodeScalars
        var out: [String] = []
        var from: String.Index?
        var before: Unicode.Scalar?, last: Unicode.Scalar?
        func beside(_ c: Unicode.Scalar?) -> Bool { c.map { ("0"..."9").contains($0) || $0 == "_" } ?? false }
        func close(_ start: String.Index, _ end: String.Index, _ next: Unicode.Scalar?) {
            if u.index(after: start) == end {
                guard u[start] == "i" || u[start] == "a", !beside(before), !beside(next) else { return }
            }
            out.append(String(u[start..<end]))
        }
        for i in u.indices {
            let c = u[i]
            if script(c) == .latin {
                if from == nil { from = i; before = last }
            } else if let start = from {
                close(start, i, c)
                from = nil
            }
            last = c
        }
        if let start = from { close(start, u.endIndex, nil) }
        return out
    }

    // Simplified / Traditional pairs of common characters that differ.
    private static let zhPairs = Array(
        "这這个個们們说說时時为為会會来來对對发發后後过過还還问問题題应應该該实實现現点點开開关關经經样樣么麼进進种種动動让讓没沒从從两兩话話认認东東长長车車门門马馬书書见見专專业業务務网網络絡页頁设設计計机機电電脑腦请請输輸选選择擇项項错錯误誤显顯执執码碼线線将將层層数數据據库庫测測试試档檔处處运運环環变變载載写寫读讀删刪复複制製盘盤储儲连連断斷缓緩图圖标標签簽帮幫难難简簡体體万萬与與产產级級节節结結构構组組里裡闪閃烁爍广廣爱愛无無听聽观觀华華国國学學气氣汉漢语語记記备備统統调調报報战戰钟鐘旧舊买買卖賣钱錢银銀闭閉间間闻聞际際视視览覽历歷压壓达達远遠适適递遞边邊链鏈键鍵锁鎖频頻颜顏风風飞飛验驗区區单單头頭导導尽盡属屬币幣师師带帶废廢张張归歸当當录錄态態总總扩擴扫掃护護换換损損权權杂雜条條极極检檢欢歡毕畢汇匯浏瀏灵靈热熱状狀独獨画畫监監础礎确確离離积積称稱稳穩类類紧緊红紅纪紀约約纯純纸紙练練细細终終绑綁给給绝絕继繼续續维維编編缩縮职職联聯胜勝艺藝获獲营營虑慮虽雖补補装裝规規觉覺订訂训訓议議讲講许許论論访訪证證评評识識词詞译譯详詳课課谁誰谈談谢謝负負质質购購费費资資转轉轮輪软軟轻輕较較辑輯违違释釋钮鈕销銷阅閱队隊阶階险險随隨隐隱静靜顶頂顺順须須预預领領馈饋驱驅"
            .unicodeScalars)
    private static let zhHans: Set<Unicode.Scalar> = Set(stride(from: 0, to: zhPairs.count - 1, by: 2).map { zhPairs[$0] })
    private static let zhHant: Set<Unicode.Scalar> = Set(stride(from: 0, to: zhPairs.count - 1, by: 2).map { zhPairs[$0 + 1] })

    private static let stopwords: [(String, Set<String>)] = [
        ("en", Set("the a an and or of to in is are was were be it this that for with on as at by from not but if you we i can will so do does have has".split(separator: " ").map(String.init))),
        ("es", Set("el la los las y o de del que en es son un una por para con no se lo su al como más pero".split(separator: " ").map(String.init))),
        ("fr", Set("le la les et ou de des du que en est sont un une pour avec ne pas se ce qui dans au aux sur mais".split(separator: " ").map(String.init))),
        ("de", Set("der die das und oder zu ist sind ein eine nicht mit von den dem des auf für auch sich es im aber wenn".split(separator: " ").map(String.init))),
    ]

    private static func all(_ s: String) -> NSRange { NSRange(location: 0, length: (s as NSString).length) }
    private static func has(_ r: NSRegularExpression, _ s: String) -> Bool { r.firstMatch(in: s, range: all(s)) != nil }

    /// JavaScript's String.prototype.trim.
    private static let jsSpace = Set<UInt32>([0x09, 0x0A, 0x0B, 0x0C, 0x0D, 0x20, 0xA0, 0x1680, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF])
        .union(0x2000...0x200A)
    private static func trim(_ s: String) -> String {
        let u = s.unicodeScalars
        guard let first = u.firstIndex(where: { !jsSpace.contains($0.value) }),
              let last = u.lastIndex(where: { !jsSpace.contains($0.value) }) else { return "" }
        return String(u[first...last])
    }

    /// The block with what is never translated taken out: code, URLs, paths, identifiers, markdown marks.
    static func proseOf(_ block: String) -> String {
        let signs = signs(block)
        if signs.isEmpty { return block }
        let s = NSMutableString(string: block)
        for (needs, r) in strips where signs.contains(needs) {
            r.replaceMatches(in: s, range: NSRange(location: 0, length: s.length), withTemplate: " ")
        }
        return s as String
    }

    /// 'zh' is Chinese with nothing that tells Simplified from Traditional;
    /// 'none' is a block with nothing to translate. Latin text is English
    /// unless Spanish, French or German function words outnumber English ones.
    static func detect(_ block: String) -> String {
        let text = trim(block)
        if text.isEmpty || text.hasPrefix("```") { return "none" }
        let line = text.utf8.contains(0x0A) ? String(text.split(separator: "\n", omittingEmptySubsequences: false)[0]) : text
        let firstLine = listMark.stringByReplacingMatches(in: line, range: all(line), withTemplate: "")
        if !text.contains("\n"), (has(command, firstLine) && !has(sentenceEnd, firstLine)) || has(errorLine, firstLine) { return "none" }

        let prose = proseOf(text)
        let n = tally(prose)
        let cjk = n.han + n.kana + n.hangul
        if cjk == 0 && n.latin == 0 { return "none" }

        // About three Latin letters weigh as one CJK character (an English word
        // is ~5 letters, a Chinese one 1–2 characters).
        if cjk > 0, Double(cjk) / (Double(cjk) + Double(n.latin) / 3) >= 0.5 {
            if Double(n.hangul) >= Double(cjk) / 2 { return "ko" }
            if n.kana >= 2, Double(n.kana) >= Double(n.han + n.kana) * 0.1 { return "ja" }
            if n.hans > n.hant { return "zh-Hans" }
            if n.hant > n.hans { return "zh-Hant" }
            return n.kana > 0 ? "ja" : "zh"
        }
        let found = words(prose.lowercased())
        if cjk == 0 && found.isEmpty { return "none" }
        var score: [String: Int] = ["en": 0, "es": 0, "fr": 0, "de": 0]
        for w in found { for (k, set) in stopwords where set.contains(w) { score[k, default: 0] += 1 } }
        var best = "en"
        for k in ["es", "fr", "de"] where score[k]! > score[best]! { best = k }
        if n.german, best != "de", score["de"]! >= score[best]! - 1 { best = "de" }
        return best
    }

    /// lang is (in) the language code: plain 'zh' is both Chinese scripts.
    static func langIs(_ lang: String, _ code: String) -> Bool {
        lang == code || (lang == "zh" && code.hasPrefix("zh"))
    }

    /// Two codes of one language for "already in the target": both Chinese scripts count as one.
    static func sameFamily(_ a: String, _ b: String) -> Bool {
        a == b || (a.hasPrefix("zh") && b.hasPrefix("zh"))
    }

    /// Whether the Mac sends a block to the model: never with nothing to
    /// translate or source = target; with source 'auto', a block not already
    /// in the target; with a source, only a block in it.
    static func shouldTranslate(_ block: String, source: String, target: String) -> Bool {
        if source != "auto" && source == target { return false }
        let lang = detect(block)
        if lang == "none" { return false }
        if source == "auto" { return !sameFamily(lang == "zh" ? "zh-Hans" : lang, target) }
        return langIs(lang, source) && lang != target
    }
}
