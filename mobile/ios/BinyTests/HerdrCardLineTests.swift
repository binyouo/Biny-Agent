import SwiftUI
import UIKit
import XCTest
@testable import Biny

/// `biny herdr send` refuses a chat mid-turn, so Biny had no way to give the
/// user the card that opens it (2026-11-28). `biny herdr card --pane P`
/// prints the line with no verb; the card reads it, marked shown.
@MainActor
final class HerdrCardLineTests: XCTestCase {
    func testCardOnlyLineIsACard() {
        let out = [
            "✅ Herdr chat: w2:p7J [claude] in \"biny\" — Fix login timeout",
            "Status: working — Editing auth.ts",
            "\u{1B}[32m✅ Herdr chat:\u{1B}[0m w2:p7J [claude] in \"biny\" — Fix login timeout",
        ].joined(separator: "\n")
        let made = HerdrChatMade.parse(out)
        XCTAssertEqual(made, [HerdrChatMade(paneID: "w2:p7J", agent: "claude", workspace: "biny", reused: true, shown: true)])
        let remote = HerdrChatMade.parse("✅ Herdr chat: w1:p3 [codex] in \"game\" on \"Home PC\" (0123456789abcdef) — Bake")
        XCTAssertEqual(remote.first?.paneID, "w1:p3")
        XCTAssertEqual(remote.first?.shown, true)
        XCTAssertEqual(HerdrChatMade.parse("Herdr chat · biny · 2m ago — fix it"), [])
    }

    func testNewAndSendLinesStayAsTheyWere() {
        XCTAssertEqual(HerdrChatMade.parse("✅ Herdr chat started: w2:p31 [claude] in \"biny\""),
                       [HerdrChatMade(paneID: "w2:p31", agent: "claude", workspace: "biny", reused: false)])
        XCTAssertEqual(HerdrChatMade.parse("Herdr chat continued: w1:p2 [pi] in \"Eragon_s\""),
                       [HerdrChatMade(paneID: "w1:p2", agent: "pi", workspace: "Eragon_s", reused: true)])
    }

    /// For the eye: a shown card over a working chat, both appearances.
    func testShownCardShot() throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let dir = "/tmp/herdr-card-shown"
        try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let pane = HerdrPane(.object([
            "pane_id": "w2:p7J", "workspace_id": "w2", "tab_id": "t7",
            "cwd": "/Users/me/workspace/projects/biny", "agent": "claude", "turn_title": "Fixing the login timeout", "agent_status": "working",
        ]))
        for style in [UIUserInterfaceStyle.dark, .light] {
            let window = UIWindow(windowScene: scene)
            window.overrideUserInterfaceStyle = style
            window.frame = CGRect(x: 0, y: 0, width: 393, height: 400)
            window.rootViewController = UIHostingController(rootView: VStack(alignment: .leading, spacing: 14) {
                HerdrCardFace(made: HerdrChatMade.parse("✅ Herdr chat: w2:p7J [claude] in \"biny\" — Fix login timeout")[0], pane: pane, gone: false)
                HerdrCardFace(made: HerdrChatMade(paneID: "w2:p8", agent: "codex", workspace: "biny", reused: false), pane: nil, gone: false)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 16)
            .padding(.top, 20)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Theme.Personal.page)
            .environment(\.personalChat, true)
            .environment(AppModel()))
            window.makeKeyAndVisible()
            RunLoop.main.run(until: Date().addingTimeInterval(0.5))
            window.layoutIfNeeded()
            let img = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }
            try? img.pngData()?.write(to: URL(fileURLWithPath: "\(dir)/\(style == .dark ? "dark" : "light").png"))
            window.isHidden = true
        }
    }
}
