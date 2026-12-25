import XCTest
@testable import Biny

final class RoutineEffortTests: XCTestCase {
    func testParsesModelAndReasoningEffortFromPayload() {
        let r = Routine(.object([
            "id": .string("job-1"),
            "name": .string("Morning briefing"),
            "scheduleType": .string("cron"),
            "schedule": .string("0 9 * * *"),
            "enabled": .bool(true),
            "payload": .object([
                "agentTurn": .string("Summarize news"),
                "model": .string("anthropic:claude-sonnet-4-6"),
                "reasoningEffort": .string("high"),
            ]),
        ]))
        XCTAssertNotNil(r)
        XCTAssertEqual(r?.model, "anthropic:claude-sonnet-4-6")
        XCTAssertEqual(r?.reasoningEffort, "high")
    }

    func testBlankModelAndEffortBecomeNil() {
        let r = Routine(.object([
            "id": .string("job-2"),
            "name": .string("Check in"),
            "scheduleType": .string("every"),
            "schedule": .string("1h"),
            "enabled": .bool(true),
            "payload": .object([
                "agentTurn": .string("Ping"),
                "model": .string("  "),
                "reasoningEffort": .string(""),
            ]),
        ]))
        XCTAssertNotNil(r)
        XCTAssertNil(r?.model)
        XCTAssertNil(r?.reasoningEffort)
    }

    func testEffortOptionsUseModelLevelsOrCanonicalFallback() {
        let model = ModelInfo(.object([
            "providerId": .string("openai"),
            "providerName": .string("OpenAI"),
            "id": .string("gpt-5"),
            "name": .string("GPT-5"),
            "capabilities": .object([
                "reasoning": .bool(true),
                "reasoningLevels": .array([.string("low"), .string("medium"), .string("high"), .string("xhigh")]),
            ]),
        ]))!
        let models = [model]
        let withModel = Routine(.object([
            "id": .string("job-3"),
            "name": .string("Deep check"),
            "scheduleType": .string("cron"),
            "schedule": .string("0 8 * * *"),
            "enabled": .bool(true),
            "payload": .object([
                "agentTurn": .string("Check"),
                "model": .string("openai:gpt-5"),
                "reasoningEffort": .string("ultra"),
            ]),
        ]))!
        XCTAssertEqual(
            RoutineDetailView.effortOptions(for: withModel, models: models),
            ["off", "low", "medium", "high", "xhigh", "ultra"]
        )

        let autoModel = Routine(.object([
            "id": .string("job-4"),
            "name": .string("Generic"),
            "scheduleType": .string("cron"),
            "schedule": .string("0 8 * * *"),
            "enabled": .bool(true),
            "payload": .object(["agentTurn": .string("Check")]),
        ]))!
        XCTAssertEqual(
            RoutineDetailView.effortOptions(for: autoModel, models: models),
            ["off", "low", "medium", "high", "xhigh", "max", "ultra", "persistent"]
        )
    }
}
