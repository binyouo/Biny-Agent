import XCTest
@testable import Biny

/// Reading a tunneled response: a cancelled read never passes for a whole
/// body, and the Mac's response window gets its acknowledgements.
final class RelayResponseTests: XCTestCase {
    /// A thread load superseded by a newer one used to get the bytes read so
    /// far (often none) as if they were the whole answer, and failed with
    /// "Bad thread payload" right after the tunnel came up.
    func testACancelledReadThrowsInsteadOfReturningAPartialBody() async {
        let (stream, continuation) = AsyncThrowingStream<Data, Error>.makeStream()
        continuation.yield(Data(#"{"id":"t1","mess"#.utf8))
        let reader = Task { try await RelayBackend.readBody(stream) }
        try? await Task.sleep(for: .milliseconds(50))
        reader.cancel()
        do {
            let body = try await reader.value
            XCTFail("returned \(body.count) bytes for a cancelled read")
        } catch {
            XCTAssertTrue(error is CancellationError, "\(error)")
        }
        continuation.finish()
    }

    func testAWholeBodyReadsWhole() async throws {
        let (stream, continuation) = AsyncThrowingStream<Data, Error>.makeStream()
        continuation.yield(Data("{\"id\":".utf8))
        continuation.yield(Data("\"t1\"}".utf8))
        continuation.finish()
        let body = try await RelayBackend.readBody(stream)
        XCTAssertEqual(String(decoding: body, as: UTF8.self), #"{"id":"t1"}"#)
    }

    func testAcknowledgesInStepsAndFlushesTheRestAtTheEnd() {
        var acks = ResponseAcks()
        XCTAssertNil(acks.received(32 * 1024))
        XCTAssertEqual(acks.received(32 * 1024), 64 * 1024)
        XCTAssertEqual(acks.pending, 0)
        XCTAssertNil(acks.received(10))
        XCTAssertEqual(acks.flush(), 10)
        XCTAssertNil(acks.flush())
    }

    /// The Mac keeps 256 KB unacknowledged at most and sends while it has
    /// less: what we hold back must stay below that, or both sides wait.
    func testNeverHoldsBackAWholeWindow() {
        var acks = ResponseAcks()
        for _ in 0..<100 {
            _ = acks.received(32 * 1024 - 7)
            XCTAssertLessThan(acks.pending, ResponseAcks.step)
        }
        XCTAssertLessThan(ResponseAcks.step, 256 * 1024)
    }

    /// A whole answer may come gzipped (`x-biny-gzip: 1`, Discord: Sloan);
    /// the caller sees it as the server wrote it. Android RelayGzipTest too.
    func testAGzippedAnswerIsUnpacked() throws {
        let packed = Data(base64Encoded: "H4sIAAAAAAACE6tWyixJzS1Wsoo21DHSMY6trR4VGBUYFSBfAAA/4pNVUgMAAA==")!
        let r = try RelayBackend.unpacked(HTTPResponse(status: 200, headers: ["content-type": "application/json", "content-encoding": "gzip", "content-length": "\(packed.count)"], body: packed))
        XCTAssertEqual(String(decoding: r.body, as: UTF8.self), String(repeating: #"{"items":[1,2,3]}"#, count: 50))
        XCTAssertNil(r.headers["content-encoding"])
        XCTAssertNil(r.headers["content-length"])
        XCTAssertEqual(r.headers["content-type"], "application/json")
        let plain = HTTPResponse(status: 200, headers: ["content-type": "application/json"], body: Data("{}".utf8))
        XCTAssertEqual(try RelayBackend.unpacked(plain).body, plain.body)
    }

    /// TestFlight 1.69 (202612101123): retiring a link while only unsent HTTP
    /// calls (`wrote == false`) are registered used to resume each continuation
    /// and then fall through to `teardown`, double-resuming `CheckedContinuation`
    /// and crashing with SIGTRAP.
    func testRetireCurrentLinkWithOnlyUnsentCallDoesNotDoubleResume() async {
        let tunnel = RelayTunnel(origin: URL(string: "http://127.0.0.1:1")!, code: "retire-unsent-test")
        let threwUnsentOnce = await tunnel.debugTestRetireWithOnlyUnsentCall()
        XCTAssertTrue(threwUnsentOnce, "unsent HTTP call must resume exactly once with RelayError.unsent")
    }
}
