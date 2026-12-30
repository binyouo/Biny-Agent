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

}
