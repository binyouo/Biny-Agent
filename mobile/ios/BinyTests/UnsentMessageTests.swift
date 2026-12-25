import XCTest
@testable import Biny

/// A message that never reached the Mac waits with Retry, and also Edit
/// (its words back in the composer) and Delete (dropped here and from the
/// outbox, so re-entering the chat doesn't bring it back).
@MainActor
final class UnsentMessageTests: XCTestCase {
    private final class OfflineBackend: Backend, @unchecked Sendable {
        var displayName: String { "offline" }
        var isEncrypted: Bool { true }
        func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
            throw RelayError.notConnected
        }
        func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) {
            throw RelayError.notConnected
        }
        func socket(path: String) async throws -> any BackendSocket { throw RelayError.notConnected }
        func shutdown() async {}
    }

    /// ThreadModel holds its app unowned: the test keeps it alive.
    private var app: AppModel?
    private let threadId = "unsent-\(UUID().uuidString)"

    private func failedSend(_ text: String) async throws -> ThreadModel {
        let app = AppModel()
        self.app = app
        app.useBackendForTesting(OfflineBackend())
        let model = ThreadModel(threadId: threadId, app: app)
        mac = model.mac
        await model.send(text: text, files: [])
        XCTAssertNotNil(model.lastError)
        let id = try XCTUnwrap(model.unsentId, "the send failed: its bubble waits for Retry")
        XCTAssertEqual(model.messages.map(\.id), [id])
        return model
    }

    private var mac: String?

    override func tearDown() {
        for e in SendOutbox.entries(threadId, mac: mac) { SendOutbox.remove(threadId, id: e.id, mac: mac) }
        super.tearDown()
    }

    func testEditPutsTheWordsBackAndDropsTheBubble() async throws {
        let model = try await failedSend("hello there")
        model.editUnsent()
        XCTAssertEqual(model.refill?.text, "hello there")
        XCTAssertTrue(model.messages.isEmpty)
        XCTAssertNil(model.unsentId)
        XCTAssertNil(model.lastError, "no error row is left behind")
        XCTAssertTrue(SendOutbox.entries(threadId, mac: model.mac).isEmpty)

        // A second Edit of the same words still reaches the composer.
        let first = try XCTUnwrap(model.refill)
        try await Task.sleep(for: .milliseconds(5))  // a fresh optimistic id
        await model.send(text: "hello there", files: [])
        model.editUnsent()
        XCTAssertNotEqual(model.refill, first)
    }

    func testDeleteDropsTheBubbleAndTheOutboxCopy() async throws {
        let model = try await failedSend("never mind")
        XCTAssertFalse(SendOutbox.entries(threadId, mac: model.mac).isEmpty)
        model.discardUnsent()
        XCTAssertTrue(model.messages.isEmpty)
        XCTAssertNil(model.unsentId)
        XCTAssertNil(model.lastError)
        XCTAssertNil(model.refill)
        XCTAssertTrue(SendOutbox.entries(threadId, mac: model.mac).isEmpty, "re-entering the chat must not restore it")
    }
}
