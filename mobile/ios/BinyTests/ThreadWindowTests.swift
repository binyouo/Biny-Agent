import XCTest
@testable import Biny

/// A personal chat past 10,000 messages took minutes or never opened
/// (pseudoyu, 2026-11-18): the page fetched the whole thread through the
/// relay. It now opens with the last page and fetches earlier ones.
@MainActor
final class ThreadWindowTests: XCTestCase {
    private final class PagingBackend: Backend, @unchecked Sendable {
        let tid: String
        let ids: [String]
        var gets: [String] = []
        init(tid: String, count: Int) {
            self.tid = tid
            ids = (0..<count).map { "\(tid)--m\($0)" }
        }
        var displayName: String { "fake" }
        var isEncrypted: Bool { true }
        func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
            guard method == "GET", path.hasPrefix("/api/threads/\(tid)") else {
                return HTTPResponse(status: 404, headers: [:], body: Data(#"{"error":"nope"}"#.utf8))
            }
            gets.append(path)
            let q = URLComponents(string: path)?.queryItems ?? []
            let item = { (k: String) in q.first(where: { $0.name == k })?.value }
            var start = 0, end = ids.count
            if let before = item("before") {
                guard let i = ids.firstIndex(of: before) else {
                    return HTTPResponse(status: 409, headers: [:], body: Data(#"{"code":"window_anchor_gone"}"#.utf8))
                }
                end = i
                start = max(0, end - (Int(item("limit") ?? "") ?? 200))
            } else if let tail = Int(item("tail") ?? ""), tail > 0 {
                start = max(0, end - tail)
            }
            let messages: [[String: Any]] = ids[start..<end].enumerated().map { off, id in
                let i = start + off
                return ["id": id, "threadId": tid, "message": ["id": "m\(i)", "role": i % 2 == 0 ? "user" : "assistant", "parts": [["type": "text", "text": "\(i)"]]]]
            }
            let thread: [String: Any] = ["id": tid, "title": "Biny", "model": "p:m", "isGenerating": false, "isFavorited": false, "isIncognito": false,
                                         "createdAt": "2026-11-03T18:31:49.267Z", "updatedAt": "2026-11-06T05:07:01.502Z",
                                         "metadata": ["activePath": ids], "messages": messages,
                                         "messagesOffset": start, "messagesTotal": ids.count]
            return HTTPResponse(status: 200, headers: [:], body: try JSONSerialization.data(withJSONObject: thread))
        }
        func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) {
            throw RelayError.notConnected
        }
        func socket(path: String) async throws -> any BackendSocket { throw RelayError.notConnected }
        func shutdown() async {}
    }

    func testOpensWithTheLastPageAndFetchesEarlierOnes() async throws {
        let tid = "window-\(UUID().uuidString.prefix(8))"
        let backend = PagingBackend(tid: tid, count: 1000)
        let app = AppModel()
        app.useBackendForTesting(backend)
        let model = app.threadModel(for: tid)
        for _ in 0..<100 where !model.loaded { try await Task.sleep(for: .milliseconds(100)) }
        XCTAssertTrue(model.loaded)
        let tail = ThreadModel.tailPage, page = ThreadModel.earlierPage
        XCTAssertEqual(model.messages.count, tail)
        XCTAssertEqual(model.messages.first?.id, "\(tid)--m\(1000 - tail)")
        XCTAssertEqual(model.earlierCount, 1000 - tail)

        let added = await model.loadEarlier()
        XCTAssertEqual(added, page)
        XCTAssertEqual(model.messages.count, tail + page)
        XCTAssertEqual(model.messages.first?.id, "\(tid)--m\(1000 - tail - page)")
        XCTAssertEqual(model.prependedCount, page)
        XCTAssertEqual(model.earlierCount, 1000 - tail - page)

        // A tail fetch (a reconnect) keeps every earlier row held.
        let held = model.messages.map(\.id)
        model.resync()
        let gets = backend.gets.count
        for _ in 0..<100 where backend.gets.count == gets { try await Task.sleep(for: .milliseconds(50)) }
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertEqual(model.messages.map(\.id), held)
        XCTAssertEqual(model.earlierCount, 1000 - tail - page)
    }
}
