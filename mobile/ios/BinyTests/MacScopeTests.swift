import XCTest
@testable import Biny

/// What the phone keeps per paired computer (MacScope): unsent messages,
/// drafts and the picked model of one computer never show for another.
final class MacScopeTests: XCTestCase {
    private var defaults: UserDefaults!
    private let suite = "MacScopeTests"

    override func setUp() {
        super.setUp()
        UserDefaults().removePersistentDomain(forName: suite)
        defaults = UserDefaults(suiteName: suite)
    }

    override func tearDown() {
        UserDefaults().removePersistentDomain(forName: suite)
        super.tearDown()
    }

    func testKeyAppendsTheComputer() {
        XCTAssertEqual(MacScope.key("chat.outbox", "mac-a"), "chat.outbox.mac-a")
        XCTAssertEqual(MacScope.key("chat.outbox", nil), "chat.outbox")
        XCTAssertEqual(MacScope.key("chat.outbox", ""), "chat.outbox")
    }

    func testOutboxIsKeptPerComputer() {
        SendOutbox.put("t1", id: "o1", text: "for A", mac: "a", defaults: defaults)
        SendOutbox.put("t1", id: "o2", text: "for B", mac: "b", defaults: defaults)
        XCTAssertEqual(SendOutbox.entries("t1", mac: "a", defaults: defaults).map(\.text), ["for A"])
        XCTAssertEqual(SendOutbox.entries("t1", mac: "b", defaults: defaults).map(\.text), ["for B"])

        // B acknowledging its message leaves A's waiting for A.
        SendOutbox.remove("t1", id: "o2", mac: "b", defaults: defaults)
        XCTAssertTrue(SendOutbox.entries("t1", mac: "b", defaults: defaults).isEmpty)
        XCTAssertEqual(SendOutbox.entries("t1", mac: "a", defaults: defaults).map(\.id), ["o1"])

        // An id from one computer removes nothing on another.
        SendOutbox.remove("t1", id: "o1", mac: "b", defaults: defaults)
        XCTAssertEqual(SendOutbox.entries("t1", mac: "a", defaults: defaults).map(\.id), ["o1"])
    }

    // A message sent from a new chat is on disk before the chat exists on
    // the computer; it follows the chat to its id (Discord: pancras.lu.xox).
    func testOutboxFollowsADraftToItsChat() {
        SendOutbox.put("draft-1", id: "o1", text: "a long message", mac: "a", defaults: defaults)
        SendOutbox.rename("draft-1", to: "t9", mac: "a", defaults: defaults)
        XCTAssertTrue(SendOutbox.entries("draft-1", mac: "a", defaults: defaults).isEmpty)
        XCTAssertEqual(SendOutbox.entries("t9", mac: "a", defaults: defaults).map(\.text), ["a long message"])
        // Nothing for the draft: nothing moves.
        SendOutbox.rename("draft-2", to: "t9", mac: "a", defaults: defaults)
        XCTAssertEqual(SendOutbox.entries("t9", mac: "a", defaults: defaults).map(\.id), ["o1"])
    }

    func testDraftsAreKeptPerComputer() {
        ComposerDrafts.save("t1", "half a thought", mac: "a", defaults: defaults)
        XCTAssertEqual(ComposerDrafts.load("t1", mac: "a", defaults: defaults), "half a thought")
        XCTAssertNil(ComposerDrafts.load("t1", mac: "b", defaults: defaults))
        ComposerDrafts.save("t1", "  ", mac: "a", defaults: defaults)
        XCTAssertNil(ComposerDrafts.load("t1", mac: "a", defaults: defaults))
    }

    func testLegacyValuesMoveIntoTheActiveComputerOnce() throws {
        // Written before stores were per computer: the bare keys.
        SendOutbox.put("t1", id: "o1", text: "old unsent", mac: nil, defaults: defaults)
        ComposerDrafts.save("t1", "old draft", mac: nil, defaults: defaults)
        defaults.set("anthropic:claude", forKey: "composer.model")
        defaults.set("high", forKey: "composer.effort")
        defaults.set("w2", forKey: "agents.workspace")

        MacScope.adoptLegacy(into: "a", defaults: defaults)

        XCTAssertEqual(SendOutbox.entries("t1", mac: "a", defaults: defaults).map(\.text), ["old unsent"])
        XCTAssertEqual(ComposerDrafts.load("t1", mac: "a", defaults: defaults), "old draft")
        XCTAssertEqual(defaults.string(forKey: "composer.model.a"), "anthropic:claude")
        XCTAssertEqual(defaults.string(forKey: "composer.effort.a"), "high")
        XCTAssertEqual(defaults.string(forKey: "agents.workspace.a"), "w2")
        for base in MacScope.scopedKeys { XCTAssertNil(defaults.object(forKey: base), base) }

        // The next computer gets nothing of A's.
        MacScope.adoptLegacy(into: "b", defaults: defaults)
        XCTAssertTrue(SendOutbox.entries("t1", mac: "b", defaults: defaults).isEmpty)
        XCTAssertNil(defaults.string(forKey: "composer.model.b"))
    }

    func testAComputersOwnValueWinsOverALegacyOne() {
        defaults.set("mine", forKey: "composer.model.a")
        defaults.set("legacy", forKey: "composer.model")
        MacScope.adoptLegacy(into: "a", defaults: defaults)
        XCTAssertEqual(defaults.string(forKey: "composer.model.a"), "mine")
        XCTAssertNil(defaults.object(forKey: "composer.model"))
    }

    func testForgettingAComputerDropsOnlyItsValues() {
        SendOutbox.put("t1", id: "o1", text: "A", mac: "a", defaults: defaults)
        SendOutbox.put("t1", id: "o2", text: "B", mac: "b", defaults: defaults)
        defaults.set("m", forKey: "composer.model.a")
        MacScope.forget("a", defaults: defaults)
        XCTAssertTrue(SendOutbox.entries("t1", mac: "a", defaults: defaults).isEmpty)
        XCTAssertNil(defaults.object(forKey: "composer.model.a"))
        XCTAssertEqual(SendOutbox.entries("t1", mac: "b", defaults: defaults).map(\.text), ["B"])
    }
}
