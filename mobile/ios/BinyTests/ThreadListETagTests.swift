import XCTest
@testable import Biny

/// The thread list is megabytes on a long history and is read again on
/// every reconnect: an unchanged one must come back as an empty 304.
final class ThreadListETagTests: XCTestCase {
    private final class ETagBackend: Backend, @unchecked Sendable {
        let lock = NSLock()
        var sent: [String?] = []
        var paths: [String] = []
        var etag = "W/\"1\""
        var list = #"[{"id":"t1","title":"One"}]"#
        var displayName: String { "fake" }
        var isEncrypted: Bool { true }
        func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
            let (etag, list) = lock.withLock { () -> (String, String) in
                sent.append(headers["If-None-Match"])
                paths.append(path)
                return (self.etag, self.list)
            }
            if headers["If-None-Match"] == etag { return HTTPResponse(status: 304, headers: ["etag": etag], body: Data()) }
            return HTTPResponse(status: 200, headers: ["ETag": etag], body: Data(list.utf8))
        }
        func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) {
            throw RelayError.notConnected
        }
        func socket(path: String) async throws -> any BackendSocket { throw RelayError.notConnected }
        func shutdown() async {}
    }

    func testUnchangedListIsRevalidatedNotDownloaded() async throws {
        let backend = ETagBackend()
        let api = BinyAPI(backend: backend)
        let first = try await api.threads()
        XCTAssertEqual(first.map(\.id), ["t1"])
        let second = try await api.threads()
        XCTAssertEqual(second.map(\.id), ["t1"])
        XCTAssertEqual(backend.sent, [nil, "W/\"1\""])

        backend.lock.withLock {
            backend.etag = "W/\"2\""
            backend.list = #"[{"id":"t2","title":"Two"},{"id":"t1","title":"One"}]"#
        }
        let third = try await api.threads()
        XCTAssertEqual(third.map(\.id), ["t2", "t1"])
        XCTAssertEqual(backend.sent.last, "W/\"1\"")
        // tangcuyu (Discord): without each chat's active path, as the
        // desktop sidebar asks, the list is a quarter of the bytes.
        XCTAssertEqual(Set(backend.paths), ["/api/threads?fields=list&delta=1"])
    }
}
