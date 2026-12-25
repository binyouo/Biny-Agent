import XCTest
@testable import Biny

/// Runs the shared cross-client DeltaAccumulator contract fixture
/// (`shared/lib/__fixtures__/deltaAccumulator.cases.json`) used identically by
/// Desktop (Go) and Android (Kotlin).
final class DeltaContractTests: XCTestCase {
    private func partType(_ p: Part) -> String {
        if let rawType = p.raw["type"]?.string, !rawType.isEmpty { return rawType }
        switch p.kind {
        case .text: return "text"
        case .reasoning: return "reasoning"
        case .file: return "file"
        case .stepStart: return "step-start"
        case .tool: return "tool"
        case .other(let s): return s
        }
    }

    private func assertState(_ label: String, _ acc: DeltaAccumulator, against spec: JSONValue, file: StaticString = #filePath, line: UInt = #line) {
        if let hasGap = spec["hasGap"]?.bool {
            XCTAssertEqual(acc.hasGap, hasGap, "\(label): hasGap", file: file, line: line)
        }
        if let pendingCount = spec["pendingCount"]?.int {
            XCTAssertEqual(acc.pendingCount, pendingCount, "\(label): pendingCount", file: file, line: line)
        }
        if let wantParts = spec["parts"]?.array {
            let got = acc.message.parts
            XCTAssertEqual(got.count, wantParts.count, "\(label): parts count", file: file, line: line)
            for (i, (g, w)) in zip(got, wantParts).enumerated() {
                if let wt = w["type"]?.string {
                    XCTAssertEqual(partType(g), wt, "\(label): part[\(i)].type", file: file, line: line)
                }
                XCTAssertEqual(g.text, w["text"]?.string ?? "", "\(label): part[\(i)].text", file: file, line: line)
                if let ws = w["state"]?.string {
                    XCTAssertEqual(g.state, ws, "\(label): part[\(i)].state", file: file, line: line)
                }
                if let wc = w["toolCallId"]?.string {
                    XCTAssertEqual(g.toolCallId, wc, "\(label): part[\(i)].toolCallId", file: file, line: line)
                }
            }
        }
    }

    func testSharedDeltaContractCases() throws {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("shared/lib/__fixtures__/deltaAccumulator.cases.json")
        let root = try XCTUnwrap(JSONValue.parse(String(contentsOf: url, encoding: .utf8)))
        let cases = try XCTUnwrap(root["cases"]?.array)
        XCTAssertFalse(cases.isEmpty)
        for c in cases {
            let name = c["name"]?.string ?? "?"
            let initial = try XCTUnwrap(c["initial"].flatMap(ChatMessage.init), "\(name): initial")
            var acc = DeltaAccumulator(message: initial)
            for (idx, step) in (c["steps"]?.array ?? []).enumerated() {
                switch step["op"]?.string {
                case "apply":
                    let deltas = (step["deltas"]?.array ?? []).compactMap(MessageDelta.init)
                    _ = acc.apply(deltas)
                case "reconcile":
                    let snap = try XCTUnwrap(step["snapshot"].flatMap(ChatMessage.init), "\(name)[\(idx)]: snapshot")
                    acc.reconcile(snapshot: snap, authoritative: step["authoritative"]?.bool ?? false)
                case "assert":
                    assertState("\(name)[\(idx)]", acc, against: step)
                default:
                    XCTFail("\(name)[\(idx)]: unknown op \(step["op"]?.string ?? "nil")")
                }
            }
            if let expect = c["expect"] {
                assertState("\(name): final", acc, against: expect)
            }
        }
    }
}
