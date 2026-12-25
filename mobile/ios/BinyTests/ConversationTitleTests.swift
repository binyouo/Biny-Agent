import XCTest
@testable import Biny

/// A tab nobody named carries a number for a label; on Windows a pi run from
/// PowerShell leaves the shell's title up. Neither names the conversation:
/// the terminal title's topic does, else the latest turn, else "Tab N", as on
/// the Mac (X: funnymudpee_1).
@MainActor
final class ConversationTitleTests: XCTestCase {
    func testANumberLabelAndTheShellsTitleGiveWayToTheTurn() {
        let snap = HerdrSnapshot(.object([
            "tabs": .array([
                .object(["tab_id": "t1", "workspace_id": "w1", "number": 3, "label": "3"]),
                .object(["tab_id": "t2", "workspace_id": "w1", "number": 4, "label": "Release notes"]),
            ]),
            "panes": .array([
                .object(["pane_id": "p1", "workspace_id": "w1", "tab_id": "t1", "agent": "pi",
                         "terminal_title_stripped": #"C:\WINDOWS\System32\WindowsPowerShell\v1.0\powershell.exe"#, "turn_title": "修复登录页样式"]),
                .object(["pane_id": "p2", "workspace_id": "w1", "tab_id": "t1", "agent": "pi", "terminal_title_stripped": "π - biny"]),
                .object(["pane_id": "p3", "workspace_id": "w1", "tab_id": "t1", "agent": "claude",
                         "terminal_title_stripped": "✳ Fix the toast", "turn_title": "Later turn"]),
                .object(["pane_id": "p4", "workspace_id": "w1", "tab_id": "t2", "agent": "pi", "turn_title": "Something else"]),
            ]),
        ]))
        let p = Dictionary(uniqueKeysWithValues: snap.panes.map { ($0.id, $0) })
        XCTAssertEqual(snap.name(of: p["p1"]!), "修复登录页样式")
        XCTAssertEqual(snap.name(of: p["p2"]!), String(localized: "Tab \(3)"))
        XCTAssertEqual(snap.name(of: p["p3"]!), "Fix the toast")
        XCTAssertEqual(snap.name(of: p["p4"]!), "Release notes")
    }

    /// A pane renamed in herdr (Herdr.app's pane rename) goes by that name,
    /// over the topic herdr's summary gave it; a tab someone named still
    /// wins (X: @Orz_C).
    func testAPaneNamedInHerdrGoesByThatName() {
        let snap = HerdrSnapshot(.object([
            "tabs": .array([
                .object(["tab_id": "t1", "workspace_id": "w1", "number": 1, "label": "1"]),
                .object(["tab_id": "t2", "workspace_id": "w1", "number": 2, "label": "release"]),
            ]),
            "panes": .array([
                .object(["pane_id": "hc:t7", "workspace_id": "w1", "tab_id": "t1", "agent": "omp", "label": " reviewer ",
                         "terminal_title_stripped": "π refactor auth", "turn_title": "Refactor auth"]),
                .object(["pane_id": "hc:t8", "workspace_id": "w1", "tab_id": "t2", "agent": "omp", "label": "builder"]),
                .object(["pane_id": "hc:t9", "workspace_id": "w1", "tab_id": "t1", "agent": "omp", "label": "  ", "turn_title": "Refactor auth"]),
            ]),
        ]))
        let p = Dictionary(uniqueKeysWithValues: snap.panes.map { ($0.id, $0) })
        XCTAssertEqual(p["hc:t7"]?.label, "reviewer")
        XCTAssertNil(p["hc:t9"]?.label)
        XCTAssertEqual(snap.name(of: p["hc:t7"]!), "reviewer")
        XCTAssertEqual(snap.name(of: p["hc:t8"]!), "release")
        XCTAssertEqual(snap.name(of: p["hc:t9"]!), "Refactor auth")
    }

    func testSessionTitlesIncludeTurnTitlesAndSkipGenericTitles() {
        let snap = HerdrSnapshot(.object([
            "tabs": .array([
                .object(["tab_id": "t1", "workspace_id": "w1", "number": 159, "label": ""]),
                .object(["tab_id": "t2", "workspace_id": "w1", "number": 160, "label": " 恢复重命名名称建议 "]),
            ]),
            "panes": .array([
                .object(["pane_id": "p0", "workspace_id": "w1", "tab_id": "t1", "terminal_title_stripped": "zsh"]),
                .object(["pane_id": "p1", "workspace_id": "w1", "tab_id": "t1", "agent": "pi",
                         "terminal_title_stripped": "π - biny", "turn_title": "恢复重命名名称建议"]),
                .object(["pane_id": "p2", "workspace_id": "w1", "tab_id": "t1", "agent": "agy",
                         "terminal_title_stripped": "agy", "turn_title": "整理发布脚本"]),
                .object(["pane_id": "p3", "workspace_id": "w1", "tab_id": "t1", "agent": "claude",
                         "terminal_title_stripped": "✳ Toggle 绿色配色统一", "turn_title": "统一两个 toggle 的绿色"]),
                .object(["pane_id": "p4", "workspace_id": "w1", "tab_id": "t1", "agent": "claude",
                         "terminal_title_stripped": "✳ Lead mode is on for this conversation…", "turn_title": "修复更新下载"]),
                .object(["pane_id": "p5", "workspace_id": "w1", "tab_id": "t2", "agent": "pi",
                         "terminal_title_stripped": "π - biny", "turn_title": "恢复重命名名称建议"]),
            ]),
        ]))
        XCTAssertEqual(
            snap.sessionTitles(of: snap.tab("t1")!),
            ["恢复重命名名称建议", "整理发布脚本", "Toggle 绿色配色统一", "统一两个 toggle 的绿色", "修复更新下载"]
        )
        XCTAssertEqual(snap.sessionTitles(of: snap.tab("t2")!), [])
    }

    /// `biny herdr new --title "…" "<long task>"`: the task came wrapped in a
    /// `<pasted_content id="…">` tag, and the server named the turn after it.
    /// A placeholder is no title: the snapshot drops it and the name falls
    /// through to the tab's.
    func testPastePlaceholderTitlesFallThrough() {
        for s in [#"<pasted content id="bb30""#, #"<pasted_content id="bb30">"#, #"</pasted_content id="bb30">"#, #"<\pasted_content id="bb30">"#, "[Pasted text #2 +31 lines]"] {
            XCTAssertTrue(HerdrPane.isPastePlaceholder(s), s)
        }
        for s in ["房间聊天 DeepSeek reasoning_content 报错", "herdr 卡片标题显示 <pasted content> 占位符", "Fix pasted content parsing"] {
            XCTAssertFalse(HerdrPane.isPastePlaceholder(s), s)
        }
        let snap = HerdrSnapshot(.object([
            "tabs": .array([
                .object(["tab_id": "t1", "workspace_id": "w1", "number": 1, "label": "房间聊天 DeepSeek reasoning_content 报错"]),
                .object(["tab_id": "t2", "workspace_id": "w1", "number": 2, "label": "2"]),
            ]),
            "panes": .array([
                .object(["pane_id": "p1", "workspace_id": "w1", "tab_id": "t1", "agent": "claude", "turn_title": #"<pasted content id="bb30""#]),
                .object(["pane_id": "p2", "workspace_id": "w1", "tab_id": "t2", "agent": "claude", "turn_title": #"<pasted content id="e99f""#]),
            ]),
        ]))
        XCTAssertNil(snap.pane("p1")?.turnTitle)
        XCTAssertEqual(snap.name(of: snap.pane("p1")!), "房间聊天 DeepSeek reasoning_content 报错")
        XCTAssertEqual(snap.name(of: snap.pane("p2")!), "Tab 2")
    }
}
