import XCTest
@testable import Biny

/// A weeks-long agy session on herdr: the phone lagged and ran hot in its
/// chat (X: @Orz_C). The rows after the latest page are laid out whole,
/// and they grew without end while the agent worked, or by thousands at
/// once when the chat was opened again after hours of work.
@MainActor
final class AgentChatLongSessionTests: XCTestCase {
    /// A transcript that grows, served as the Mac does: the latest 60, all
    /// since a cursor, and rows streamed to whoever follows.
    private final class GrowingBackend: Backend, @unchecked Sendable {
        var total: Int
        private var sockets: [FakeSocket] = []
        init(total: Int) { self.total = total }

        static func item(_ i: Int) -> JSONValue {
            .object(["id": .string("i\(i)"), "kind": .string(i % 4 == 0 ? "user" : "assistant"), "text": .string("row \(i)")])
        }

        private func page(_ range: Range<Int>) -> HTTPResponse {
            let json: JSONValue = .object(["page": .object([
                "items": .array(range.map(Self.item)), "start": .number(Double(range.lowerBound)), "end": .number(Double(range.upperBound)),
            ])])
            return HTTPResponse(status: 200, headers: [:], body: json.encoded())
        }

        var displayName: String { "growing" }
        var isEncrypted: Bool { true }
        func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
            if path.hasPrefix("/api/herdr/chat/turns") {
                return HTTPResponse(status: 200, headers: [:], body: JSONValue.object(["turns": .array([])]).encoded())
            }
            let q = URLComponents(string: path)?.queryItems ?? []
            if let since = q.first(where: { $0.name == "since" })?.value.flatMap(Int.init) { return page(since..<total) }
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

        /// The agent writes `n` more rows, streamed to the open sockets.
        func write(_ n: Int) {
            let range = total..<(total + n)
            total += n
            let json: JSONValue = .object(["type": .string("items"), "items": .array(range.map(Self.item)), "end": .number(Double(total))])
            let text = String(decoding: json.encoded(), as: UTF8.self)
            for s in sockets { s.continuation.yield(.text(text)) }
        }

        /// The link drops.
        func drop() {
            for s in sockets { s.continuation.finish() }
            sockets = []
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

    private func start(_ backend: GrowingBackend) async -> AgentChatModel {
        let model = AgentChatModel(paneID: "p1")
        runs.append(Task { await model.run(backend) })
        await wait { model.items.count == 60 && backend.following }
        XCTAssertEqual(model.items.count, 60)
        return model
    }

    private func wait(_ timeout: TimeInterval = 5, until done: () -> Bool) async {
        let limit = Date().addingTimeInterval(timeout)
        while !done(), Date() < limit { try? await Task.sleep(for: .milliseconds(20)) }
    }

    func testFollowingTheEndStartsAgainFromTheLatestPagePastTheLimit() async {
        let backend = GrowingBackend(total: 1000)
        let model = await start(backend)
        for _ in 0..<AgentChatModel.liveMax / 10 {
            backend.write(10)
            await wait { model.items.last?.id == "i\(backend.total - 1)" }
        }
        XCTAssertEqual(model.items.count, 60 + AgentChatModel.liveMax, "up to the limit, every row stays")
        backend.write(10)
        await wait { model.items.count == 60 && model.items.last?.id == "i\(backend.total - 1)" }
        XCTAssertEqual(model.items.map(\.id), ((backend.total - 60)..<backend.total).map { "i\($0)" })
        XCTAssertTrue(model.hasOlder, "the rest is a scroll up")
        await wait { backend.following }
        backend.write(5)
        await wait { model.items.count == 65 }
        XCTAssertEqual(model.items.last?.id, "i\(backend.total - 1)", "and it follows on from there")
    }

    func testAReaderScrolledUpKeepsEveryRow() async {
        let backend = GrowingBackend(total: 1000)
        let model = await start(backend)
        model.readerAtEnd = false
        for _ in 0..<(AgentChatModel.liveMax / 10 + 5) {
            backend.write(10)
            await wait { model.items.last?.id == "i\(backend.total - 1)" }
        }
        XCTAssertEqual(model.items.count, 60 + AgentChatModel.liveMax + 50)
        XCTAssertEqual(model.items.first?.id, "i940")
    }

    func testOpenedAgainAfterHoursOfWorkTakesTheLatestPage() async {
        let backend = GrowingBackend(total: 1000)
        let model = await start(backend)
        backend.drop()
        backend.total += 1500
        await wait { model.items.last?.id == "i2499" }
        XCTAssertEqual(model.items.map(\.id), (2440..<2500).map { "i\($0)" })

        // A short gap still joins what is on screen.
        await wait { backend.following }
        backend.drop()
        backend.total += 20
        await wait { model.items.last?.id == "i2519" }
        XCTAssertEqual(model.items.count, 80)
    }
}
