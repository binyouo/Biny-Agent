import XCTest
@testable import Biny

final class WidgetRouteTests: XCTestCase {
    func testWidgetActionURLRoundTrip() {
        for action in BinyWidgetAction.allCases {
            XCTAssertEqual(BinyWidgetAction.parse(action.url), action, "failed round-trip for \(action)")
        }
        XCTAssertEqual(BinyWidgetAction.newChat.url.absoluteString, "biny://widget/new-chat")
        XCTAssertEqual(BinyWidgetAction.personalChat.url.absoluteString, "biny://widget/personal")
        XCTAssertEqual(BinyWidgetAction.voiceChat.url.absoluteString, "biny://widget/voice")
        XCTAssertEqual(BinyWidgetAction.agents.url.absoluteString, "biny://widget/agents")
    }

    func testWidgetActionParseNormalizesCaseAndTrailingSlash() throws {
        let upper = try XCTUnwrap(URL(string: "BINY://WIDGET/New-Chat/"))
        XCTAssertEqual(BinyWidgetAction.parse(upper), .newChat)

        let query = try XCTUnwrap(URL(string: "biny://widget/voice?source=lock"))
        XCTAssertEqual(BinyWidgetAction.parse(query), .voiceChat)
    }

    func testWidgetActionParseRejectsInvalidURLs() throws {
        let invalid = [
            "https://example.com/widget/new-chat",
            "biny://thread/new-chat",
            "biny://widget",
            "biny://widget/",
            "biny://widget/unknown",
            "biny://widget/new-chat/extra",
            "biny://share",
        ]
        for raw in invalid {
            let url = try XCTUnwrap(URL(string: raw))
            XCTAssertNil(BinyWidgetAction.parse(url), "expected nil for \(raw)")
        }
    }

    func testWidgetActionIntentMappingAndPersonalTargetFlag() {
        XCTAssertEqual(BinyWidgetAction.newChat.intentAction, .newChat)
        XCTAssertEqual(BinyWidgetAction.personalChat.intentAction, .personalChat)
        XCTAssertEqual(BinyWidgetAction.voiceChat.intentAction, .voiceChat)
        XCTAssertEqual(BinyWidgetAction.agents.intentAction, .agents)

        XCTAssertFalse(PendingIntent.Action.newChat.targetsPersonal)
        XCTAssertFalse(PendingIntent.Action.agents.targetsPersonal)
        XCTAssertTrue(PendingIntent.Action.personalChat.targetsPersonal)
        XCTAssertTrue(PendingIntent.Action.voiceChat.targetsPersonal)
        XCTAssertTrue(PendingIntent.Action.send("hi").targetsPersonal)
    }
}
