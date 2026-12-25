import XCTest
@testable import Biny

@MainActor
final class ToolGroupSummariesTests: XCTestCase {
    private final class StubBackend: Backend, @unchecked Sendable {
        private let lock = NSLock()
        private var _status: Int
        private var _response: JSONValue
        private var _paths: [String] = []

        init(status: Int = 200, response: JSONValue) {
            _status = status
            _response = response
        }

        var paths: [String] { lock.withLock { _paths } }
        var displayName: String { "stub" }
        var isEncrypted: Bool { true }

        func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
            let (st, res) = lock.withLock {
                _paths.append("\(method) \(path)")
                return (_status, _response)
            }
            return HTTPResponse(status: st, headers: [:], body: res.encoded())
        }

        func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) {
            throw RelayError.notConnected
        }

        func socket(path: String) async throws -> any BackendSocket { throw RelayError.notConnected }
        func shutdown() async {}
    }

    private func toolItem(id: String, toolId: String, name: String, summary: String? = nil, done: Bool = true) -> HerdrChatItem {
        var toolObj: [String: JSONValue] = [
            "id": .string(toolId),
            "name": .string(name),
            "done": .bool(done),
            "input": .object([:]),
        ]
        if let summary { toolObj["summary"] = .string(summary) }
        return HerdrChatItem(.object([
            "id": .string(id),
            "kind": .string("tool"),
            "tool": .object(toolObj),
        ]))!
    }

    override func tearDown() {
        ToolGroupSummaryStore.shared.resetForTests()
        super.tearDown()
    }

    func testCanonicalSegmentKeyMatchesCrossPlatformVectors() {
        XCTAssertEqual(ToolGroupSummaries.segmentKey(scope: "biny", ids: ["call-1", "call-2"]), "biny:2ed1c6d10b2a82e1")
        XCTAssertEqual(ToolGroupSummaries.segmentKey(scope: "herdr", ids: ["agy:1:0", "agy:2:0"]), "herdr:e43acf8b7131a4a5")
        XCTAssertEqual(ToolGroupSummaries.segmentKey(scope: "herdr", ids: []), "")
    }

    func testLocalizedSummarySelectsMatchingLanguage() {
        let entry = ToolGroupSummaryText(
            en: "Checked server logs and fixed crash",
            zh: "排查服务端日志并修复崩溃",
            ja: "サーバーログを確認してクラッシュを修正",
            ru: "Проверил логи сервера и исправил сбой"
        )
        XCTAssertEqual(entry.localized(preferred: ["zh-Hans-CN", "en-US"]), "排查服务端日志并修复崩溃")
        XCTAssertEqual(entry.localized(preferred: ["ja-JP"]), "サーバーログを確認してクラッシュを修正")
        XCTAssertEqual(entry.localized(preferred: ["ru-RU"]), "Проверил логи сервера и исправил сбой")
        XCTAssertEqual(entry.localized(preferred: ["fr-FR"]), "Checked server logs and fixed crash")
    }

    func testFallbackSummaryNormalizesPrefixesAndAvoidsGenericOtherStep() {
        let cmd = toolItem(id: "i1", toolId: "t1", name: "default_api:run_command").tool!
        let read = toolItem(id: "i2", toolId: "t2", name: "mcp_tools_read").tool!
        let edit = toolItem(id: "i3", toolId: "t3", name: "functions.edit_file").tool!
        XCTAssertEqual(AgentStepsSummary.kind(cmd.name), .command)
        XCTAssertEqual(AgentStepsSummary.kind(read.name), .read)
        XCTAssertEqual(AgentStepsSummary.kind(edit.name), .edit)

        let unknownSingle = toolItem(id: "i4", toolId: "t4", name: "mcp__github__list_issues", summary: "List open PRs").tool!
        XCTAssertEqual(AgentStepsSummary.summary([unknownSingle]), "List open PRs")

        let unknownNoSummary = toolItem(id: "i5", toolId: "t5", name: "mcp__github__list_issues").tool!
        XCTAssertEqual(AgentStepsSummary.summary([unknownNoSummary]), "List issues")

        let unknownPair = [
            toolItem(id: "i6", toolId: "t6", name: "mcp__github__list_issues").tool!,
            toolItem(id: "i7", toolId: "t7", name: "mcp__github__list_issues").tool!,
        ]
        XCTAssertEqual(AgentStepsSummary.summary(unknownPair), "List issues ×2")
    }

    func testStoreResolvesHerdrBatchAndHandles404Gracefully() async {
        ToolGroupSummaryStore.shared.resetForTests()
        let items = [
            toolItem(id: "i1", toolId: "agy:1:0", name: "default_api:run_command"),
            toolItem(id: "i2", toolId: "agy:2:0", name: "mcp_tools_read"),
        ]
        let key = ToolGroupSummaries.herdrKey(for: items)
        XCTAssertEqual(key, "herdr:e43acf8b7131a4a5")

        let groups = AgentChatGroup.grouping(items)
        let backend = StubBackend(response: .object([
            "summaries": .object([
                key: .object([
                    "en": .string("Checked build status and inspected files"),
                    "zh": .string("检查构建状态并查看文件"),
                    "ja": .string("ビルド状態とファイルを確認"),
                ]),
            ]),
            "pending": .array([]),
        ]))

        await ToolGroupSummaryStore.shared.resolveHerdr(
            backend: backend,
            paneId: "pane-1",
            sessionId: "sess-1",
            groups: groups,
            working: false
        )
        XCTAssertEqual(backend.paths, ["POST /api/herdr/step-summaries"])
        XCTAssertNotNil(ToolGroupSummaryStore.shared.summary(for: key))

        // Second call hits memory cache without another HTTP roundtrip.
        await ToolGroupSummaryStore.shared.resolveHerdr(
            backend: backend,
            paneId: "pane-1",
            sessionId: "sess-1",
            groups: groups,
            working: false
        )
        XCTAssertEqual(backend.paths.count, 1)

        // Older server returning 404 disables further requests cleanly.
        ToolGroupSummaryStore.shared.resetForTests()
        let oldBackend = StubBackend(status: 404, response: .object(["error": .string("not found")]))
        await ToolGroupSummaryStore.shared.resolveHerdr(
            backend: oldBackend,
            paneId: "pane-1",
            sessionId: "sess-1",
            groups: groups,
            working: false
        )
        await ToolGroupSummaryStore.shared.resolveHerdr(
            backend: oldBackend,
            paneId: "pane-1",
            sessionId: "sess-1",
            groups: groups,
            working: false
        )
        XCTAssertEqual(oldBackend.paths.count, 1)
    }
}
