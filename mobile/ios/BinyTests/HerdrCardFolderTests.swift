import SwiftUI
import UIKit
import XCTest
@testable import Biny

/// The herdr card's Workspace tile said `~/workspa...rojects/biny` under
/// "biny": the path cut in the middle of two words, and saying nothing the
/// name above it didn't (iPhone screenshot, 2026-11-07). The tile now names
/// the folder only when the workspace's name doesn't, and never cuts it.
@MainActor
final class HerdrCardFolderTests: XCTestCase {
    func testFolderIsNamedOnlyWhenTheWorkspaceDoesNot() {
        XCTAssertNil(HerdrChatMade.folder(cwd: "/Users/me/workspace/projects/biny", workspace: "biny"))
        XCTAssertNil(HerdrChatMade.folder(cwd: "/Users/me/workspace/projects/Biny/", workspace: "biny"))
        XCTAssertNil(HerdrChatMade.folder(cwd: nil, workspace: "biny"))
        XCTAssertNil(HerdrChatMade.folder(cwd: "", workspace: "biny"))
        XCTAssertEqual(HerdrChatMade.folder(cwd: "/Users/me/workspace/projects/biny-wt-chip-herdr", workspace: "biny"), "biny-wt-chip-herdr")
        XCTAssertEqual(HerdrChatMade.folder(cwd: "/Users/me", workspace: "biny"), "~")
        XCTAssertEqual(HerdrChatMade.folder(cwd: "/home/me/", workspace: "biny"), "~")
        XCTAssertEqual(HerdrChatMade.folder(cwd: "/", workspace: "biny"), "/")
    }

    private static func pane(cwd: String, title: String) -> HerdrPane? {
        HerdrPane(.object([
            "pane_id": "w1:p1", "workspace_id": "w1", "tab_id": "t1",
            "cwd": .string(cwd), "agent": "claude", "turn_title": .string(title), "agent_status": "working",
        ]))
    }

    private static let cases: [(name: String, workspace: String, cwd: String, title: String)] = [
        ("same", "biny", "/Users/me/workspace/projects/biny", "修复右侧竖排图标栏重叠"),
        ("other", "biny", "/Users/me/workspace/projects/biny-wt-chip-herdr", "Fix the session chip opening the wrong herdr pane after a reconnect"),
        ("long", "biny-native-desktop-rewrite", "/Users/me/.cache/biny-native-desktop-mygo-rewrite", "把桌面端原生重写版本的设置页面和 Electron 版本逐项对齐，包括快捷键、代理和语音设置的所有子页面"),
    ]

    /// Screenshots for the eye: narrow + AX1, both appearances.
    func testCardsReadWholeOnNarrowAndLargeText() throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let dir = "/tmp/herdr-card"
        try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        for (width, size) in [(320.0, DynamicTypeSize.accessibility1), (375, .large), (393, .large)] {
            for style in [UIUserInterfaceStyle.dark, .light] {
                let window = UIWindow(windowScene: scene)
                window.overrideUserInterfaceStyle = style
                window.frame = CGRect(x: 0, y: 0, width: width, height: 900)
                window.rootViewController = UIHostingController(rootView: VStack(alignment: .leading, spacing: 14) {
                    ForEach(Self.cases, id: \.name) { c in
                        HerdrCardFace(made: HerdrChatMade(paneID: "w1:p1", agent: "claude", workspace: c.workspace, reused: false),
                                      pane: Self.pane(cwd: c.cwd, title: c.title), gone: false)
                    }
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 16)
                .padding(.top, 20)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Theme.Personal.page)
                .environment(\.personalChat, true)
                .environment(\.dynamicTypeSize, size)
                .environment(AppModel()))
                window.makeKeyAndVisible()
                RunLoop.main.run(until: Date().addingTimeInterval(0.5))
                window.layoutIfNeeded()
                let img = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }
                let name = "\(Int(width))-\(style == .dark ? "dark" : "light")-\(size == .large ? "default" : "ax1")"
                try? img.pngData()?.write(to: URL(fileURLWithPath: "\(dir)/\(name).png"))
                window.isHidden = true
            }
        }
    }
}
