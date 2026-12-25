import SwiftUI
import UIKit
import XCTest
@testable import Biny

/// The newest exchange in a chat is held at least the reading area tall
/// (ChatView's "hold"), so every row in it is offered that height. The
/// herdr and routine cards' tiles took `maxHeight: .infinity` to match each
/// other's height, and swallowed the whole leftover: a herdr card under a
/// short reply stood most of a screen tall, its tiles blank below the
/// first line (iPhone screenshot, 2026-11-05).
@MainActor
final class PersonalCardHeightTests: XCTestCase {
    private final class Box { var height: CGFloat = 0 }

    /// The card's height when its row is offered `offered` points, the way
    /// the hold offers it.
    private func height<V: View>(of card: V, offered: CGFloat, shot: String? = nil) throws -> CGFloat {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let box = Box()
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 393, height: 852)
        window.rootViewController = UIHostingController(rootView: ScrollView {
            ZStack(alignment: .top) {
                Color.clear.frame(height: offered)
                VStack(alignment: .leading, spacing: 16) {
                    Text("A short reply.")
                    card.onGeometryChange(for: CGFloat.self) { $0.size.height } action: { box.height = $0 }
                }
            }
        }
        .environment(\.personalChat, true)
        .environment(AppModel()))
        window.makeKeyAndVisible()
        RunLoop.main.run(until: Date().addingTimeInterval(0.5))
        window.layoutIfNeeded()
        if let shot {
            let img = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }
            try? FileManager.default.createDirectory(atPath: "/tmp/apcard", withIntermediateDirectories: true)
            try? img.pngData()?.write(to: URL(fileURLWithPath: "/tmp/apcard/\(shot).png"))
        }
        window.isHidden = true
        return box.height
    }

    func testHerdrCardKeepsItsHeightUnderTheHold() throws {
        let card = PersonalHerdrCard(made: HerdrChatMade(paneID: "w1:p1", agent: "codex", workspace: "biny", reused: false))
        let natural = try height(of: card, offered: 0)
        let held = try height(of: card, offered: 1600)
        print("CARDH herdr natural=\(natural) held=\(held)")
        XCTAssertGreaterThan(natural, 40)
        XCTAssertLessThan(natural, 90)
        XCTAssertEqual(held, natural, accuracy: 1)
    }

    func testRoutineCardKeepsItsHeightUnderTheHold() throws {
        let card = PersonalRoutineCard(made: RoutineMade(id: "r1", name: "Morning brief", kind: .cron, schedule: "0 8 * * *"))
        let natural = try height(of: card, offered: 0)
        let held = try height(of: card, offered: 1600)
        print("CARDH routine natural=\(natural) held=\(held)")
        XCTAssertGreaterThan(natural, 60)
        XCTAssertLessThan(natural, 260)
        XCTAssertEqual(held, natural, accuracy: 1)
    }

    // An approval's message says in one line what is held; the whole call
    // (here a PR body in a heredoc, with its own fence and a long line) opens
    // from Details under it. The card used to paste the call in a fence: a
    // screen tall, and an inner ``` broke out of it.
    private static let script = "Open PR: cd /tmp/biny && cat > /tmp/body.md <<'EOF'\n## 问题\n\n```\nNo Picture yet\n```\n\n" + String(repeating: "侧栏一直开着占掉半个屏幕", count: 12) + "\nEOF"

    private func approval(status: String = "pending") -> ChatMessage {
        ChatMessage(.object([
            "id": "a1", "threadId": "main",
            "message": .object(["role": "assistant", "parts": .array([.object([
                "type": "text", "state": "done",
                "text": "**Needs your OK:** Fix the sidebar wants to send messages or email as you.\n\nOpen PR\n\nApprove or decline here, or just tell me. (request a1) @[Open the run](biny://thread/run1)",
            ])])]),
            "metadata": .object(["personal": .object([
                "type": "approval", "approvalId": "a1", "status": .string(status), "threadId": "run1", "category": "send",
                "action": .string(Self.script),
            ])]),
        ]))!
    }

    func testApprovalNoticeReadsTheActionFromMetadata() throws {
        let notice = try XCTUnwrap(PersonalNotice(approval().metadata.raw["personal"]))
        XCTAssertEqual(notice.action, Self.script)
        XCTAssertNil(PersonalNotice(.object(["type": "approval", "action": ""]))?.action)
    }

    func testApprovalCardStaysShortUnderTheHold() throws {
        let row = MessageRow(message: approval(), isLast: false, generating: false)
        let natural = try height(of: row, offered: 0, shot: "approval-row")
        let held = try height(of: row, offered: 1600)
        print("CARDH approval natural=\(natural) held=\(held)")
        // Title, one line, the request line, Details and the buttons.
        XCTAssertLessThan(natural, 340)
        XCTAssertEqual(held, natural, accuracy: 1)
    }

    func testDetailsFoldsTheWholeCall() throws {
        let notice = try XCTUnwrap(PersonalNotice(approval().metadata.raw["personal"]))
        let folded = try height(of: PersonalNoticeBar(notice: notice), offered: 0)
        let open = try height(of: PersonalNoticeBar(notice: notice, showsAction: true), offered: 0, shot: "approval-open")
        let decided = try height(of: PersonalNoticeBar(notice: try XCTUnwrap(PersonalNotice(approval(status: "approved").metadata.raw["personal"]))), offered: 0)
        print("CARDH bar folded=\(folded) open=\(open) decided=\(decided)")
        XCTAssertLessThan(folded, 80)
        XCTAssertLessThan(decided, 60)
        // Opened, the call is all there, wrapped (eight lines and more), not
        // one clipped line or an empty box.
        XCTAssertGreaterThan(open, folded + 8 * 14)
    }
}
