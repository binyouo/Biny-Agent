// search-projection 样例的输入，第四部分：分词和助手消息的文本清理（publicAssistantMessage）。
import { assistant, lines, user, type CaseInput } from "./cases-lines.js";

const users = (...contents: string[]) => lines(...contents.map(content => user(content)));
const says = (...contents: string[]) => lines(...contents.map(content => assistant(content)));
/** 相邻两个字几乎不重复的汉字串，用来产生大量不同的双字词。 */
const han = (length: number) => Array.from({ length }, (_value, index) => String.fromCharCode(0x4e00 + index * index % 20_000)).join("");

export const tokenCases: Record<string, CaseInput> = {
  "tokens-ascii": users("fix the login page", "a b c", "x", "ab", "repeat repeat again repeat", "path/to/file.ts and $HOME/.config -flag --long-flag key_name 3.14 v1.2.3-rc.1", "a.b a/b a-b a_b a$b . / - _ $ .. //"),
  "tokens-mixed-case": users("LoginController FOO Foo foo fOO", "HTTP/2 And UTF-8", "ÀÉÎ Straße ǅ ǆ Ａｂｃ"),
  "tokens-special-case-mapping": users("İstanbul", "İ", "aİb İİ xİ", "I\u0307stanbul i\u0307stanbul", "\u212Aelvin \u212A \u212A\u212A a\u212A", "\u017Flong \u0131dotless \u1E9E \uFB01 \u2126 \u212B", "DİKKAT TITLE title"),
  "tokens-final-sigma": users("ΟΔΟΣ ὈΔΥΣΣΕΎΣ Σ", "aΣ aΣb Σb abcΣ. abcΣ", "xΣ\u0307 x.Σ"),
  "tokens-single-han": users("中", "中 文", "a中b", "中,文"),
  "tokens-han-bigrams": users("中文", "空指针异常", "部署回滚部署回滚", "今天，我们核对发布。准备好了", "\u3400\u4dbf\u4e00\u9fff\uf900\ufaff", "\u4dc0\u9fff\ua000 \u33ff\u3400"),
  "tokens-han-and-latin": users("帮我修复 login 页面的空指针异常", "部署v2版本到prod环境", "中A文b字", "文件a.ts第10行"),
  "tokens-japanese": users("こんにちは世界", "カタカナとひらがなと漢字", "東京タワーへ行く", "ｶﾀｶﾅ 半角", "\u3040\u30ff\u3041\u30a0 \u303f\u3040 \u30ff\u3100", "コーヒー・ラテ", "한국어 텍스트"),
  "tokens-digits-and-punctuation": users("2026-01-01 10:30:00", "1,234.56 + 7 = 8", "100% (ok) [1] {2} <3> #4 @5 !6 ?7 *8 &9", "a,b;c:d'e\"f", "e-mail user@example.com https://example.com/a?b=c&d=e#f", "１２３ ４.５"),
  "tokens-unicode-whitespace": users(
    "aa\ufeffbb cc\u0085dd ee\u00a0ff gg\u3000hh", "ii\u2028jj kk\u2029ll mm\u200bnn oo\u1680pp qq\u202frr ss\u205ftt", "uu\tvv\nww\rxx\u000byy\u000czz", "中\ufeff文 中\u3000文 中\u200b文",
    "\ufeffleading and trailing\ufeff", "\u0085kept\u0085"
  ),
  "tokens-supplementary-plane": users("emoji 🙂 here 👨‍👩‍👧 done", "a🙂b ab🙂cd", "𠀀𠀁 中𠀀文 𠮷野家", "𝐀𝐁𝐂 𝒶𝒷 𐐀𐐨", "🇨🇳 flag", "\ud83d\ude42"),
  "tokens-order-and-duplicates": users("中文 beta 文中 alpha 中文 beta", "zz yy xx yy zz", "文a文b文"),
  "tokens-long-word": users("x".repeat(20_000), `${"ab".repeat(4_000)} ${"ab".repeat(4_000)}c`),
  "tokens-long-line": users(han(8_000), Array.from({ length: 3_000 }, (_value, index) => `word${String(index)}`).join(" ")),
  "whitespace-only-content": users("", " ", " \t\n\r", "\ufeff", "\u00a0\u3000\u2028\u2029", "\u0085", "\u200b", "\u180e", "\u0000", "\u001f")
};

export const publicMessageCases: Record<string, CaseInput> = {
  "public-plain-text": says("plain answer", "line one\nline two\n", "no trailing newline\nlast", "\n\nleading blank lines", "trailing spaces are kept  \n"),
  "public-user-content-is-not-cleaned": users("<think>kept</think> visible", "before<biny_notification>kept</biny_notification>after", "```\n<think>kept</think>\n", "</think>\nkept", "kept<biny_notif"),
  "public-think-same-line": says("<think>hidden</think>visible", "<thinking>hidden</thinking>visible", "<think>hidden</thinking>mixed tags close", "<think></think>empty", "<think>a</think><think>second stays</think>b"),
  "public-think-multi-line": says("<think>\nhidden\nmore hidden\n</think>\nvisible\n", "<thinking>\nhidden\n</thinking>visible on the closing line", "<think>one</think>first\n<think>two\n</think>second", "<think>a\rb</think>carriage return is not a line break"),
  "public-think-leading-whitespace": says("  \t<think>hidden</think>visible", "\u00a0\u3000\ufeff\u2028<think>hidden</think>unicode whitespace", "\u0085<think>kept</think>next line is not whitespace", "\u200b<think>kept</think>zero width space", "\r<think>hidden</think>carriage return"),
  "public-think-not-at-line-start": says("text <think>kept</think> more", "a<thinking>kept</thinking>", "- <think>kept</think>"),
  "public-think-case-and-near-misses": says("<Think>kept</Think>", "<THINKING>kept</THINKING>", "<think >kept</think >", "< think>kept", "<thinks>kept</thinks>", "<think/>kept"),
  "public-think-unclosed": says("visible\n<think>hidden to the end\nmore\n", "<think>everything hidden", "visible\n<thinking>\n", "<think>hidden</thin\nstill hidden"),
  "public-close-tag-without-open": says("visible\n</think>\ndropped", "visible\n</thinking> dropped", "visible\n  </think>", "visible\n</think>\u00a0dropped", "visible\n</think>x is kept\nafter", "visible\n</think>\u0085kept", "a </think> mid-line is kept"),
  "public-partial-tag-at-end": says(
    "visible\n<thi", "visible\n<", "visible\n</thin", "visible\n  <think", "visible\n<thinking", "visible\n</thinking", "<thi\nwith a newline it is kept", "visible\n<thx", "visible\nx<thi", "<think>a</think><thi",
    "<think>a</think>  </", "visible\n\u00a0<\u3000"
  ),
  "public-fence-backticks": says("```\n<think>kept in fence</think>\n```\n<think>hidden</think>after", "```ts\n</think>\n```\nafter", "text\n```\n<thi", "```\n<think>unclosed fence keeps everything</think>"),
  "public-fence-tildes": says("~~~\n<think>kept in fence</think>\n~~~\n<think>hidden</think>after", "~~~~ info\n</think>\n~~~~\n</think>\ndropped"),
  "public-fence-closing-rules": says(
    "````\n```\n<think>shorter run does not close</think>\n````\n<think>hidden</think>out", "```\n~~~\n<think>other marker does not close</think>\n```\n<think>hidden</think>out",
    "```\n``` not closing\n<think>kept</think>\n```\n<think>hidden</think>out", "```\n`````\n<think>hidden</think>longer run closes", "```\r\ncode\r\n``` \t\r\n<think>hidden</think>crlf",
    "```\n```\u00a0\n<think>kept</think>no-break space does not close", "```\n```\r", "```\n```\r\r\n<think>kept</think>two carriage returns do not close", "```\n```\n```\n<think>kept</think>reopened"
  ),
  "public-fence-indentation": says(" ```\n<think>kept</think>\n   ```\n<think>hidden</think>out", "    ```\n<think>hidden</think>four spaces is not a fence", "\t```\n<think>hidden</think>a tab is not fence indentation", "``\n<think>hidden</think>two backticks", "a```\n<think>hidden</think>not at line start"),
  "public-fence-inside-think": says("<think>\n```\n</think>\nvisible\n```\n<think>kept, the fence opened here</think>", "<think>```</think>\n```\n<think>kept</think>"),
  "public-notification-blocks": says(
    "before<biny_notification>hidden</biny_notification>after", "a<biny_notification>1</biny_notification>b<biny_notification>2</biny_notification>c", "a<biny_notification>\nmulti\nline\n</biny_notification>\nb",
    "<biny_notification>a<biny_notification>b</biny_notification>c", "a</biny_notification>b", "```\n<biny_notification>removed in a fence too</biny_notification>\n```", "<Biny_Notification>kept</Biny_Notification>",
    "a<biny_notification></biny_notification>b"
  ),
  "public-notification-unclosed": says("before<biny_notification>hidden to the end", "before<biny_notification>", "a<biny_notification>1</biny_notification>b<biny_notification>2", "before<biny_notification>x</biny_notificatio"),
  "public-notification-partial-tag-at-end": says("before<biny_notif", "before<", "before<biny_notification", "before<<", "before<biny_notifx", "before <b", "before<biny_notif ", "before<biny_notif\n"),
  "public-notification-after-removal": says("<biny_<biny_notification>x</biny_notification>notification>tail", "ab<biny_<biny_notification>x</biny_notification>", "<think>t</think>a<biny_notification>n</biny_notification>b", "<biny_notification><think></biny_notification>kept</think>"),
  "public-cleanup-leaves-nothing": says("<think>only</think>", "<think>only</think>  \n", "<biny_notification>only</biny_notification>", " <biny_notification>only", "<", "</think>", "<think>", "\ufeff<biny_notif", "", "<think>a</think>\u0085")
};
