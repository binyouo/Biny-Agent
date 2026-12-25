import XCTest
@testable import Biny

/// "Load earlier messages" in an agent chat: each earlier row lands once,
/// on top, and streamed rows join at the end. Where the reader is left is
/// the list's to keep (AgentChatListTests).
@MainActor
final class LoadEarlierTests: XCTestCase {
    /// A transcript of `total` rows, served as the Mac does: the latest 60,
    /// pages of 50 before a cursor, and the socket's streamed rows.
    private final class FakeBackend: Backend, @unchecked Sendable {
        let total: Int
        var requests: [String] = []
        /// Pages repeat the row past their end and one of their own rows,
        /// as an overlapping read can.
        var overlap = false
        private var sockets: [FakeSocket] = []
        init(total: Int) { self.total = total }

        static func item(_ i: Int) -> JSONValue {
            // Heights differ row to row, as real messages do.
            let words = String(repeating: "word ", count: 6 + (i * 37) % 90)
            return .object(["id": .string("i\(i)"), "kind": .string(i % 2 == 0 ? "user" : "assistant"), "text": .string("\(i) \(words)")])
        }

        private func page(_ range: Range<Int>, extra: [Int] = []) -> HTTPResponse {
            let items = (range.map(Self.item) + extra.map(Self.item))
            let json: JSONValue = .object(["page": .object([
                "items": .array(items), "start": .number(Double(range.lowerBound)), "end": .number(Double(range.upperBound)),
            ])])
            return HTTPResponse(status: 200, headers: [:], body: json.encoded())
        }

        var displayName: String { "fake" }
        var isEncrypted: Bool { true }
        func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
            requests.append(path)
            let q = URLComponents(string: path)?.queryItems ?? []
            func value(_ name: String) -> Int? { q.first { $0.name == name }?.value.flatMap(Int.init) }
            if let before = value("before") {
                let lo = max(0, before - 50)
                return page(lo..<before, extra: overlap ? [before, lo + 1] : [])
            }
            if let since = value("since") { return page(since..<since) }
            return page((total - 60)..<total)
        }
        func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) {
            throw RelayError.notConnected
        }
        func socket(path: String) async throws -> any BackendSocket {
            let s = FakeSocket()
            sockets.append(s)
            return s
        }
        func shutdown() async {}

        /// The Mac streams rows `range` to whoever follows.
        func stream(_ range: Range<Int>) {
            let json: JSONValue = .object(["type": .string("items"), "items": .array(range.map(Self.item)), "end": .number(Double(range.upperBound))])
            let text = String(decoding: json.encoded(), as: UTF8.self)
            for s in sockets { s.continuation.yield(.text(text)) }
        }
        var following: Bool { !sockets.isEmpty }
    }

    private final class FakeSocket: BackendSocket, @unchecked Sendable {
        let messages: AsyncStream<SocketMessage>
        let continuation: AsyncStream<SocketMessage>.Continuation
        init() { (messages, continuation) = AsyncStream.makeStream() }
        func send(text: String) async throws {}
        func close() async { continuation.finish() }
    }

    private var runs: [Task<Void, Never>] = []
    override func tearDown() async throws {
        runs.forEach { $0.cancel() }
        runs = []
    }

    /// Starts the model's loop and waits for the latest page and the socket.
    private func start(_ backend: FakeBackend) async throws -> AgentChatModel {
        let model = AgentChatModel(paneID: "p1")
        runs.append(Task { await model.run(backend) })
        await wait { model.items.count == 60 && backend.following }
        XCTAssertEqual(model.items.count, 60)
        XCTAssertTrue(backend.following)
        return model
    }

    private func wait(_ timeout: TimeInterval = 5, until done: () -> Bool) async {
        let limit = Date().addingTimeInterval(timeout)
        while !done(), Date() < limit { await spin(0.02) }
    }

    /// Waits on the main actor, letting its tasks and the frames run.
    private func spin(_ seconds: TimeInterval) async { try? await Task.sleep(for: .seconds(seconds)) }

    func testLoadEarlierPrependsEachRowOnceAndStreamedRowsJoinAtTheEnd() async throws {
        let backend = FakeBackend(total: 300)
        backend.overlap = true
        let model = try await start(backend)

        await model.loadOlder(backend)
        XCTAssertEqual(model.items.map(\.id), (190..<300).map { "i\($0)" }, "50 earlier rows land on top, each once, in order")
        XCTAssertEqual(model.olderCount, 50)
        await model.loadOlder(backend)
        XCTAssertEqual(model.items.first?.id, "i140")
        XCTAssertEqual(model.olderCount, 100)
        XCTAssertEqual(Set(model.items.map(\.id)).count, model.items.count, "no id twice")

        backend.stream(300..<302)
        await wait { model.items.count == 162 }
        XCTAssertEqual(model.items.suffix(2).map(\.id), ["i300", "i301"], "streamed rows join at the end")
        XCTAssertEqual(model.olderCount, 100, "the lazy boundary doesn't move")
    }
}
