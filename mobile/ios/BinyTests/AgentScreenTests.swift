import UIKit
import XCTest
@testable import Biny

/// What the app reads off an agent's screen: Claude Code's questions and
/// the prompt it suggests next.
final class PendingPromptTests: XCTestCase {
    private let permission = """
    ╭──────────────────────────────────────────────────────────╮
    │ Bash command                                             │
    │                                                          │
    │   rm -rf build                                           │
    │   Remove the build folder                                │
    │                                                          │
    │ Do you want to proceed?                                  │
    │ ❯ 1. Yes                                                 │
    │   2. Yes, and don't ask again for rm commands in ~/x     │
    │   3. No, and tell Claude what to do differently (esc)    │
    ╰──────────────────────────────────────────────────────────╯
    """

    func testPermissionPrompt() throws {
        let p = try XCTUnwrap(PendingPrompt.parse(permission))
        XCTAssertEqual(p.question, "Do you want to proceed?")
        XCTAssertEqual(p.options.map(\.number), ["1", "2", "3"])
        XCTAssertEqual(p.options[1].label, "Yes, and don't ask again for rm commands in ~/x")
        XCTAssertEqual(p.cursor, 0)
        XCTAssertNil(p.submit)
        XCTAssertEqual(p.steps(to: p.row(ofOption: 2)), 2)
        XCTAssertEqual(p.context, .init(title: "Bash command", detail: ["Remove the build folder"], command: "rm -rf build"))
    }

    /// Claude Code in a new folder asks to trust it with a list that has no
    /// numbers (desktop's parseBarePrompt): the choices still show, and go
    /// by the cursor and Enter.
    func testTrustFolderBarePrompt() throws {
        let screen = """
        ╭─ 🥵 │  ~/workspace/projects/avante.nvim │ on   main      ✔ │ at 22:13:45
        ╰─ claude

        ────────────────────────────────────────────────────────────────
         Accessing workspace:

         /Users/me/workspace/projects/avante.nvim

         Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source project, or work from your
         team). If not, take a moment to review what's in this folder first.

         Claude Code'll be able to read, edit, and execute files here.

         Security guide

         ❯ No, exit
           Yes, I trust this folder

         Enter to confirm · Esc to cancel
        """
        let p = try XCTUnwrap(PendingPrompt.parse(screen))
        XCTAssertTrue(p.bare)
        XCTAssertTrue(p.cancel)
        XCTAssertEqual(p.question, "Accessing workspace:")
        XCTAssertEqual(p.options.map(\.label), ["No, exit", "Yes, I trust this folder"])
        XCTAssertEqual(p.cursor, 0)
        XCTAssertEqual(p.steps(to: p.row(ofOption: 1)), 1)
        XCTAssertEqual(p.context?.title, "/Users/me/workspace/projects/avante.nvim")
        XCTAssertEqual(p.context?.detail.first?.hasPrefix("Quick safety check:"), true)
        XCTAssertTrue(p.context?.detail.first?.hasSuffix("in this folder first.") ?? false)
    }

    /// pi's /model list: the model in use marked ✓ between the cursor and
    /// its name, a row wrapped at the pane's edge, and a numbered summary
    /// above it that is not the question.
    func testPiModelPicker() throws {
        let screen = """
          1. 桌面 v0.4.1707 已发布
          2. iOS 1.69 已上传
         Model: qoder/qmodel_38max
        ────────────────────────────────────────────────────────────────────

        Only showing models from configured providers. Use /login to add
        providers.

        >

        → ✓ qoder/qmodel_38max (Qwen3.8-Max · Qoder) [magpie]
            auto/gemini-4-neon (Gemini 4 Neon · routing group) [magpie] ·
        default
            claude-fable-5 [anthropic]
          ✓ claude-haiku-4-5 [anthropic]
          (1/762)

          Model Name: Qwen3.8-Max · Qoder

          Enter to select · Ctrl+S to set as default · Escape/Ctrl+C to
        cancel
        ────────────────────────────────────────────────────────────────────
        ~/workspace/projects/biny (desktop-native-mygo)
        """
        let p = try XCTUnwrap(PendingPrompt.parse(screen))
        XCTAssertTrue(p.bare)
        XCTAssertTrue(p.cancel)
        XCTAssertEqual(p.cursor, 0)
        XCTAssertEqual(p.question, "Only showing models from configured providers. Use /login to add providers.")
        XCTAssertNil(p.context)
        XCTAssertEqual(p.options.map(\.label), [
            "qoder/qmodel_38max (Qwen3.8-Max · Qoder) [magpie] ✓",
            "auto/gemini-4-neon (Gemini 4 Neon · routing group) [magpie] · default",
            "claude-fable-5 [anthropic]",
            "claude-haiku-4-5 [anthropic] ✓",
        ])
        XCTAssertEqual(p.steps(to: p.row(ofOption: 2)), 2)
        // pi calls itself idle with it open: the chat reads the screen for it.
        XCTAssertTrue(PendingPrompt.screenAsks(screen))
    }

    func testIdleComposerAsksNothing() {
        // A numbered list in the reply, the input box under it, its footer
        // saying esc (agy's): no question.
        let screen = """
          1. Ship the fix
          2. Reply on Discord

        ────────────────────────────────────────────────────────────────────
        >
        ────────────────────────────────────────────────────────────────────
          esc to cancel
        """
        XCTAssertFalse(PendingPrompt.screenAsks(screen))
        // Words in brackets on a status line are no dialog's keys.
        XCTAssertFalse(PendingPrompt.screenDialog("⠋ Thinking... (Enter/Esc to cancel)\n"))
    }

    /// agy with background tasks draws them in a panel between its input box
    /// and the footer (X: @Orz_C, cron tasks running): still no dialog.
    func testAgyTaskPanelUnderInputBoxIsNoDialog() {
        let rule = String(repeating: "─", count: 120)
        let screen = [
            "> 测试12345，忽略这条消息",
            "  ● [09:07:48] cron (every 30 minutes) running",
            "⣿ Working...",
            rule, ">", rule,
            "  ● [22:47:17] sleep 40 running",
            "  ● [09:07:48] cron (every 30 minutes) running",
            rule,
            "esc to cancel                    auto · Gemini 4 Neon · high · 2 task(s) · /tasks",
        ].joined(separator: "\n")
        XCTAssertFalse(PendingPrompt.screenDialog(screen))
        XCTAssertNil(PendingPrompt.parse(screen))
        let dialog = ["⣿ Working...", rule, " Allow this?", " → Yes", "   No", rule, "  ● [22:47:17] sleep 40 running", rule, " enter select · esc cancel"]
        XCTAssertTrue(PendingPrompt.screenDialog(dialog.joined(separator: "\n")))
    }

    /// agy at work that herdr calls blocked (X: @Orz_C): the message sent
    /// last over its input box and the lines after it are no list.
    func testAgyWorkingSentMessageIsNoList() {
        let rule = String(repeating: "─", count: 60)
        let talk = [
            "> 测试12345， 忽略这条消息",
            "  ● [09:07:48] cron (28 */2 * * *) running",
            "  ● [09:07:48] cron (every 30 minutes) running",
            "",
            "⣿ Working...",
        ]
        XCTAssertNil(PendingPrompt.parse((talk + [rule, ">", rule, "esc to cancel     auto · Gemini 4 Neon"]).joined(separator: "\n")))
        XCTAssertNil(PendingPrompt.parse((talk + [rule, "> ", rule + " esc to cancel"]).joined(separator: "\n")))
        let dialog = Array(talk[..<3]) + [rule, " Allow this?", " → Yes", "   No", "", " enter select · esc cancel"]
        XCTAssertEqual(PendingPrompt.parse(dialog.joined(separator: "\n"))?.options.count, 2)
    }

    /// A cursor marker with no key hints under it is not a dialog.
    func testBareListNeedsKeyHints() {
        XCTAssertNil(PendingPrompt.parse("> hello there\n  and more\n"))
    }

    func testCommandAboveTheQuestion() throws {
        let screen = """
        ✻ Waiting for 5 background agents to finish

        ──────────────────────────────────────────────────────────────│staged.
         Bash command · from the fork agent                           │Run `git add`
         Clone plugins repo and fetch PR heads                        │see counts.
        ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌│
         │ cd ~/magpie-wt/ && git clone -q https://github.com/a/plug    │───────────
         │ plugins-rr && git log --oneline -1                           │ 167      }
        ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌│ 168   return
         │ Dangerous rm operation not ruled out                         │ 169    }

         Do you want to proceed?                                      │ 170 -  var
         ❯ 1. Yes                                                     │ 170 +  var
           2. No                                                      │     +IP

         Esc to cancel · Tab to amend                                 │
        """
        let p = try XCTUnwrap(PendingPrompt.parse(screen))
        XCTAssertEqual(p.question, "Do you want to proceed?")
        XCTAssertEqual(p.options.map(\.label), ["Yes", "No"])
        XCTAssertEqual(p.context, .init(
            title: "Bash command · from the fork agent",
            detail: ["Clone plugins repo and fetch PR heads"],
            command: "cd ~/magpie-wt/ && git clone -q https://github.com/a/plug plugins-rr && git log --oneline -1",
            notes: ["Dangerous rm operation not ruled out"]))
    }

    func testNoContextWithoutAPanel() throws {
        let p = try XCTUnwrap(PendingPrompt.parse("Pick one\n❯ 1. Red\n  2. Blue"))
        XCTAssertNil(p.context)
    }

    func testCursorFollowsTheMarker() throws {
        let moved = permission
            .replacingOccurrences(of: "❯ 1. Yes ", with: "  1. Yes ")
            .replacingOccurrences(of: "  3. No,", with: "❯ 3. No,")
        let p = try XCTUnwrap(PendingPrompt.parse(moved))
        XCTAssertEqual(p.cursor, 2)
        XCTAssertEqual(p.steps(to: 0), -2)
    }

    func testMultipleChoiceWithSubmit() throws {
        let screen = """
         ☐ Features
        Which features should ship?
        ❯ 1. [ ] Search
          2. [✔] Sync
          3. [ ] Type something
          Submit
        """
        let p = try XCTUnwrap(PendingPrompt.parse(screen))
        XCTAssertEqual(p.question, "Which features should ship?")
        XCTAssertEqual(p.options.map(\.label), ["Search", "Sync", "Type something"])
        XCTAssertEqual(p.options.map(\.checked), [false, true, false])
        XCTAssertEqual(p.submit?.label, "Submit")
        XCTAssertEqual(p.submit?.row, 3)
        XCTAssertTrue(p.isFreeText(2))
        XCTAssertFalse(p.isFreeText(0))
    }

    /// A changes panel beside the question runs into the Submit row.
    func testSubmitBesidePanel() throws {
        let screen = """
        Which can go?
          1. [ ] Mine                                                         New file not yet staged.
        ❯ 2. [✔] Runs                                                         ───────────────────
          3. [ ] Type something                                               bun (untracked)
             Submit                                                           ───────────────────
        ──────────────────────────────────────────────────────────────────── ───────────────────
          5. Chat about this                                                  New file not yet staged.
        """
        let p = try XCTUnwrap(PendingPrompt.parse(screen))
        XCTAssertEqual(p.submit?.label, "Submit")
        XCTAssertEqual(p.submit?.row, 3)
        XCTAssertEqual(p.cursor, 1)
    }

    func testSidePanelIsCutOff() throws {
        let screen = """
        Edit file                         │ src/a.ts
                                          │ - let a = 1
        Do you want to make this edit?    │ + let a = 2
        ❯ 1. Yes                          │
          2. Yes, allow all edits         │ 3. not an option
          3. No                           │
        """
        let p = try XCTUnwrap(PendingPrompt.parse(screen))
        XCTAssertEqual(p.question, "Do you want to make this edit?")
        XCTAssertEqual(p.options.map(\.label), ["Yes", "Yes, allow all edits", "No"])
    }

    /// Claude Code's /diff panel draws its edge down rows left blank, so on
    /// a mostly empty screen few rows have text left of it; it is still cut.
    func testDiffPanelBesideAnEmptyScreenIsCutOff() throws {
        let screen = """
                                                                    │1 file changed +1
                                                                    │
                                                                    │new.ts       (untracked)
                                                                    │──────────────────────
                                                                    │new.ts         [ ask ]
                                                                    │──────────────────────
                                                                    │New file not yet staged.
                                                                    │
                                                                    │
         Do you want to proceed?                                    │
         ❯ 1. Yes                                                   │bun
           2. No                                                    │
                                                                    │
         Esc to cancel                                              │
                                                                    │
                                                                    │
                                                                    │
                                                                    │
        """
        let p = try XCTUnwrap(PendingPrompt.parse(screen))
        XCTAssertEqual(p.question, "Do you want to proceed?")
        XCTAssertEqual(p.options.map(\.label), ["Yes", "No"])
    }

    // The transcript's words over the screen's.

    private func call(_ json: String) throws -> HerdrToolCall {
        try XCTUnwrap(JSONValue.parse(json).flatMap(HerdrToolCall.init))
    }

    func testQuestionTakesTheTranscriptsWords() throws {
        // A preview beside the choices runs into every row.
        let screen = """
         ←  ☐ Home screen  ☐ Dark mode  ✔ Submit  →

        In the mockup the iOS home screen is one continuous    Run `git add :/android
        conversation with Biny. How should the real app work?  counts.

        ❯ 1. Personal thread on top (Recommended)   ┌────────────────
          2. Restyle only                           │ In the mockup
          3. Fully replace                     s/AgentComposerField.kt
          4. Type something.                   Run `git
          5. Chat about this
        """
        let ask = try call("""
        {"id":"t1","name":"AskUserQuestion","done":false,"input":{"questions":[
          {"question":"Today the app opens on a list of threads. How should the real app work?","header":"Home screen",
           "options":[{"label":"Personal thread on top (Recommended)","description":"Pin it above the list"},
                      {"label":"Restyle only","description":"Keep the list"},
                      {"label":"Fully replace","description":"One conversation"}]},
          {"question":"Dark mode?","header":"Dark mode","options":[{"label":"Follow the system"},{"label":"Always dark"}]}]}}
        """)
        let raw = try XCTUnwrap(PendingPrompt.parse(screen))
        let p = raw.aligned(with: [ask])
        XCTAssertEqual(p.question, "Today the app opens on a list of threads. How should the real app work?")
        XCTAssertEqual(p.header, "Home screen")
        XCTAssertEqual(p.options.map(\.label), ["Personal thread on top (Recommended)", "Restyle only", "Fully replace", "Type something.", "Chat about this"])
        XCTAssertEqual(p.options.map(\.detail), ["Pin it above the list", "Keep the list", "One conversation", nil, nil])
        XCTAssertNil(p.context)
        XCTAssertEqual(p.cursor, 0)
        XCTAssertTrue(p.isFreeText(3))
        // The preview changes as the cursor moves; the question stays the same one.
        let moved = screen.replacingOccurrences(of: "❯ 1.", with: "  1.").replacingOccurrences(of: "  2. Restyle only   ", with: "❯ 2. Restyle only   ")
            .replacingOccurrences(of: "s/AgentComposerField.kt", with: "  something else here")
        let q = try XCTUnwrap(PendingPrompt.parse(moved)).aligned(with: [ask])
        XCTAssertEqual(q.cursor, 1)
        XCTAssertTrue(q.isSameQuestion(as: p))
    }

    func testTheNextQuestionMatchesItsChoices() throws {
        let screen = "Dark mode?\n❯ 1. Follow the system      x\n  2. Always dark     y\n  3. Type something."
        let ask = try call("""
        {"id":"t1","name":"AskUserQuestion","input":{"questions":[
          {"question":"Home?","header":"Home","options":[{"label":"A"},{"label":"B"}]},
          {"question":"Dark mode?","header":"Dark mode","options":[{"label":"Follow the system"},{"label":"Always dark"}]}]}}
        """)
        let p = try XCTUnwrap(PendingPrompt.parse(screen)).aligned(with: [ask])
        XCTAssertEqual(p.header, "Dark mode")
        XCTAssertEqual(p.options.map(\.label), ["Follow the system", "Always dark", "Type something."])
    }

    /// pi's ask_user_question (rpiv), which the phone left unseen (GitHub: biny-releases#566).
    func testPiQuestionTakesTheTranscriptsWords() throws {
        let screen = " 选哪个方案？\n ❯ 1. 方案甲\n   2. 方案乙\n\n ↑↓ navigate · enter to select · esc to cancel"
        let ask = try call(#"{"id":"t1","name":"ask_user_question","done":false,"input":{"questions":[{"question":"选哪个方案？","header":"方案","options":[{"label":"方案甲","description":"快"},"方案乙"]}]}}"#)
        let p = try XCTUnwrap(PendingPrompt.parse(screen)).aligned(with: [ask])
        XCTAssertEqual(p.header, "方案")
        XCTAssertEqual(p.options.map(\.label), ["方案甲", "方案乙"])
        XCTAssertEqual(p.options.map(\.detail), ["快", nil])
        XCTAssertEqual(p.cursor, 0)
    }

    func testUnrelatedCallLeavesTheScreen() throws {
        let ask = try call(#"{"id":"t1","name":"AskUserQuestion","input":{"questions":[{"question":"Q","options":[{"label":"Red"},{"label":"Green"}]}]}}"#)
        let raw = try XCTUnwrap(PendingPrompt.parse(permission))
        XCTAssertEqual(raw.aligned(with: [ask]), raw)
    }

    /// The files-changed panel Claude Code keeps at the right, beside a
    /// question of a few: the rows read on their own.
    func testQuestionBesideTheFilesPanel() throws {
        let screen = """
        ────────────────────────────────────────────────────────────────────────────────────────  │ 3
        ←  ☐ License  ☐ Scope  ✔ Submit  →                                                        
                                                                                                  │──────────────────────
        │ Which license should the app use? (package.json says MIT, but there is no LICENSE file.)│f5.txt         [ ask ]
                                                                                                  │──────────────────────
        ❯ 1. MIT (Recommended)                                                                    │ 1  v5
             Matches what package.json already says. Most permissive.                             │ 2 +edited
          2. Apache-2.0                                                                           │
             Permissive, plus an explicit patent grant.                                           │+3 files edited before
          3. AGPL-3.0                                                                             │this session (show)
             Copyleft: anyone who runs a modified server must publish their changes.              │
          4. Type something.                                                                      │
        ────────────────────────────────────────────────────────────────────────────────────────  │
          5. Chat about this                                                                      │
                                                                                                  │
        Enter to select · Tab/Arrow keys to navigate · Esc to cancel                              │
        """
        let ask = try call(#"{"id":"t1","name":"AskUserQuestion","input":{"questions":[{"question":"Which license should the app use? (package.json says MIT, but there is no LICENSE file.)","header":"License","options":[{"label":"MIT (Recommended)","description":"Matches what package.json already says. Most permissive."},{"label":"Apache-2.0"},{"label":"AGPL-3.0"}]},{"question":"How far should this go?","header":"Scope","options":[{"label":"Scrub only"},{"label":"Survey only"}]}]}}"#)
        let p = try XCTUnwrap(PendingPrompt.parse(screen)).aligned(with: [ask])
        XCTAssertEqual(p.header, "License")
        XCTAssertEqual(p.options.map(\.label), ["MIT (Recommended)", "Apache-2.0", "AGPL-3.0", "Type something.", "Chat about this"])
        XCTAssertEqual(p.cursor, 0)
    }

    /// The screen not read (a phone's link dropping) or making no sense:
    /// the question comes from the transcript, numbered as Claude Code
    /// numbers its rows, rather than a bare "Waiting for you".
    func testQuestionFromTheCallAlone() throws {
        let ask = try call(#"{"id":"t1","name":"AskUserQuestion","input":{"questions":[{"question":"Which license?","header":"License","options":[{"label":"MIT","description":"Most permissive"},{"label":"Apache-2.0"}]},{"question":"How far should this cleanup go?","header":"Scope","options":[{"label":"Scrub only"},{"label":"Survey only"}]}]}}"#)
        let p = try XCTUnwrap(PendingPrompt.fromCall([ask]))
        XCTAssertTrue(p.fromCall)
        XCTAssertEqual(p.question, "Which license?")
        XCTAssertEqual(p.header, "License")
        XCTAssertEqual(p.options.map(\.number), ["1", "2", "3", "4"])
        XCTAssertEqual(p.options.map(\.label), ["MIT", "Apache-2.0", "Type something.", "Chat about this"])
        XCTAssertEqual(p.options.map(\.detail), ["Most permissive", nil, nil, nil])
        XCTAssertNil(p.cursor)
        XCTAssertNil(p.steps(to: 1))
        XCTAssertTrue(p.cancel)
        XCTAssertTrue(p.isFreeText(2))
        // The screen shows the second question: that one.
        let q = try XCTUnwrap(PendingPrompt.fromCall([ask], screen: "│ How far should this\n│ cleanup go?\n❯ 1. Scrub only"))
        XCTAssertEqual(q.header, "Scope")
        XCTAssertEqual(q.options.map(\.label), ["Scrub only", "Survey only", "Type something.", "Chat about this"])
        // Read off the screen once it comes through, it is the same question.
        let screen = "Which license?\n❯ 1. MIT\n  2. Apache-2.0\n  3. Type something.\n  4. Chat about this\nEnter to select · Esc to cancel"
        let read = try XCTUnwrap(PendingPrompt.parse(screen)).aligned(with: [ask])
        XCTAssertEqual(read.question, p.question)
        XCTAssertFalse(read.fromCall)
    }

    func testManyChoicesFromTheCall() throws {
        let ask = try call(#"{"id":"t1","name":"AskUserQuestion","input":{"questions":[{"question":"Which?","multiSelect":true,"options":[{"label":"A"},{"label":"B"}]}]}}"#)
        let p = try XCTUnwrap(PendingPrompt.fromCall([ask]))
        XCTAssertEqual(p.options.map(\.label), ["A", "B"])
        XCTAssertEqual(p.options.map(\.checked), [false, false])
        let pi = try call(#"{"id":"t1","name":"ask_user_question","input":{"questions":[{"question":"选哪个？","options":["甲","乙"]}]}}"#)
        XCTAssertEqual(PendingPrompt.fromCall([pi])?.options.map(\.label), ["甲", "乙"])
    }

    func testNoQuestionNoPromptFromTheCall() throws {
        let bash = try call(#"{"id":"t1","name":"Bash","input":{"command":"ls"}}"#)
        XCTAssertNil(PendingPrompt.fromCall([bash]))
        XCTAssertNil(PendingPrompt.fromCall([]))
    }

    func testPermissionTakesTheWholeCommand() throws {
        let screen = """
        ──────────────────────────────────────────
         Bash command
         Clone it
        ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
         │ cd ~/magpie-wt/ && git clone -q https://gi   │ 170 -  var
         │ plugins-rr && git log      │ 171 +
        ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌

         Do you want to proceed?
         ❯ 1. Yes
           2. No
        """
        let bash = try call(#"{"id":"t2","name":"Bash","input":{"command":"cd ~/magpie-wt/ && git clone -q https://github.com/a/plugins plugins-rr && git log --oneline -1","description":"Clone plugins repo"}}"#)
        let other = try call(#"{"id":"t3","name":"Bash","input":{"command":"ls -la"}}"#)
        let p = try XCTUnwrap(PendingPrompt.parse(screen)).aligned(with: [bash, other])
        XCTAssertEqual(p.context?.command, "cd ~/magpie-wt/ && git clone -q https://github.com/a/plugins plugins-rr && git log --oneline -1")
        XCTAssertEqual(p.context?.detail, ["Clone plugins repo"])
        XCTAssertEqual(p.context?.title, "Bash command")
    }

    /// Left padded out to Claude Code's main column, then the /diff
    /// panel's text, which newer versions draw by its background alone.
    private func bgRow(_ left: String, _ panel: String = "") -> String {
        panel.isEmpty ? left : left + String(repeating: " ", count: max(1, 88 - left.count)) + panel
    }

    // A subagent's permission beside a /diff panel with no edge: the
    // panel's rows ran into the title, command and notes.
    func testPanelWithNoEdgeIsCutOff() throws {
        let screen = [
            bgRow("✻ Waiting for 2 background agents to finish", "2 tests/generated (show)"),
            bgRow("", "38517.port (untracked)"),
            bgRow("", "agy_s.txt"),
            bgRow("", "autogroup-kinds/"),
            bgRow("", "devin/config.json"),
            bgRow(String(repeating: "─", count: 86), String(repeating: "─", count: 40)),
            bgRow(" Bash command · from the general-purpose agent", "New file not yet staged."),
            bgRow(" Run shell command", "Run `git add :/38517.port` to see line counts."),
            bgRow(String(repeating: "╌", count: 86), String(repeating: "─", count: 40)),
            bgRow(" │ cd ~/dev/wt/magpie-acct-weight && F=($(cat", "agy_s.txt (untracked)"),
            bgRow(" │ ../magpie-acct-weight-scratch/files.txt)); timeout 3000", "New file not yet staged."),
            bgRow(String(repeating: "╌", count: 86), String(repeating: "─", count: 40)),
            bgRow(" │ Dangerous rm operation not ruled out", "Run `git add :/autogroup-kinds/` to see line counts."),
            "",
            " Do you want to proceed?",
            " ❯ 1. Yes",
            "   2. No",
            "",
            " Esc to cancel · Tab to amend",
        ].joined(separator: "\n")
        let p = try XCTUnwrap(PendingPrompt.parse(screen))
        XCTAssertEqual(p.question, "Do you want to proceed?")
        XCTAssertEqual(p.options.map(\.label), ["Yes", "No"])
        XCTAssertEqual(p.context?.title, "Bash command · from the general-purpose agent")
        XCTAssertEqual(p.context?.detail, ["Run shell command"])
        XCTAssertEqual(p.context?.command, "cd ~/dev/wt/magpie-acct-weight && F=($(cat ../magpie-acct-weight-scratch/files.txt)); timeout 3000")
        XCTAssertEqual(p.context?.notes, ["Dangerous rm operation not ruled out"])
        // The subagent's transcript has it whole.
        let whole = "cd ~/dev/wt/magpie-acct-weight && F=($(cat ../magpie-acct-weight-scratch/files.txt)); timeout 3000 mac-run node --test $F"
        let bash = try call(#"{"id":"s1","name":"Bash","input":{"command":"\#(whole)"}}"#)
        XCTAssertEqual(p.aligned(with: [bash]).context?.command, whole)
    }

    func testNoPanelInProse() {
        let rows = (0..<12).map { String(repeating: "word ", count: 10 + $0 % 5) + "end of a line that wraps somewhere" }
        XCTAssertNil(PendingPrompt.panelColumn(rows))
    }

    func testNoPrompt() {
        XCTAssertNil(PendingPrompt.parse("$ ls\nREADME.md\n1. only one item"))
    }

    // A tap answers only the question it was made on.

    func testSameQuestionIgnoresTheCursor() throws {
        let a = try XCTUnwrap(PendingPrompt.parse(permission))
        let b = try XCTUnwrap(PendingPrompt.parse(permission.replacingOccurrences(of: "❯ 1. Yes ", with: "  1. Yes ")
            .replacingOccurrences(of: "  2. Yes,", with: "❯ 2. Yes,")))
        XCTAssertNotEqual(a, b)
        XCTAssertTrue(a.isSameQuestion(as: b))
    }

    func testAnotherQuestionIsNotTheSame() throws {
        let a = try XCTUnwrap(PendingPrompt.parse(permission))
        let b = try XCTUnwrap(PendingPrompt.parse(permission.replacingOccurrences(of: "rm commands", with: "git commands")))
        XCTAssertFalse(a.isSameQuestion(as: b))
        let c = try XCTUnwrap(PendingPrompt.parse(permission.replacingOccurrences(of: "Do you want to proceed?", with: "Do you want to create x?")))
        XCTAssertFalse(a.isSameQuestion(as: c))
    }

    func testATickedBoxIsAnotherState() throws {
        let screen = "Pick\n❯ 1. [ ] A\n  2. [ ] B\n  Submit"
        let a = try XCTUnwrap(PendingPrompt.parse(screen))
        let b = try XCTUnwrap(PendingPrompt.parse(screen.replacingOccurrences(of: "[ ] A", with: "[✔] A")))
        XCTAssertFalse(a.isSameQuestion(as: b))
    }

    // Allow / Deny on a notification.

    func testNotificationKeys() throws {
        let seen = try XCTUnwrap(PendingPrompt.parse(permission))
        XCTAssertEqual(AgentsModel.notificationKeys(allow: true, seen: seen, now: seen), ["enter"])
        XCTAssertEqual(AgentsModel.notificationKeys(allow: false, seen: seen, now: seen), ["down", "down", "enter"])
        // The cursor moved on the Mac: the keys follow it.
        let moved = try XCTUnwrap(PendingPrompt.parse(permission.replacingOccurrences(of: "❯ 1. Yes ", with: "  1. Yes ")
            .replacingOccurrences(of: "  3. No,", with: "❯ 3. No,")))
        XCTAssertEqual(AgentsModel.notificationKeys(allow: true, seen: seen, now: moved), ["up", "up", "enter"])
    }

    func testNotificationKeysOnlyForTheSameQuestion() throws {
        let seen = try XCTUnwrap(PendingPrompt.parse(permission))
        let other = try XCTUnwrap(PendingPrompt.parse(permission.replacingOccurrences(of: "rm -rf build", with: "rm -rf /").replacingOccurrences(of: "rm commands", with: "git commands")))
        XCTAssertNil(AgentsModel.notificationKeys(allow: true, seen: seen, now: other))
    }

    /// Background agents ask in turn the same question with the same
    /// choices, each about its own command: the next in line is another
    /// ask, the same one read again (or aligned with its call) is not.
    func testQueuedAsksAreTold() throws {
        func screen(_ command: String) -> String {
            [
                String(repeating: "─", count: 72),
                " Bash command · from the general-purpose agent",
                String(repeating: "╌", count: 72),
                " │ \(command)",
                String(repeating: "╌", count: 72),
                "",
                " Do you want to proceed?",
                " ❯ 1. Yes",
                "   2. No",
                "",
                " Esc to cancel · Tab to amend",
            ].joined(separator: "\n")
        }
        let a = try XCTUnwrap(PendingPrompt.parse(screen("mkdir -p ~/scratch/check-1 && ls ~/scratch/check-1")))
        let again = try XCTUnwrap(PendingPrompt.parse(screen("mkdir -p ~/scratch/check-1 && ls ~/scratch/check-1")))
        let b = try XCTUnwrap(PendingPrompt.parse(screen("mkdir -p ~/scratch/check-1 && ls ~/scratch/check-1/old")))
        XCTAssertTrue(a.isSameQuestion(as: b))
        XCTAssertFalse(a.isSameAsk(as: b))
        XCTAssertTrue(a.isSameAsk(as: again))
        let call = try XCTUnwrap(HerdrToolCall(.object(["id": "t1", "name": "Bash", "input": .object([
            "command": "mkdir -p ~/scratch/check-1 && ls ~/scratch/check-1 && echo ready", "description": "Prepare check dir 1"])])))
        let aligned = a.aligned(with: [call])
        XCTAssertTrue(aligned.context?.fromCall == true)
        XCTAssertTrue(aligned.isSameAsk(as: again))
        XCTAssertFalse(aligned.isSameAsk(as: b))
    }
}

final class ClaudeSuggestionTests: XCTestCase {
    func testDimTextOnAnEmptyPrompt() {
        let screen = "some output\r\n────\r\n❯ \u{1B}[2mrun the tests\u{1B}[0m\r\n────\r\n"
        XCTAssertEqual(ClaudeSuggestion.parse(ansi: screen), "run the tests")
    }

    func testHerdrCoreDim() {
        // Herdr Core's repaint draws dim as "\e[0;2m" (hc 0.1.16).
        XCTAssertEqual(ClaudeSuggestion.parse(ansi: "────\n❯ \u{1B}[0;2m继续\u{1B}[0m\n────"), "继续")
    }

    func testTypedTextIsNoSuggestion() {
        XCTAssertNil(ClaudeSuggestion.parse(ansi: "❯ hello there\r\n"))
    }

    func testNoPromptLine() {
        XCTAssertNil(ClaudeSuggestion.parse(ansi: "just output\n"))
    }
}

/// Stopped before it answers, Claude Code puts the prompt back in its
/// input box; the phone takes it from there (rows as Claude Code 2.1 draws them).
final class ClaudeInputTests: XCTestCase {
    private let rule = "\u{1B}[38;5;244m────────────────────\u{1B}[39m"
    private let status = "  \u{1B}[38;5;39mOpus\u{1B}[38;5;246m \u{1B}[2m│\u{1B}[0m 22%"

    private func screen(_ box: [String]) -> String {
        (["\u{1B}[38;5;246m\u{1B}[48;5;237m❯ \u{1B}[38;5;231mearlier message\u{1B}[39m", "⏺ An answer.", rule] + box + [rule, status]).joined(separator: "\r\n")
    }

    func testRestoredPrompt() {
        let s = screen(["\u{1B}[39m❯ alpha message one"])
        XCTAssertEqual(ClaudeInput.typedRows(ansi: s), ["alpha message one"])
    }

    func testRestoredLinesAndADrawnCursor() {
        let s = screen(["\u{1B}[39m❯ gamma line one", "  gamma line two\u{1B}[7m \u{1B}[27m"])
        XCTAssertEqual(ClaudeInput.typedRows(ansi: s), ["gamma line one", "gamma line two"])
    }

    func testEmptyBoxAndDimTextAreNothing() {
        XCTAssertNil(ClaudeInput.typedRows(ansi: screen(["\u{1B}[38;5;246m❯ \u{1B}[39m"])))
        XCTAssertNil(ClaudeInput.typedRows(ansi: screen(["❯ \u{1B}[2mrun the tests\u{1B}[0m"])))
        // The cursor sits on the placeholder's first letter.
        XCTAssertNil(ClaudeInput.typedRows(ansi: screen(["❯ \u{1B}[7mT\u{1B}[0;2mry \"fix lint errors\"\u{1B}[0m"])))
    }

    func testA256ColourIsNotDim() {
        // 38;5;2 is green, not SGR 2.
        XCTAssertEqual(ClaudeInput.typedRows(ansi: screen(["❯ \u{1B}[38;5;2mgreen words\u{1B}[39m"])), ["green words"])
    }

    func testNoBoxUnderTheLastPromptLine() {
        XCTAssertNil(ClaudeInput.typedRows(ansi: "❯ hello there\r\nsome output\r\n"))
    }

    func testRestoredAsSentWhenTheTerminalWrappedIt() {
        let sent = ["older", "a long message that the terminal wrapped onto two rows"]
        XCTAssertEqual(ClaudeInput.restored(["a long message that the terminal", "wrapped onto two rows"], sent: sent), sent[1])
    }

    func testQueuedPromptsComeBackOnTheirOwnLines() {
        XCTAssertEqual(ClaudeInput.restored(["queued two", "queued three"], sent: ["first", "queued two", "queued three"]),
                       "queued two\nqueued three")
    }

    func testUnknownTextComesBackAsDrawn() {
        XCTAssertEqual(ClaudeInput.restored(["typed on the Mac", "second row"], sent: ["something else"]),
                       "typed on the Mac\nsecond row")
    }
}

@MainActor
final class AgentListMoveTests: XCTestCase {
    private func move(_ id: String, to offset: Int, in items: [String], group: Set<String>? = nil) -> [String] {
        AgentsModel.moving(id, to: offset, in: items, id: { $0 }, inGroup: { group?.contains($0) ?? true })
    }

    func testDownCountsBeforeRemoval() {
        // A list's onMove offset: "before the item now at index 3".
        XCTAssertEqual(move("a", to: 3, in: ["a", "b", "c", "d"]), ["b", "c", "a", "d"])
        XCTAssertEqual(move("a", to: 4, in: ["a", "b", "c", "d"]), ["b", "c", "d", "a"])
    }

    func testUp() {
        XCTAssertEqual(move("d", to: 0, in: ["a", "b", "c", "d"]), ["d", "a", "b", "c"])
    }

    func testOnlyTheGroupMoves() {
        // Tabs of one workspace interleaved with another's keep their slots.
        let items = ["a1", "b1", "a2", "b2", "a3"]
        XCTAssertEqual(move("a3", to: 0, in: items, group: ["a1", "a2", "a3"]), ["a3", "b1", "a1", "b2", "a2"])
    }

    func testUnknownIdChangesNothing() {
        XCTAssertEqual(move("z", to: 0, in: ["a", "b"]), ["a", "b"])
    }
}

final class AgentStartTests: XCTestCase {
    func testFallsBackOnlyWithoutTheMethod() {
        XCTAssertTrue(AgentsModel.lacksMethod(AgentError(message: "invalid request: unknown variant `agent.start`, expected one of `ping`")))
        XCTAssertTrue(AgentsModel.lacksMethod(AgentError(message: "agent.start is not available from the phone")))
        // A start that timed out may already have typed the command.
        XCTAssertFalse(AgentsModel.lacksMethod(AgentError(message: "agent did not become ready")))
        XCTAssertTrue(AgentsModel.shellNotReady(AgentError(message: "agent target pane w2:pK is not an available shell")))
        XCTAssertFalse(AgentsModel.shellNotReady(AgentError(message: "agent did not become ready")))
        XCTAssertTrue(AgentsModel.notReady(AgentError(message: "agent w2:pT is not an active named agent")))
    }
}

final class AgentCacheTests: XCTestCase {
    func testRoundTripAndPrune() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: dir) }
        let cache = AgentCache(dir: dir)
        XCTAssertNil(cache.snapshot())
        cache.save(snapshot: ["version": "1"])
        cache.save(chat: ["start": 0, "end": 10, "items": []], pane: "w1:p1")
        cache.save(chat: ["start": 0, "end": 5, "items": []], pane: "w1:p2")
        try await settle { cache.chat("w1:p2") != nil }
        XCTAssertEqual(cache.snapshot()?["version"]?.string, "1")
        XCTAssertEqual(HerdrChatPage(cache.chat("w1:p1"))?.end, 10)
        cache.prune(keeping: ["w1:p1"])
        try await settle { cache.chat("w1:p2") == nil }
        XCTAssertNotNil(cache.chat("w1:p1"))
    }

    @MainActor
    func testAgentsModelBoundsInactiveChatCacheAndEvictsOnMemoryWarning() {
        final class StubBackend: Backend, @unchecked Sendable {
            var displayName: String { "stub" }
            var isEncrypted: Bool { true }
            func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
                HTTPResponse(status: 404, headers: [:], body: Data())
            }
            func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) {
                throw RelayError.notConnected
            }
            func socket(path: String) async throws -> any BackendSocket { throw RelayError.notConnected }
            func shutdown() async {}
        }
        let agents = AgentsModel(backend: StubBackend())
        var firstModel: AgentChatModel?
        for i in 0..<(AgentsModel.maxCachedChats + 4) {
            let m = agents.chatModel(for: "pane-\(i)")
            if i == 0 { firstModel = m }
        }
        XCTAssertEqual(agents.cachedChatCount, AgentsModel.maxCachedChats)
        // Oldest inactive pane was evicted, so asking for it again builds a fresh model.
        XCTAssertFalse(agents.chatModel(for: "pane-0") === firstModel)
        // Memory warning evicts all inactive chat models.
        agents.evictInactiveChats(limit: 0)
        XCTAssertEqual(agents.cachedChatCount, 0)
    }

    /// Writes go out on a background queue.
    private func settle(_ done: () -> Bool) async throws {
        for _ in 0..<50 where !done() { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertTrue(done())
    }
}

final class AgentStatusLineTests: XCTestCase {
    func testSidePanelAndNarrowPane() {
        let screen = """
        · Beaming… (3m 12s · ↓ 911 tok                                │6 files changed
          ⎿  Tip: run /remote-control                                  │electron-builder.yml +4

        ────────────────────────────────────────────────────────────────│──────────
        ❯                                                               │…on-builder.yml
        """
        XCTAssertEqual(AgentStatusLine.parse(screen)?.text, "Beaming…")
    }

    func testClaudeSpinner() {
        let screen = """
          ⎿  $ ls
        \u{20}
        ✽ Beaming… (45s · ↓ 3.1k tokens · thought for 2s)
          ⎿ \u{a0}Tip: Control this session from the Claude mobile app
        \u{20}
        ────────────────────────────────
        ❯
        ────────────────────────────────
          Opus 5.5 │ biny (main*)
        """
        XCTAssertEqual(AgentStatusLine.parse(screen)?.text, "Beaming…")
    }

    func testWaitingForAgentsWithTextInTheBox() {
        let screen = "Next scan is at about 21:55.\r\n\r\n* Waiting for 3 background agents to finish\r\n\r\n────\r\n❯ 继续\r\n────\r\n  current ●●○○ 20%"
        XCTAssertEqual(AgentStatusLine.parse(screen)?.text, "Waiting for 3 background agents to finish")
    }

    func testDropsCellsOfEarlierFramesOnTheSpinnerRow() {
        let line = AgentStatusLine.parse("✻ Whatchamacalliting… (4s · ↓ 145 tokens)                    22985   else {\n\n────\n❯ \n────")
        XCTAssertEqual(line?.text, "Whatchamacalliting…")
        XCTAssertEqual(line?.elapsed, 4)
        XCTAssertEqual(AgentStatusLine.parse("* Waiting for 3 background agents to finish      if (x) {\n\n────\n❯ \n────")?.text, "Waiting for 3 background agents to finish")
    }

    func testCountersAndLiveness() {
        let compacting = AgentStatusLine.parse("✳ Compacting conversation… (1m 40s · ↓ 2.6k tokens)\n\n────\n❯ \n────")
        XCTAssertEqual(compacting, AgentStatusLine(text: "Compacting conversation…", elapsed: 100, live: true))
        XCTAssertEqual(AgentStatusLine.parse("✻ Running PreCompact hooks… (running PreCompact hook · 0s)\n\n────\n❯ \n────")?.live, true)
        XCTAssertEqual(AgentStatusLine.parse("✻ Sautéed for 2s · done 11:01 PM\n\n────\n❯ \n────")?.live, false)
    }

    func testBoxDrawingOnTheSpinnerRow() {
        let screen = "✻ Onioning… (22s · ↓ 767 tokens)      ╭──────────\n\n────\n❯ \n────"
        XCTAssertEqual(AgentStatusLine.parse(screen), AgentStatusLine(text: "Onioning…", elapsed: 22, live: true))
        XCTAssertEqual(AgentStatusLine.parse("✻ Onioning… (22s · ↓ 767 tokens) ────────\n\n────\n❯ \n────")?.text, "Onioning…")
    }

    func testCodex() {
        XCTAssertEqual(AgentStatusLine.parse("• Ran ls\n\n• Working (12s • esc to interrupt)\n\n› Ask Codex")?.text, "Working")
        XCTAssertNil(AgentStatusLine.parse("• Ran ls\n\n› Ask Codex"))
    }

    func testNoSpinner() {
        XCTAssertNil(AgentStatusLine.parse("⏺ Done.\n\n────\n❯\n────"))
        XCTAssertNil(AgentStatusLine.parse("plain shell $"))
    }

    func testOmpStatusLines() {
        let working = """
          ⎋ Inspect CreateTweet Relay mutation                                   🐦 TWEETS: Monitor
          └─ ⟳ Send replies ▸ [2/18]                                             3m18s
         ⠇ 8h > ◕ Gemini 4 Neon > 📁 ~/magpie > 16%
        ╰─
        """
        XCTAssertEqual(AgentStatusLine.parse(working), AgentStatusLine(text: "Inspect CreateTweet Relay mutation", elapsed: nil, live: true))
        let linuxWorking = "  Esc Reading agy-tui/index.mjs lines 1-80                 💳 PLAN\n ⠦ 8h > ◕ Gemini 4 Neon\n╰─"
        XCTAssertEqual(AgentStatusLine.parse(linuxWorking), AgentStatusLine(text: "Reading agy-tui/index.mjs lines 1-80", elapsed: nil, live: true))
        let compacting = " ⠋ Compacting context… (Esc to cancel)\n ⠦ 8h > ◕ Gemini 4 Neon\n╰─"
        XCTAssertEqual(AgentStatusLine.parse(compacting), AgentStatusLine(text: "Compacting context…", elapsed: nil, live: true))
        XCTAssertNil(AgentStatusLine.parse("  Esc to cancel\n ⠦ 8h > ◕ Gemini 4 Neon\n╰─"))
        let idle = "                                           💬 DISC: Redesign side-panel\n π > ◕ Gemini 4 Neon > 📁 ~/biny > 27%\n╰─"
        XCTAssertNil(AgentStatusLine.parse(idle))
    }
}

final class HerdrPaneChatTests: XCTestCase {
    private func pane(_ extra: String) -> HerdrPane? {
        HerdrPane(JSONValue.parse(#"{"pane_id":"w1:p1","workspace_id":"w1","tab_id":"w1:t1""# + extra + "}")!)
    }

    /// A new Codex tab names no session until its first message; it opens
    /// on the chat all the same, so that message can be sent from there.
    func testNewCodexOpensChat() {
        let fresh = pane(#","agent":"codex""#)
        XCTAssertEqual(fresh?.hasChat, false)
        XCTAssertEqual(fresh?.opensInChat, true)
        XCTAssertEqual(pane(#","agent":"codex","agent_session":{"agent":"codex","kind":"id","value":"x"}"#)?.opensInChat, true)
        XCTAssertEqual(pane("")?.opensInChat, false)
        XCTAssertEqual(pane(#","agent":"gemini""#)?.opensInChat, false)
    }

    /// An agy pane opens on its chat: the Mac names its conversation from
    /// the lock agy holds. It has no resume the Mac can restart it with.
    func testAgyOpensChat() {
        XCTAssertEqual(pane(#","agent":"agy""#)?.opensInChat, true)
        let named = pane(#","agent":"agy","agent_session":{"agent":"agy","kind":"id","value":"7b4b53b1-0bb4-4391-b86e-680cea68e587"}"#)
        XCTAssertEqual(named?.hasChat, true)
        XCTAssertEqual(named?.canRestart, false)
        XCTAssertEqual(named?.agentName, "Antigravity")
    }

    /// omp (oh-my-pi) is in the new-tab menu and opens on its chat: the Mac
    /// gives its session out as pi's, restarts it with `omp --resume`, and
    /// still calls it omp.
    func testOmpOpensChat() {
        XCTAssertTrue(AgentKind.allCases.contains(.omp))
        XCTAssertEqual(AgentKind.omp.image, "AgentPi")
        XCTAssertEqual(pane(#","agent":"omp""#)?.opensInChat, true)
        let named = pane(#","agent":"omp","agent_session":{"agent":"pi","kind":"path","value":"/Users/u/.omp/agent/sessions/x.jsonl"}"#)
        XCTAssertEqual(named?.hasChat, true)
        XCTAssertEqual(named?.canRestart, true)
        XCTAssertEqual(named?.agentName, "omp")
        XCTAssertEqual(named?.commandShowsOnScreen("/model"), true)
    }

    /// pi's `/skill:<name>` and `/model` stay in the chat: the skill is the
    /// user's message in the session, and /model's list shows as a question
    /// in the chat. Sent from the chat, they flipped to the terminal
    /// (X: @Oxidane1).
    func testPiSkillAndModelStayInChat() throws {
        let pi = try XCTUnwrap(pane(#","agent":"pi","agent_session":{"agent":"pi","kind":"path","value":"/Users/u/.pi/agent/sessions/x.jsonl"}"#))
        for m in ["/skill:review the last commit", " /skill:review", "/model", "/model openai/gpt-5.2"] {
            XCTAssertTrue(pi.commandShowsOnScreen(m), m)
            XCTAssertFalse(pi.commandOpensScreen(m), m)
        }
        for m in ["/tree", "/settings", "/resume", "/skill:", "/modelx"] { XCTAssertTrue(pi.commandOpensScreen(m), m) }
        XCTAssertFalse(pi.commandOpensScreen("fix /skill:review"))
        let omp = try XCTUnwrap(pane(#","agent":"omp","agent_session":{"agent":"pi","kind":"path","value":"/Users/u/.omp/agent/sessions/x.jsonl"}"#))
        XCTAssertFalse(omp.commandOpensScreen("/skill:review"))
        XCTAssertTrue(omp.commandOpensScreen("/model"))
        // omp's /switch is its pi /model: the sheet shows in the chat (X: @Orz_C).
        for m in ["/switch", " /switch", "/switch opus", "/switch @smol"] { XCTAssertFalse(omp.commandOpensScreen(m), m) }
        XCTAssertTrue(omp.commandOpensScreen("/switchx"))
        XCTAssertTrue(pi.commandOpensScreen("/switch"))
        XCTAssertEqual(AgentCommand.builtIn("omp").first { $0.name == "switch" }?.hint, "[model]")
        XCTAssertEqual(pane(#","agent":"codex""#)?.commandOpensScreen("/model"), true)
    }

    /// Biny's picker sends Codex the model by name, and Codex switches at
    /// once: the chat flipped to the terminal for it (X: @Tomyu_2034).
    func testCodexModelSwitchStaysInChat() throws {
        let codex = try XCTUnwrap(pane(#","agent":"codex","agent_session":{"agent":"codex","kind":"id","value":"s1"}"#))
        let picked = try XCTUnwrap(AgentPickerState.modelCommand(agent: "codex", id: "gpt-5.5", custom: false))
        let level = try XCTUnwrap(AgentPickerState.effortCommand(agent: "codex", level: "high", currentModel: "gpt-5.5"))
        let bareLevel = try XCTUnwrap(AgentPickerState.effortCommand(agent: "codex", level: "low", currentModel: nil))
        for m in [picked, level, bareLevel, " /model gpt-5.5"] {
            XCTAssertTrue(codex.commandShowsOnScreen(m), m)
            XCTAssertFalse(codex.commandOpensScreen(m), m)
        }
        for m in ["/model", "/model ", "/models x", "/review", "/status"] { XCTAssertTrue(codex.commandOpensScreen(m), m) }
        // By itself it opens Biny's list, as agy's does; elsewhere it is the agent's own.
        for a in ["codex", "agy"] { XCTAssertTrue(AgentPickerState.opensPicker(" /model ", agent: a), a) }
        XCTAssertFalse(AgentPickerState.opensPicker("/model gpt-5.5", agent: "codex"))
        for a in ["claude", "pi", "omp", "grok", nil] { XCTAssertFalse(AgentPickerState.opensPicker("/model", agent: a), a ?? "nil") }
    }

    /// Codex 0.180's own screen, 60 columns wide, after each of the
    /// commands: its answer is read there, a wrapped one whole.
    func testCodexAnswersToModelSwitch() {
        let fresh = """
          /model - choose what model and reasoning effort to use
          /review - review any changes and find issues

        › Ask Codex to do anything

          GPT-6 Sol medium · ~/proj
        """
        let changed = """
        • Model changed to gpt-5.5 medium for this session only

        › Ask Codex to do anything
        """
        let unknown = """
        • Model changed to gpt-5.5 medium for this session only

        ■ Model 'no-such-model' is unavailable. Use /model to see
        available models.

        › Ask Codex to do anything
        """
        let argument = """
        ■ Model 'no-such-model' is unavailable. Use /model to see
        available models.

        ■ Unexpected argument 'high'. Use '--reasoning=<level>' or
        '--speed=<tier>'.

        › Ask Codex to do anything
        """
        let interrupted = changed + "\n■ Conversation interrupted - use /feedback if something went\nwrong\n"
        XCTAssertEqual(CodexModelSwitch.answers(on: fresh), [])
        XCTAssertEqual(CodexModelSwitch.answer(before: fresh, after: changed), .changed("Model changed to gpt-5.5 medium for this session only"))
        XCTAssertEqual(CodexModelSwitch.answer(before: changed, after: unknown),
                       .refused("Model 'no-such-model' is unavailable. Use /model to see available models."))
        // The first notice has scrolled away by now.
        XCTAssertEqual(CodexModelSwitch.answer(before: unknown, after: argument),
                       .refused("Unexpected argument 'high'. Use '--reasoning=<level>' or '--speed=<tier>'."))
        XCTAssertNil(CodexModelSwitch.answer(before: unknown, after: unknown))
        XCTAssertNil(CodexModelSwitch.answer(before: changed, after: interrupted))
        // The same refusal once more is a new one.
        let twice = unknown.replacingOccurrences(of: "› Ask", with: "■ Model 'no-such-model' is unavailable. Use /model to see\navailable models.\n\n› Ask")
        XCTAssertEqual(CodexModelSwitch.answer(before: unknown, after: twice),
                       .refused("Model 'no-such-model' is unavailable. Use /model to see available models."))
    }

    @MainActor func testCodexRefusalWaitsForItsWords() async {
        let before = "› Ask Codex to do anything"
        let refused = "■ Unexpected argument 'high'. Use '--reasoning=<level>'.\n\n" + before
        let changed = "• Model changed to gpt-5.5 high\n\n" + before
        func ask(_ screens: [String?]) async -> (String?, Int) {
            var looks = 0
            let words = await CodexModelSwitch.refusal(before: before, every: .milliseconds(1), looks: 4) {
                defer { looks += 1 }
                return screens[min(looks, screens.count - 1)]
            }
            return (words, looks)
        }
        var got = await ask([before, nil, refused])
        XCTAssertEqual(got.0, "Unexpected argument 'high'. Use '--reasoning=<level>'.")
        XCTAssertEqual(got.1, 3)
        got = await ask([changed, refused])
        XCTAssertNil(got.0)
        XCTAssertEqual(got.1, 1)
        got = await ask([before])
        XCTAssertNil(got.0)
        XCTAssertEqual(got.1, 4)
    }

    /// A refused switch leaves the model as it was, and only what was
    /// assumed: a newer reading stays.
    @MainActor func testRefusedSwitchIsTakenBack() {
        let chat = AgentChatModel(paneID: "w1:p1")
        chat.assume(model: "gpt-6-sol", effort: "medium")
        let before = chat.settings
        chat.assume(model: "gpt-5.5")
        let assumed = chat.settings
        chat.assume(effort: "high")
        chat.takeBack(assumed, to: before)
        XCTAssertEqual(chat.settings.model, "gpt-6-sol")
        XCTAssertEqual(chat.settings.effort, "high")
    }

    /// Devin's CLI is in the new-tab menu with its mark, and opens as its
    /// terminal: Biny reads no transcript of it (X: @deyun_ma).
    func testDevinIsKnownByName() {
        XCTAssertEqual(AgentKind(rawValue: "devin"), .devin)
        XCTAssertEqual(AgentKind.devin.title, "Devin")
        XCTAssertEqual(AgentKind.devin.image, "AgentDevin")
        XCTAssertNotNil(UIImage(named: AgentKind.devin.image))
        XCTAssertNotNil(UIImage(named: AgentKind.devin.menuImage))
        XCTAssertEqual(pane(#","agent":"devin""#)?.opensInChat, false)
        XCTAssertEqual(pane(#","agent":"devin""#)?.agentName, "Devin")
    }

    /// Grok Build is in the new-tab menu with its mark, and opens as a chat
    /// read from its chat_history.jsonl (Discord: KazeM).
    func testGrokIsKnownByName() {
        XCTAssertEqual(AgentKind(rawValue: "grok"), .grok)
        XCTAssertEqual(AgentKind.grok.title, "Grok Build")
        XCTAssertNotNil(UIImage(named: AgentKind.grok.image))
        XCTAssertNotNil(UIImage(named: AgentKind.grok.menuImage))
        XCTAssertEqual(pane(#","agent":"grok""#)?.opensInChat, true)
        XCTAssertEqual(pane(#","agent":"grok""#)?.agentName, "Grok")
    }
}

/// agy prints a refused turn only on its screen; the chat reads it there.
final class ScreenFailureTests: XCTestCase {
    private let rule = String(repeating: "─", count: 60)

    private func screen(_ body: [String]) -> String {
        (["      ▄▀▀▄        Antigravity CLI 1.5.10", "     ▀▀▀▀▀▀       Gemini 3.8 Flash (High)", rule] + body
            + [rule, ">", rule, "? for shortcuts                       auto · Gemini 3.8 Flash · high"]).joined(separator: "\n")
    }

    func testTheWarningAfterTheMessageSent() {
        let s = screen([
            "> 测试一下",
            "⚠ This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using this product.",
            "Error ID: 19fb867c-c336-456b-b6cd-69ba8552f134-1",
        ])
        let f = ScreenFailure.parse(s)
        XCTAssertEqual(f?.message, "This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using this product.")
        XCTAssertEqual(f?.errorID, "19fb867c-c336-456b-b6cd-69ba8552f134-1")
    }

    func testAWrappedWarningAndMessage() {
        let s = screen([
            "> a long message that wraps",
            "  onto a second row",
            "",
            "⚠ This service has been disabled in this",
            "account for violation of Terms of Service.",
            "Error ID: abc-1",
        ])
        XCTAssertEqual(ScreenFailure.parse(s)?.message, "This service has been disabled in this account for violation of Terms of Service.")
    }

    func testAReplyIsNoFailure() {
        XCTAssertNil(ScreenFailure.parse(screen(["> 测试一下", "", "Hello! How can I help?"])))
        XCTAssertNil(ScreenFailure.parse(screen(["> hi", "⚠ quota low", "", "Here you go."])), "the agent went on after it")
        XCTAssertNil(ScreenFailure.parse(screen([])), "nothing sent yet")
    }
}

/// Real panes in desktop-native/internal/herdr/testdata/permission-screens
/// (see its README), read as desktop reads them (prompt_screens_test.go):
/// every client reads them the same way.
@MainActor
final class PermissionScreenTests: XCTestCase {
    private func fixture(_ name: String) throws -> String {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("desktop-native/internal/herdr/testdata/permission-screens/\(name)")
        return try String(contentsOf: url, encoding: .utf8)
    }

    private func command(_ name: String) throws -> String {
        var s = try fixture(name)
        if s.hasSuffix("\n") { s.removeLast() }
        return s
    }

    private func parsed(_ screen: String, file: StaticString = #filePath, line: UInt = #line) throws -> (PendingPrompt, PendingPrompt.Context) {
        let p = try XCTUnwrap(PendingPrompt.parse(ANSIText.strip(screen)), file: file, line: line)
        let c = try XCTUnwrap(p.context, "prompt \(p), no context", file: file, line: line)
        return (p, c)
    }

    private func bash(_ command: String, description: String? = nil) throws -> HerdrToolCall {
        var input: [String: JSONValue] = ["command": .string(command)]
        if let description { input["description"] = .string(description) }
        return try XCTUnwrap(HerdrToolCall(.object(["id": .string("t1"), "name": .string("Bash"), "input": .object(input)])))
    }

    /// The command on screen is the end of the whole one, row for row (the
    /// screen's start is cut off), and holds at least `min` rows.
    private func endsLike(_ got: String, _ whole: String, min: Int, file: StaticString = #filePath, line: UInt = #line) {
        let g = got.components(separatedBy: "\n")
        let w = whole.components(separatedBy: "\n").map { s -> String in
            var s = Substring(s)
            while s.last == " " { s.removeLast() }
            return String(s)
        }
        guard g.count >= min, g.count <= w.count else {
            return XCTFail("command has \(g.count) rows, want \(min)...\(w.count):\n\(got)", file: file, line: line)
        }
        let tail = Array(w.suffix(g.count))
        // The first row on screen may be the end of a row the terminal wrapped.
        XCTAssertTrue(tail[0].hasSuffix(g[0]), "first row \(g[0]) is not the end of \(tail[0])", file: file, line: line)
        XCTAssertEqual(Array(g.dropFirst()), Array(tail.dropFirst()), file: file, line: line)
    }

    /// The 2026-11-30 report: a heredoc taller than the pane, its title off
    /// the top; the card showed the question alone.
    func testScreenFromReport() throws {
        let (p, ctx) = try parsed(fixture("screenshot-2026-11-30-112x33.txt"))
        XCTAssertEqual(p.question, "Do you want to proceed?")
        XCTAssertEqual(p.options.map(\.label), ["Yes", "No"])
        XCTAssertTrue(p.cancel)
        XCTAssertTrue(ctx.clipped)
        XCTAssertEqual(ctx.title, "")
        XCTAssertNil(ctx.raw)
        let cmd = try XCTUnwrap(ctx.command)
        let whole = try command("heredoc.command")
        endsLike(cmd, whole, min: 20)
        XCTAssertTrue(cmd.contains(#"grep -n "^  const draw = () => {" internal/gui/assets/app.js | awk -F: '$1>11700'"#), cmd)
        XCTAssertTrue(cmd.contains("    const mt = pick.modelPicker && modelTag(tagFor(o.ref, o.tag));"), cmd)
        let note = "Claude Code can't be sure it read this command the way the shell will, so it can't rule out a dangerous removal. Read the command, and don't go ahead if you can't tell what it does."
        XCTAssertEqual(ctx.notes, [note])
        XCTAssertEqual(p.hints, "Esc to cancel · Tab to amend · ctrl+x ctrl+k twice to stop background agents")
        // The transcript's call has the whole command, its start included.
        let a = try XCTUnwrap(p.aligned(with: [bash(whole, description: "Patch app.js")]).context)
        XCTAssertEqual(a.command, whole)
        XCTAssertTrue(a.fromCall)
        XCTAssertEqual(a.title, "Bash command")
        XCTAssertEqual(a.notes, [note])
        XCTAssertEqual(a.detail, ["Patch app.js"])
        // A call whose command the screen's isn't part of stays out.
        let b = try XCTUnwrap(p.aligned(with: [bash("ls -la")]).context)
        XCTAssertFalse(b.fromCall)
        XCTAssertEqual(b.command, ctx.command)
    }

    /// 50 columns: words cut at the edge, Chinese, a tab, past the top.
    func testLongNarrow() throws {
        let (p, ctx) = try parsed(fixture("long-narrow-50x30.ansi"))
        XCTAssertEqual(p.options.count, 4)
        XCTAssertTrue(ctx.clipped)
        let cmd = try XCTUnwrap(ctx.command)
        let whole = try command("long.command")
        // A word cut at the right edge is one word again.
        for w in ["a-very-long-directory-name/with/many/nested/levels/and/a/file-name-that-goes-on.txt", "'s/说明/描述/g'", "rm -f /tmp/claude-501/long-out.tsv"] {
            XCTAssertTrue(cmd.contains(w), "\(w) not in:\n\(cmd)")
        }
        // The terminal shows the tab as a space; else row for row.
        endsLike(cmd, whole.replacingOccurrences(of: "\t", with: " "), min: 3)
        XCTAssertEqual(ctx.notes, ["sed command contains operations that require explicit approval (e.g., write commands, execute commands)"])
        XCTAssertEqual(p.hints, "Esc to cancel · Tab to amend")
        let a = try XCTUnwrap(p.aligned(with: [bash(whole)]).context)
        XCTAssertEqual(a.command, whole)
        XCTAssertTrue(a.fromCall)
    }

    /// The panel's rule is 39 rows above the question: all of it is read.
    func testWholePanel() throws {
        for name in ["heredoc-full-120x75.txt", "heredoc-full-120x75.ansi"] {
            let (p, ctx) = try parsed(fixture(name))
            XCTAssertFalse(ctx.clipped, name)
            XCTAssertEqual(ctx.title, "Bash command", name)
            XCTAssertEqual(ctx.command, try command("heredoc.command"), name)
            XCTAssertEqual(ctx.detail, [#"Tip: auto mode handles these prompts for you — choose "switch to auto mode" below"#, "Run the cmd.txt script verbatim"], name)
            XCTAssertEqual(ctx.notes, ["This command requires approval"], name)
            XCTAssertEqual(p.options.count, 4, name)
            XCTAssertEqual(p.hints, "Esc to cancel · Tab to amend", name)
        }
    }

    func testOverflow() throws {
        let (p, ctx) = try parsed(fixture("heredoc-overflow-112x33.txt"))
        XCTAssertTrue(ctx.clipped)
        XCTAssertEqual(p.options.count, 4)
        endsLike(try XCTUnwrap(ctx.command), try command("heredoc.command"), min: 20)
        XCTAssertEqual(ctx.notes, ["This command requires approval"])
    }

    func testNarrowCJK() throws {
        let (p, ctx) = try parsed(fixture("cjk-narrow-56x30.txt"))
        XCTAssertFalse(ctx.clipped)
        XCTAssertEqual(ctx.title, "Bash command")
        // One line, wrapped five times, some of it mid-phrase.
        XCTAssertEqual(ctx.command, try command("cjk.command"))
        XCTAssertEqual(ctx.detail, [#"Tip: auto mode handles these prompts for you — choose "switch to auto mode" below"#, "Run the narrow.txt command verbatim"])
        XCTAssertEqual(ctx.notes, ["This command requires approval"])
        XCTAssertEqual(p.options[1].label, "Yes, and don’t ask again for: printf *")
    }

    func testQuotedNote() throws {
        let (_, ctx) = try parsed(fixture("rm-note-100x40.ansi"))
        XCTAssertEqual(ctx.title, "Bash command")
        XCTAssertEqual(ctx.detail, ["Run the rm.txt command verbatim"])
        XCTAssertEqual(ctx.command, "d=$(mktemp -d /tmp/claude-501/prx.XXXX); cat > \"$d/a.txt\" <<EOF\nx ${HOME%/*} $(echo '\"';)\nEOF\nrm -rf \"$d\"/${X:-a}.txt \"$d\"")
        XCTAssertEqual(ctx.notes, ["Dangerous rm operation on possibly-empty variable path: \"$d\"/${X:-a}.txt in `rm -rf \"$d\"/${X:-a}.txt \"$d\"` (use a literal path: this check cannot verify part of this target)"])
    }

    /// Rows that read as no panel are kept as the screen shows them.
    func testRawFallback() throws {
        var (_, ctx) = try parsed("──────────────────────────────\n Quick safety check: do you trust\n this folder?\n\n   Security guide\n\n Trust it?\n ❯ 1. Yes\n   2. No")
        XCTAssertEqual(ctx.raw, "Quick safety check: do you trust\nthis folder?\n\n  Security guide")
        XCTAssertNil(ctx.command)
        (_, ctx) = try parsed("──────────────────────────────\n │ quoted first\n   odd   layout\n\n Do you want to proceed?\n ❯ 1. Yes\n   2. No")
        XCTAssertEqual(ctx.raw, "│ quoted first\n  odd   layout")
        XCTAssertNil(ctx.command)
        // Nothing above the question: nothing to show.
        XCTAssertNil(try XCTUnwrap(PendingPrompt.parse("Pick one\n❯ 1. Red\n  2. Blue")).context)
    }
}

/// Real agy panes in desktop-native/internal/herdr/testdata/agy-screens (see
/// its README), read as desktop reads them (prompt_agyscreens_test.go).
final class AgyScreenTests: XCTestCase {
    private func fixture(_ name: String) throws -> String {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("desktop-native/internal/herdr/testdata/agy-screens/\(name)")
        return try String(contentsOf: url, encoding: .utf8)
    }

    /// X: @Orz_C, 2026-12-08: idle agy's answer ended in "1. … 2. …" and
    /// the phone showed the two items as choices to pick.
    func testIdleAgyNumberedListIsNoQuestion() throws {
        for name in ["report-2026-12-08-idle-list.txt", "idle-list.txt"] {
            let s = try fixture(name)
            XCTAssertNil(PendingPrompt.parse(s), name)
            XCTAssertTrue(PendingPrompt.inputBoxShows(s), name)
            XCTAssertFalse(PendingPrompt.screenDialog(s), name)
            XCTAssertFalse(PendingPrompt.screenAsks(s), name)
        }
    }

    /// yetone, 2026-12-18: agy's quota dialog, a dim line under each choice,
    /// read as six choices, and the Chat view showed nothing.
    func testAgyQuotaDialogFoldsDetails() throws {
        let s = try fixture("quota-limit.txt")
        XCTAssertTrue(PendingPrompt.screenAsks(s))
        XCTAssertFalse(PendingPrompt.inputBoxShows(s))
        let p = try XCTUnwrap(PendingPrompt.parse(s))
        XCTAssertEqual(p.question, "Quota limit reached  (Google AI Ultra)")
        XCTAssertEqual(p.options.map(\.label), ["Add AI credits", "Switch model", "Not now"])
        XCTAssertEqual(p.options.map(\.detail), [
            "Purchase top-up credits in your browser",
            "Continue with another available model (/model)",
            "Wait until quota resets Dec 21 at 9:39 PM",
        ])
        XCTAssertEqual(p.cursor, 0)
        XCTAssertTrue(p.cancel)
    }

    func testAgyApprovalAndQuestionStillRead() throws {
        let approval = try fixture("approval.txt")
        let a = try XCTUnwrap(PendingPrompt.parse(approval))
        XCTAssertEqual(a.question, "Run this command?")
        XCTAssertEqual(a.options.map(\.label), [
            "Yes, run command",
            "Yes, and always allow in this conversation for commands that start with 'date +%s > stamp.txt'",
            "Yes, and always allow for commands that start with 'date +%s > stamp.txt' (Persist to settings.json)",
            "No, cancel",
        ])
        XCTAssertEqual(a.cursor, 0)
        let question = try fixture("question.txt")
        let q = try XCTUnwrap(PendingPrompt.parse(question))
        XCTAssertEqual(q.question, "Question 1/1: Do you prefer red or blue?")
        XCTAssertEqual(q.options.map(\.label), ["Red", "Blue", "Write-in..."])
        XCTAssertEqual(q.cursor, 0)
        XCTAssertFalse(PendingPrompt.inputBoxShows(approval))
        XCTAssertFalse(PendingPrompt.inputBoxShows(question))
    }

    /// X: @blankrezzz, 2026-12-13: agy 1.5.30 wraps a long choice back to
    /// the first column, or puts it all under its number (Chinese). The
    /// choices read their first row only, or the keys line as one more.
    func testAgyWrappedChoicesReadWhole() throws {
        let w = try XCTUnwrap(PendingPrompt.parse(try fixture("question-wrapped.txt")))
        XCTAssertEqual(w.question, "Question 1/1: Which database would you like to use?")
        XCTAssertEqual(w.options.map(\.label), [
            "(Recommended) PostgreSQL - A powerful, open-source object-relational database system known for reliability, feature robustness, and ACID compliance.",
            "SQLite - A lightweight, serverless, self-contained SQL database engine ideal for local storage, embedded apps, and small-to-medium workloads.",
            "MySQL - A widely used open-source relational database management system optimized for high-read web applications and broad ecosystem support.",
            "DuckDB - An in-process analytical SQL database management system designed for fast OLAP queries on structured data.",
            "Write-in...",
        ])
        XCTAssertEqual(w.cursor, 0)
        let c = try XCTUnwrap(PendingPrompt.parse(try fixture("question-cjk.txt")))
        XCTAssertEqual(c.question, "Question 1/1: 下一步先做哪件事？")
        XCTAssertEqual(c.options.map(\.label), [
            "(Recommended) 梳理当前工作区与代码结构：先快速浏览项目目录、关键配置文件与最近提交记录，明确当前上下文与待办事项。",
            "编写或运行自动化测试：针对核心模块补充单元测试或集成测试，并在合适的测试环境上运行验证，确保现有功能稳定可靠。",
            "排查并修复已知问题或性能瓶颈：定位近期出现的报错、边界情况或性能退化点，量化基线后再进行针对性的修复与优化。",
            "整理文档与发布准备：更新接口说明、使用指南或变更日志，检查配置与依赖项是否完整，为后续交付或合并做好准备。",
            "Write-in...",
        ])
        XCTAssertEqual(c.cursor, 0)
        XCTAssertTrue(PendingPrompt.screenDialog(try fixture("question-cjk.txt")))
        XCTAssertFalse(PendingPrompt.inputBoxShows(try fixture("question-cjk.txt")))
    }

    /// Discord: BigXiaXia, 2026-12-10: agy's multiple choice ticks a box
    /// with Space; Enter answers the question, so a pick skipped it.
    func testAgyMultipleChoiceTicksWithSpace() throws {
        let p = try XCTUnwrap(PendingPrompt.parse(try fixture("multi-question.txt")))
        XCTAssertEqual(p.question, "Question 1/2: Which fruits do you like?")
        XCTAssertEqual(p.options.map(\.label), ["Apple", "Banana", "Cherry", "Write-in..."])
        XCTAssertEqual(p.options.map(\.checked), [false, false, false, nil])
        XCTAssertEqual(p.cursor, 0)
        XCTAssertTrue(p.spaceToggles)
        XCTAssertEqual(p.toggleKey, "space")
        XCTAssertTrue(p.submitsByEnter)
        XCTAssertEqual(p.hints, "↑/↓ Navigate · → Next · space Toggle · enter Submit · esc Skip")
        let q = try XCTUnwrap(PendingPrompt.parse(try fixture("question.txt")))
        XCTAssertFalse(q.spaceToggles)
        XCTAssertEqual(q.toggleKey, "enter")
        XCTAssertFalse(q.submitsByEnter)
    }

    /// X: @_Orion0o, 2026-12-10: a subagent's call waits in agy's "┃"
    /// approval panel over its input box; the box read as no question up,
    /// and a message met herdr-core's "t13 is blocked (permission)".
    func testAgySubagentApprovalPanelIsAQuestion() throws {
        let s = try fixture("subagent-approval.txt")
        XCTAssertFalse(PendingPrompt.inputBoxShows(s))
        XCTAssertTrue(PendingPrompt.screenDialog(s))
        let p = try XCTUnwrap(PendingPrompt.parse(s))
        XCTAssertEqual(p.question, "self needs approval for Bash")
        XCTAssertEqual(p.options.map(\.label), ["Yes, approve", "No, deny"])
        XCTAssertNil(p.cursor)
        XCTAssertEqual(p.context?.title, "Bash")
        XCTAssertEqual(p.context?.command, "touch s5.txt")
        XCTAssertEqual(p.keys(of: "1"), [["ctrl+k"]])
        XCTAssertEqual(p.keys(of: "2"), [["alt+j"], ["2"], ["esc"]])

        // Without the subagents' list under the box, the same.
        let bare = s.replacingOccurrences(of: "  ● Agent(self: S5 Shell Runner)  Blocked · Bash · 6s\n", with: "")
        XCTAssertFalse(PendingPrompt.inputBoxShows(bare))
        XCTAssertEqual(PendingPrompt.parse(bare)?.question, "self needs approval for Bash")

        // The panel's words in a reply, not over the input box, ask nothing.
        let quoted = "┃ ctrl+k approve · alt+j manage\nthat is what it said.\n────────────────────\n> \n────────────────────\n? for shortcuts\n"
        XCTAssertNil(PendingPrompt.parse(quoted))
        XCTAssertTrue(PendingPrompt.inputBoxShows(quoted))
    }

    func testAgyFilePermissionStillReads() throws {
        let s = try fixture("file-permission.txt")
        let p = try XCTUnwrap(PendingPrompt.parse(s))
        XCTAssertEqual(p.question, "Allow creation of this file?")
        XCTAssertEqual(p.options.count, 3)
        XCTAssertEqual(p.cursor, 0)
        XCTAssertNil(p.keys(of: "1"))
        XCTAssertFalse(PendingPrompt.inputBoxShows(s))
    }

    func testHcBlockedRefusalIsKnown() {
        XCTAssertTrue(AgentError(message: "t13 is blocked (permission)").agentBlocked)
        XCTAssertTrue(AgentError(message: "whatever", code: "agent_blocked").agentBlocked)
        XCTAssertFalse(AgentError(message: "pane not found").agentBlocked)
    }

    func testListAboveInputBoxIsTranscript() {
        let rule = String(repeating: "─", count: 40)
        // A message sent as a list sits under a rule with a ">" before it, like a cursor.
        XCTAssertNil(PendingPrompt.parse(["> 1. fix the build", "  2. ship it", "", "● Done.", "", rule, "> ", rule, "? for shortcuts"].joined(separator: "\n")))
    }

    func testListWithTextUnderItWantsAMenusMarks() {
        XCTAssertNil(PendingPrompt.parse(["Steps:", "1. Build", "2. Test", "", "Both pass on CI.", "› Write tests for @filename", "  ⏎ send"].joined(separator: "\n")))
        XCTAssertEqual(PendingPrompt.parse(["Pick one:", "1. Build", "2. Test"].joined(separator: "\n"))?.options.count, 2)
        XCTAssertEqual(PendingPrompt.parse(["Pick one:", "1. Build", "2. Test", "", "Note.", "Enter to select · Esc to cancel"].joined(separator: "\n"))?.options.count, 2)
    }
}

/// omp 19.4.8's /switch sheet as tmux drew it, in
/// desktop-native/internal/herdr/testdata/omp-switch-screens, read as
/// desktop reads it (prompt_ompswitch_test.go) (X: @Orz_C).
final class OmpSwitchScreenTests: XCTestCase {
    private func fixture(_ name: String) throws -> String {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("desktop-native/internal/herdr/testdata/omp-switch-screens/\(name)")
        return try String(contentsOf: url, encoding: .utf8)
    }

    func testSwitchSheetIsAPicker() throws {
        let all = [
            "anthropic/claude-haiku-5-5",
            "openai/gpt-5.6-sol",
            "anthropic/claude-opus-5-5 ✓",
            "anthropic/claude-sonnet-5-5",
            "anthropic/claude-fable-5-2",
            "anthropic/claude-mythos-5-2",
        ]
        let cases: [(String, Int, [String])] = [
            ("cursor-on-current.txt", 2, all),
            ("cursor-on-recent.txt", 0, all),
            ("narrow.txt", 0, all),
            ("query.txt", 0, [
                "anthropic/claude-sonnet-5-5",
                "anthropic/claude-sonnet-5",
                "anthropic/claude-sonnet-4-6",
                "anthropic/claude-sonnet-4-5-20250929",
                "anthropic/claude-sonnet-4-5",
            ]),
        ]
        for (name, cursor, want) in cases {
            let s = try fixture(name)
            XCTAssertTrue(PendingPrompt.screenDialog(s), name)
            XCTAssertTrue(PendingPrompt.screenAsks(s), name)
            let p = try XCTUnwrap(PendingPrompt.parse(s), name)
            XCTAssertTrue(p.bare, name)
            XCTAssertTrue(p.cancel, name)
            XCTAssertEqual(p.cursor, cursor, name)
            XCTAssertEqual(p.question, "Switch Model", name)
            XCTAssertEqual(p.options.map(\.label), want, name)
            // The rule between the recent models and the rest is no row to
            // omp's cursor: ↑/↓ go by the models alone.
            XCTAssertEqual(p.steps(to: p.row(ofOption: 3)), 3 - cursor, name)
        }
    }

    /// The sheet closed, its rows above the input box, is no question.
    func testClosedSheetIsNoQuestion() throws {
        var lines = try fixture("query.txt").components(separatedBy: "\n")
        while lines.last?.isEmpty == true { lines.removeLast() }
        lines += ["", "─────", " > ", "─────"]
        XCTAssertNil(PendingPrompt.ompSwitchSheet(lines))
    }
}

final class GrokAndWorkspaceMachineTests: XCTestCase {
    func testFoldSpacesKeepsRemoteMachinesSeparate() throws {
        let json: JSONValue = .object([
            "workspaces": .array([
                .object(["workspace_id": .string("hc:a"), "label": .string("biny"), "tab_count": .number(2)]),
                .object(["workspace_id": .string("hc:b"), "label": .string("biny"), "tab_count": .number(1), "machine": .string("mac2")]),
                .object(["workspace_id": .string("hc:c"), "label": .string("biny"), "tab_count": .number(3), "machine": .string("mac2")]),
            ])
        ])
        let snap = HerdrSnapshot(json)
        XCTAssertEqual(snap.workspaces.count, 2)
        XCTAssertEqual(snap.workspaces[0].id, "hc:a")
        XCTAssertNil(snap.workspaces[0].machine)
        XCTAssertEqual(snap.workspaces[0].title, "biny")
        XCTAssertEqual(snap.workspaces[1].id, "hc:c")
        XCTAssertEqual(snap.workspaces[1].machine, "mac2")
        XCTAssertEqual(snap.workspaces[1].tabCount, 4)
        XCTAssertEqual(snap.workspaces[1].title, "biny · mac2")
        XCTAssertTrue(snap.hasRemoteMachine)
        let faces = WorkspaceFace.all(snap, muted: [], sort: .herdr)
        XCTAssertNil(faces[1].machine)
        XCTAssertEqual(faces[2].machine, "mac2")
    }

    func testColonSGRAndAPCStripping() {
        let raw = "\u{1B}_Ga=d;\u{1B}\\\u{1B}[38:2::225:100:50;48:2::20:20:20mhello\u{1B}[0m"
        XCTAssertEqual(ANSIText.strip(raw), "hello")
        let parsed = ANSIText.parse(raw)
        XCTAssertEqual(String(parsed.characters), "hello")
        XCTAssertNotNil(parsed.runs.first?.foregroundColor)
        XCTAssertNotNil(parsed.runs.first?.backgroundColor)
    }

    func testGrokTrustHotkeyPrompt() throws {
        let screen = [
            "Do you trust the contents of this directory?",
            "/private/tmp/biny",
            "Grok Build may run or modify contents in this directory,",
            "                 posing security risks.",
            "",
            "             Yes, proceed                 y",
            "             No, quit                     n",
        ].joined(separator: "\n")
        let p = try XCTUnwrap(PendingPrompt.parse(screen))
        XCTAssertEqual(p.question, "Do you trust the contents of this directory?")
        XCTAssertEqual(p.options.map(\.label), ["Yes, proceed", "No, quit"])
        XCTAssertEqual(p.keys(of: "1"), [["y"]])
        XCTAssertEqual(p.keys(of: "2"), [["n"]])
        XCTAssertEqual(p.context?.detail.first, "/private/tmp/biny")
    }
}

final class OmpApprovalTests: XCTestCase {
    private func fixture(_ name: String) throws -> String {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("desktop-native/internal/herdr/testdata/omp-approval-screens/\(name)")
        return try String(contentsOf: url, encoding: .utf8)
    }

    func testOmpApprovalFixturesAndAlign() throws {
        let shot = try fixture("bash-screenshot.txt")
        XCTAssertTrue(PendingPrompt.screenDialog(shot))
        XCTAssertTrue(PendingPrompt.screenAsks(shot))
        XCTAssertFalse(PendingPrompt.inputBoxShows(shot))
        let p = try XCTUnwrap(PendingPrompt.parse(shot))
        XCTAssertEqual(p.question, "Allow tool: bash")
        XCTAssertTrue(p.bare)
        XCTAssertTrue(p.cancel)
        XCTAssertEqual(p.cursor, 0)
        XCTAssertEqual(p.options.map(\.label), ["Approve", "Approve bash for this session", "Deny"])
        XCTAssertEqual(p.context?.command, #"git log -n 15 --oneline; echo "---"; ls -la"#)
        XCTAssertNil(p.context?.raw)
        XCTAssertNil(PendingPrompt.dividerColumn(shot.components(separatedBy: "\n")))
        XCTAssertEqual(AgentsModel.notificationKeys(allow: true, seen: p, now: p), ["enter"])
        XCTAssertEqual(AgentsModel.notificationKeys(allow: false, seen: p, now: p), ["down", "down", "enter"])

        let narrow = try XCTUnwrap(PendingPrompt.parse(try fixture("narrow-bash.txt")))
        let whole = #"git log -n 15 --oneline; echo "---"; ls -la --color=auto"#
        let bash = try XCTUnwrap(HerdrToolCall(.object(["id": .string("c1"), "name": .string("Bash"), "input": .object(["command": .string(whole)])])))
        let aligned = narrow.aligned(with: [bash])
        XCTAssertEqual(aligned.context?.command, whole)
        XCTAssertEqual(aligned.context?.fromCall, true)
        XCTAssertTrue(narrow.isSameSubject(as: aligned))

        let grants = try XCTUnwrap(PendingPrompt.parse(try fixture("grants.txt")))
        XCTAssertEqual(grants.question, "Allow tool: write")
        XCTAssertEqual(grants.options.map(\.label), ["Remember across sessions", "Approve Directory: ~/src", "Approve File", "Approve Once", "Deny"])
        XCTAssertEqual(grants.options[0].checked, false)
        XCTAssertEqual(grants.cursor, 3)

        let strict = try XCTUnwrap(PendingPrompt.parse(try fixture("strict.txt")))
        XCTAssertNil(strict.cursor)
        XCTAssertEqual(strict.keys(of: "1"), [["ctrl+q"]])
        XCTAssertEqual(strict.keys(of: "2"), [["esc"]])
        XCTAssertEqual(strict.context?.command, "rm -rf /tmp/test-dir")
        XCTAssertEqual(strict.context?.notes, ["Critical command pattern matched"])
        XCTAssertEqual(AgentsModel.notificationKeys(allow: true, seen: strict, now: strict), ["ctrl+q"])
        XCTAssertEqual(AgentsModel.notificationKeys(allow: false, seen: strict, now: strict), ["esc"])

        let drafting = try XCTUnwrap(PendingPrompt.parse(try fixture("drafting.txt")))
        XCTAssertNil(drafting.cursor)
        XCTAssertEqual(drafting.keys(of: "1"), [["ctrl+q"]])
        XCTAssertEqual(drafting.keys(of: "2"), [["enter"]])

        for name in ["ascii.txt", "nerd.txt"] {
            let s = try fixture(name)
            XCTAssertTrue(PendingPrompt.screenDialog(s), name)
            let parsed = try XCTUnwrap(PendingPrompt.parse(s), name)
            XCTAssertEqual(parsed.question, "Allow tool: bash", name)
            XCTAssertEqual(parsed.context?.command, "ls -la", name)
        }

        let scroll = try XCTUnwrap(PendingPrompt.parse(try fixture("scrollbar.txt")))
        let raw = try XCTUnwrap(scroll.context?.raw)
        XCTAssertFalse(raw.contains("█"))
        XCTAssertFalse(raw.contains("│"))
        XCTAssertTrue(raw.contains("Command:\n  ✓ step 1 (allowed: rule)"))
    }
}
