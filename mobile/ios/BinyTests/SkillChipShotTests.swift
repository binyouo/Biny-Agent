import SwiftUI
import UIKit
import XCTest
@testable import Biny

/// A skill picked with `/` on the desktop (`<pdf>` + slashSelectedSkills)
/// drawn in the user bubble as a wand and the name: screenshots for the eye.
@MainActor
final class SkillChipShotTests: XCTestCase {
    private static func message(_ id: String, _ text: String, skills: [String]) -> ChatMessage {
        ChatMessage(.object([
            "id": .string(id), "threadId": "t1", "createdAt": "2026-11-20T08:00:00Z",
            "metadata": .object(["slashSelectedSkills": .array(skills.map { .object(["id": .string("s-" + $0), "name": .string($0)]) })]),
            "message": .object(["role": "user", "parts": .array([.object(["type": "text", "text": .string(text)])])]),
        ]))!
    }

    func testSkillChipShots() throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let dir = "/tmp/skill-chip"
        try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let rows = [
            Self.message("m1", "<pdf> 总结一下这个文件", skills: ["pdf"]),
            Self.message("m2", "Use <docx> to rewrite this, then export with <pdf> please", skills: ["docx", "pdf"]),
            Self.message("m3", "<pdf> hi, and a <div> stays as text", skills: ["pdf"]),
        ]
        for style in [UIUserInterfaceStyle.light, .dark] {
            let window = UIWindow(windowScene: scene)
            window.overrideUserInterfaceStyle = style
            window.frame = CGRect(x: 0, y: 0, width: 393, height: 360)
            window.rootViewController = UIHostingController(rootView: VStack(spacing: 12) {
                ForEach(rows) { MessageRow(message: $0, isLast: false, generating: false) }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 16)
            .padding(.top, 20)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Theme.Personal.page)
            .environment(\.personalChat, true))
            window.makeKeyAndVisible()
            RunLoop.main.run(until: Date().addingTimeInterval(0.5))
            window.layoutIfNeeded()
            let img = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }
            try? img.pngData()?.write(to: URL(fileURLWithPath: "\(dir)/skill-\(style == .dark ? "dark" : "light").png"))
            window.isHidden = true
        }
    }
}
