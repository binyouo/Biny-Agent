import XCTest
@testable import Biny

/// A file goes to the computer in a request of its own; the message only
/// names it. Inlined, one over about 750 KB made a frame the computer
/// refuses, while the phone showed the message as sent.
@MainActor
final class AttachmentUploadTests: XCTestCase {
    private final class Socket: BackendSocket, @unchecked Sendable {
        let messages: AsyncStream<SocketMessage>
        private let continuation: AsyncStream<SocketMessage>.Continuation
        private(set) var sent: [String] = []
        init() { (messages, continuation) = AsyncStream.makeStream() }
        func send(text: String) async throws { sent.append(text) }
        func close() async { continuation.finish() }
    }

    private final class FakeBackend: Backend, @unchecked Sendable {
        let uploadStatus: Int
        let threads = Socket()
        private(set) var uploads: [(path: String, headers: [String: String], bytes: Int)] = []
        init(uploadStatus: Int) { self.uploadStatus = uploadStatus }
        var displayName: String { "fake" }
        var isEncrypted: Bool { true }
        func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
            if method == "POST", path.hasSuffix("/attachments") {
                uploads.append((path, headers, body?.count ?? 0))
                let reply = uploadStatus == 201 ? #"{"url":"/api/biny/attachment?thread=t&path=p"}"# : #"{"error":"The attachment is empty or too large."}"#
                return HTTPResponse(status: uploadStatus, headers: [:], body: Data(reply.utf8))
            }
            if method == "GET", path.hasPrefix("/api/threads/") {
                let id = path.dropFirst("/api/threads/".count).prefix { $0 != "?" && $0 != "/" }
                return HTTPResponse(status: 200, headers: [:], body: Data(#"{"id":"\#(id)","title":"t","messages":[],"createdAt":"2026-12-24T00:00:00.000Z","updatedAt":"2026-12-24T00:00:00.000Z"}"#.utf8))
            }
            return HTTPResponse(status: 404, headers: [:], body: Data("{}".utf8))
        }
        func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) { throw RelayError.notConnected }
        func socket(path: String) async throws -> any BackendSocket { threads }
        func shutdown() async {}
    }

    private func send(uploadStatus: Int) async throws -> (FakeBackend, ThreadModel) {
        let backend = FakeBackend(uploadStatus: uploadStatus)
        let app = AppModel()
        let socket = ThreadSocket(backend: backend)
        await socket.start()
        app.useBackendForTesting(backend, socket: socket)
        let model = app.threadModel(for: "upload-\(UUID().uuidString.prefix(8))")
        for _ in 0..<100 where !model.loaded { try await Task.sleep(for: .milliseconds(50)) }
        let data = Data(repeating: 7, count: 2 * 1024 * 1024)
        await model.send(text: "read this", files: [(mediaType: "application/pdf", dataURL: "data:application/pdf;base64," + data.base64EncodedString(), filename: "报告.pdf")])
        await socket.stop()
        return (backend, model)
    }

    func testTheMessageOnlyNamesTheFile() async throws {
        let (backend, model) = try await send(uploadStatus: 201)
        XCTAssertEqual(backend.uploads.count, 1)
        XCTAssertEqual(backend.uploads.first?.path, "/api/threads/\(model.threadId)/attachments")
        XCTAssertEqual(backend.uploads.first?.bytes, 2 * 1024 * 1024)
        XCTAssertEqual(backend.uploads.first?.headers["x-biny-filename"]?.removingPercentEncoding, "报告.pdf")
        let frame = try XCTUnwrap(backend.threads.sent.first)
        XCTAssertLessThan(frame.utf8.count, 4096)
        XCTAssertEqual(JSONValue.parse(frame)?["data"]?["userMessage"]?["parts"]?.array?.first?["url"]?.string, "/api/biny/attachment?thread=t&path=p")
        XCTAssertNil(model.unsentId)
    }

    func testARefusedFileLeavesTheMessageUnsent() async throws {
        let (backend, model) = try await send(uploadStatus: 413)
        XCTAssertEqual(backend.threads.sent, [])
        XCTAssertNotNil(model.unsentId, "the bubble waits for Retry")
        XCTAssertNotNil(model.lastError)
    }

    func testAFrameOverTheComputersLimitIsRefusedBeforeItIsSent() async {
        let tunnel = RelayTunnel(origin: URL(string: "http://127.0.0.1:1")!, code: "oversized-frame-test")
        func failure(_ bytes: Int) async -> String? {
            do { try await tunnel.sendEncoded(Data(count: bytes)); return nil } catch { return error.localizedDescription }
        }
        let over = await failure(RelayTunnel.maxFrameBytes + 1)
        let within = await failure(RelayTunnel.maxFrameBytes)
        XCTAssertEqual(over, RelayError.tooLarge.localizedDescription)
        XCTAssertEqual(within, RelayError.notConnected.localizedDescription)
    }
}
