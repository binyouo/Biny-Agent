import XCTest
@testable import Biny

final class ReferenceScopeTests: XCTestCase {
    private let kinds: [ReferenceKindInfo] = [
        ReferenceKindInfo(.object([
            "kind": .string("agent"),
            "label": .string("Subagent"),
            "prefixes": .array(["agent", "subagent", "sub", "a", "子代理", "子agent", "サブエージェント", "субагент"].map(JSONValue.string)),
            "order": .number(40),
            "scope": .string("global"),
            "available": .bool(true),
        ]))!,
        ReferenceKindInfo(.object([
            "kind": .string("task"),
            "label": .string("Task"),
            "prefixes": .array(["task", "run", "子任务"].map(JSONValue.string)),
            "order": .number(45),
            "scope": .string("global"),
            "available": .bool(true),
        ]))!,
        ReferenceKindInfo(.object([
            "kind": .string("file"),
            "label": .string("File"),
            "prefixes": .array(["file", "f", "文件"].map(JSONValue.string)),
            "order": .number(10),
            "scope": .string("project"),
            "available": .bool(true),
        ]))!,
    ]

    func testSubagentPrefixesAndFullWidthColon() {
        let s1 = ReferenceScope(query: "subagent:Explore", kinds: kinds)
        XCTAssertEqual(s1.kind?.kind, "agent")
        XCTAssertEqual(s1.text, "Explore")
        XCTAssertTrue(s1.matchingKinds.isEmpty)

        let s2 = ReferenceScope(query: "子代理：coder", kinds: kinds)
        XCTAssertEqual(s2.kind?.kind, "agent")
        XCTAssertEqual(s2.text, "coder")

        let s3 = ReferenceScope(query: "task:run1", kinds: kinds)
        XCTAssertEqual(s3.kind?.kind, "task")
        XCTAssertEqual(s3.text, "run1")
    }

    func testMatchingKindsWithoutColon() {
        let sub = ReferenceScope(query: "sub", kinds: kinds)
        XCTAssertNil(sub.kind)
        XCTAssertEqual(sub.text, "sub")
        XCTAssertEqual(sub.matchingKinds.map(\.kind), ["agent"])

        let zh = ReferenceScope(query: "子代", kinds: kinds)
        XCTAssertEqual(zh.matchingKinds.map(\.kind), ["agent"])

        let ordinary = ReferenceScope(query: "alice", kinds: kinds)
        XCTAssertNil(ordinary.kind)
        XCTAssertTrue(ordinary.matchingKinds.isEmpty)
    }

    func testEmailDoesNotTriggerAt() {
        XCTAssertNil(ComposerTrigger.detect(in: "send to alice@example.com"))
        XCTAssertEqual(ComposerTrigger.detect(in: "ask @Explore"), .at(query: "Explore", start: 4))
    }
}
