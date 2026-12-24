import XCTest
@testable import Biny

/// One chat that moved was the whole list again on the next return to the
/// app: 1.2 MB of JSON, read and rebuilt while the person already scrolled
/// (postmortem/419). The server sends the difference from the list the
/// phone holds; what comes out must be the list.
final class ThreadListDeltaTests: XCTestCase {
    /// server-go/internal/threadshttp/listdelta.go, on a list of rows' text.
    private final class Server: Backend, @unchecked Sendable {
        private let lock = NSLock()
        private var _rows: [String] = []
        private var version = 0
        private var tag = ""
        private var sent: [String: [String]] = [:]
        private var _answers: [String] = []
        private var _models = "[]"
        var rows: [String] {
            get { lock.withLock { _rows } }
            set { lock.withLock { if newValue != _rows || tag.isEmpty { _rows = newValue; version += 1; tag = "W/\"\(version)\"" } } }
        }
        var models: String { get { lock.withLock { _models } } set { lock.withLock { _models = newValue } } }
        var answers: [String] { lock.withLock { _answers } }
        func forget() { lock.withLock { sent = [:] } }
        var displayName: String { "fake" }
        var isEncrypted: Bool { true }

        func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
            lock.withLock { answer(path, held: headers["If-None-Match"]) }
        }

        private func answer(_ path: String, held: String?) -> HTTPResponse {
            func say(_ kind: String, _ status: Int, _ tag: String, _ body: String) -> HTTPResponse {
                _answers.append(kind)
                return HTTPResponse(status: status, headers: ["etag": tag], body: Data(body.utf8))
            }
            guard path == "/api/threads?fields=list&delta=1" else {
                let body = path == "/api/models" ? #"{"data":\#(_models)}"# : #"{"general":{"theme":"dark"},"n":\#(_models)}"#
                return held == body ? say("\(path) 304", 304, body, "") : say(path, 200, body, body)
            }
            let base = held.flatMap { sent[$0] }
            sent[tag] = _rows
            if held == tag { return say("304", 304, tag, "") }
            guard let base, let held else { return say("list", 200, tag, "[" + _rows.joined(separator: ",") + "]") }
            var gone: [Int] = []
            var put: [String] = []
            var next = 0
            for (i, r) in _rows.enumerated() {
                if let j = base.firstIndex(of: r), j >= next {
                    gone += next..<j
                    next = j + 1
                } else {
                    put.append("[\(i),\(r)]")
                }
            }
            gone += next..<base.count
            let q = held.replacingOccurrences(of: "\"", with: "\\\"")
            return say("delta", 200, tag, #"{"delta":1,"base":"\#(q)","count":\#(_rows.count),"gone":\#(gone),"rows":[\#(put.joined(separator: ","))]}"#)
        }

        func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) {
            throw RelayError.notConnected
        }
        func socket(path: String) async throws -> any BackendSocket { throw RelayError.notConnected }
        func shutdown() async {}
    }

    private struct Seeded: RandomNumberGenerator {
        var s: UInt64
        mutating func next() -> UInt64 { s = s &* 6364136223846793005 &+ 1442695040888963407; return s ^ (s >> 29) }
    }

    private func row(_ id: Int, _ title: String) -> String {
        #"{"id":"t\#(id)","title":"\#(title)","model":null,"updatedAt":"2026-11-22T10:00:00.000Z","createdAt":"2026-11-20T10:00:00.000Z","metadata":{}}"#
    }

    func testTheHeldListWithTheDifferenceIsTheList() async throws {
        let server = Server()
        let api = BinyAPI(backend: server)
        var rng = Seeded(s: 7)
        var n = 60
        server.rows = (0..<n).map { row($0, "Chat") }
        _ = try await api.threads()
        for round in 0..<200 {
            var rows = server.rows
            for _ in 0..<Int.random(in: 0..<4, using: &rng) {
                switch Int.random(in: 0..<4, using: &rng) {
                case 0:
                    rows.insert(row(n, "New"), at: Int.random(in: 0...rows.count, using: &rng))
                    n += 1
                case 1 where !rows.isEmpty:
                    rows.remove(at: Int.random(in: 0..<rows.count, using: &rng))
                default:
                    guard !rows.isEmpty else { break }
                    // Changed, and moved to the top as its time did.
                    let old = rows.remove(at: Int.random(in: 0..<rows.count, using: &rng))
                    let id = try XCTUnwrap(Int(try XCTUnwrap(JSONValue.parse(old)?["id"]?.string).dropFirst()))
                    rows.insert(row(id, "Round \(round)"), at: Bool.random(using: &rng) ? 0 : Int.random(in: 0...rows.count, using: &rng))
                }
            }
            server.rows = rows
            let got = try await api.threads()
            let whole = try await BinyAPI(backend: server).threads()
            XCTAssertEqual(got, whole, "round \(round)")
        }
        XCTAssertGreaterThan(server.answers.filter { $0 == "delta" }.count, 100)
        // The first list, and the 200 read whole to compare with.
        XCTAssertEqual(server.answers.filter { $0 == "list" }.count, 201)
    }

    func testAServerThatForgotSendsTheWholeList() async throws {
        let server = Server()
        let api = BinyAPI(backend: server)
        server.rows = (0..<5).map { row($0, "Chat") }
        _ = try await api.threads()
        server.forget()
        server.rows = Array(server.rows.dropFirst())
        let now = try await api.threads()
        XCTAssertEqual(now.map(\.id), ["t1", "t2", "t3", "t4"])
        XCTAssertEqual(server.answers, ["list", "list"])
    }

    func testADifferenceFromAnotherListIsNotApplied() throws {
        let held = ThreadListing(JSONValue.parse("[\(row(1, "a")),\(row(2, "b"))]"), etag: "one")
        func with(_ json: String) throws -> [String]? { held.with(try XCTUnwrap(JSONValue.parse(json)), etag: "two")?.threads.map(\.id) }
        XCTAssertEqual(try with(#"{"delta":1,"base":"one","count":1,"gone":[0],"rows":[]}"#), ["t2"])
        XCTAssertNil(try with(#"{"delta":1,"base":"other","count":1,"gone":[0],"rows":[]}"#))
        XCTAssertNil(try with(#"{"delta":1,"base":"one","count":2,"gone":[0],"rows":[]}"#))
        XCTAssertNil(try with(#"{"delta":1,"base":"one","count":1,"gone":[7],"rows":[]}"#))
        XCTAssertNil(try with(#"{"delta":1,"base":"one","count":3,"gone":[],"rows":[[9,\#(row(3, "c"))]]}"#))
        XCTAssertNil(try with(#"{"error":"no"}"#))
    }

    func testModelsAndSettingsThatDidNotChangeAreNotReadAgain() async throws {
        let server = Server()
        let api = BinyAPI(backend: server)
        server.models = #"[{"id":"m","providerId":"p"}]"#
        let first = try await api.models()
        XCTAssertEqual(first.count, 1)
        let second = try await api.models()
        XCTAssertEqual(second.map(\.id), first.map(\.id))
        server.models = #"[{"id":"m","providerId":"p"},{"id":"n","providerId":"p"}]"#
        let third = try await api.models()
        XCTAssertEqual(third.count, 2)
        XCTAssertEqual(server.answers, ["/api/models", "/api/models 304", "/api/models"])
        let a = try await api.settings()
        let b = try await api.settings()
        XCTAssertEqual(a, b)
        XCTAssertEqual(server.answers.suffix(2), ["/api/settings", "/api/settings 304"])
    }
}
