import XCTest
@testable import Biny

/// Switching computers shuts the old backend down while a Live Activity's
/// dismissal (AgentsActivity.follow) can still send its DELETE through it.
/// A task started on an invalidated URLSession raises an Objective-C
/// exception and the app aborts (TestFlight AD3uiCmr, 1.69 202611091128).
final class DirectBackendShutdownTests: XCTestCase {
    private func backend() -> DirectBackend {
        DirectBackend(base: URL(string: "http://127.0.0.1:9")!)
    }

    func testRequestAfterShutdownThrowsCancelled() async {
        let b = backend()
        await b.shutdown()
        do {
            _ = try await b.request("DELETE", "/api/herdr/live-activity?token=x", headers: [:], body: nil)
            XCTFail("a closed backend answered")
        } catch {
            XCTAssertEqual((error as? URLError)?.code, .cancelled)
        }
    }

    func testStreamAndSocketAfterShutdownThrow() async {
        let b = backend()
        await b.shutdown()
        do {
            _ = try await b.stream("GET", "/x", headers: [:], body: nil)
            XCTFail("stream on a closed backend")
        } catch {
            XCTAssertEqual((error as? URLError)?.code, .cancelled)
        }
        do {
            _ = try await b.socket(path: "/ws")
            XCTFail("socket on a closed backend")
        } catch {
            XCTAssertEqual((error as? URLError)?.code, .cancelled)
        }
    }

    /// Shut down mid-request: the request ends instead of hanging, and
    /// later calls are refused.
    func testShutdownDuringRequest() async {
        let b = backend()
        let pending = Task { try await b.request("GET", "/slow", headers: [:], body: nil) }
        try? await Task.sleep(for: .milliseconds(20))
        await b.shutdown()
        _ = await pending.result
        await b.shutdown()
        do {
            _ = try await b.request("GET", "/x", headers: [:], body: nil)
            XCTFail("a closed backend answered")
        } catch {
            XCTAssertEqual((error as? URLError)?.code, .cancelled)
        }
    }
}
