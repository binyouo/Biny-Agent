import XCTest
@testable import Biny

final class SteeringDeliveryTests: XCTestCase {
    private func msg(_ id: String, role: String, meta: [String: JSONValue] = [:]) -> ChatMessage {
        ChatMessage(.object([
            "id": .string(id),
            "threadId": "t1",
            "message": .object([
                "role": .string(role),
                "parts": .array([.object(["type": "text", "text": "hi"])]),
            ]),
            "metadata": .object(meta),
        ]))!
    }

    func testStatesFollowLifecycle() {
        let u1 = msg("u1", role: "user")
        let a1 = msg("a1", role: "assistant")
        let steerQueued = msg("s1", role: "user", meta: ["steering": .bool(true), "steeringState": .string("queued")])
        let steerDelivered = msg("s1", role: "user", meta: ["steering": .bool(true), "steeringState": .string("delivered")])
        let steerDropped = msg("s1", role: "user", meta: ["steering": .bool(true), "steeringState": .string("dropped")])
        let steerLegacy = msg("s2", role: "user", meta: ["steering": .bool(true)])
        let a2 = msg("a2", role: "assistant")

        // Queued while turn is still generating with no later reply.
        XCTAssertEqual(SteeringDeliveryState.states(in: [u1, a1, steerQueued], generating: true), ["s1": .queued])
        // Once stopped while still queued (or explicitly dropped), shows dropped.
        XCTAssertEqual(SteeringDeliveryState.states(in: [u1, a1, steerQueued], generating: false), ["s1": .dropped])
        XCTAssertEqual(SteeringDeliveryState.states(in: [u1, a1, steerDropped], generating: false), ["s1": .dropped])
        // Re-sending to model or getting an assistant reply transitions dropped -> delivered.
        XCTAssertEqual(SteeringDeliveryState.states(in: [u1, a1, steerDropped], generating: true), ["s1": .delivered])
        XCTAssertEqual(SteeringDeliveryState.states(in: [u1, a1, steerDropped, a2], generating: false), ["s1": .delivered])
        // Folded into current turn marks delivered even before a second assistant row exists.
        XCTAssertEqual(SteeringDeliveryState.states(in: [u1, a1, steerDelivered], generating: true), ["s1": .delivered])
        XCTAssertEqual(SteeringDeliveryState.states(in: [u1, a1, steerDelivered], generating: false), ["s1": .delivered])
        // Legacy steer without steeringState shows queued only while live, nothing after turn ends.
        XCTAssertEqual(SteeringDeliveryState.states(in: [u1, a1, steerLegacy], generating: true), ["s2": .queued])
        XCTAssertEqual(SteeringDeliveryState.states(in: [u1, a1, steerLegacy], generating: false), [:])
        // Optimistic bubbles do not claim received before the Mac echoes them.
        let opt = msg("optimistic-1", role: "user", meta: ["steering": .bool(true), "steeringState": .string("queued")])
        XCTAssertEqual(SteeringDeliveryState.states(in: [u1, a1, opt], generating: true), [:])
        // Personal busy forks set steering=true only for live-tail ordering and are not model steers.
        let personal = msg("p1", role: "user", meta: ["steering": .bool(true), "personalBusy": .bool(true)])
        XCTAssertEqual(SteeringDeliveryState.states(in: [u1, a1, personal], generating: true), [:])
    }
}
