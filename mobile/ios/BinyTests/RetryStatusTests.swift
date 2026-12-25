import XCTest
@testable import Biny

@MainActor
final class RetryStatusTests: XCTestCase {
    private var app: AppModel?

    private func event(_ type: String, _ data: String) throws -> ThreadEvent {
        try XCTUnwrap(ThreadEvent(XCTUnwrap(.parse(#"{"type":"\#(type)","data":\#(data)}"#))))
    }

    func testDecodeAndFormatCountdownAndInFlight() throws {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let data = try XCTUnwrap(JSONValue.parse(#"{"threadId":"t1","attempt":2,"maxAttempts":3,"statusCode":500,"message":"Internal Server Error","retryInMs":3000}"#))
        guard case .set(let status)? = RetryStatus.parse(data, now: now) else {
            return XCTFail("expected .set")
        }
        XCTAssertEqual(status.attempt, 2)
        XCTAssertEqual(status.maxAttempts, 3)
        XCTAssertEqual(status.statusCode, 500)
        XCTAssertEqual(status.remainingSeconds(now: now), 3)

        let enBundle = Bundle(path: Bundle.main.path(forResource: "en", ofType: "lproj") ?? "") ?? .main
        XCTAssertEqual(
            status.formattedLabel(now: now, bundle: enBundle),
            "Upstream error (500) · retrying in 3s (2/3)…"
        )
        XCTAssertEqual(
            status.formattedLabel(now: now.addingTimeInterval(2.1), bundle: enBundle),
            "Upstream error (500) · retrying in 1s (2/3)…"
        )
        XCTAssertEqual(
            status.formattedLabel(now: now.addingTimeInterval(3.0), bundle: enBundle),
            "Upstream error (500) · retrying (2/3)…"
        )

        if let zhPath = Bundle.main.path(forResource: "zh-Hans", ofType: "lproj"),
           let zhBundle = Bundle(path: zhPath) {
            XCTAssertEqual(
                status.formattedLabel(now: now, bundle: zhBundle),
                "上游返回 500，3 秒后重试（第 2/3 次）…"
            )
            XCTAssertEqual(
                status.formattedLabel(now: now.addingTimeInterval(3.0), bundle: zhBundle),
                "上游返回 500，正在第 2/3 次重试…"
            )
        }
    }

    func testDecodeHTTP499WithDetailAndNetworkError() throws {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let enBundle = Bundle(path: Bundle.main.path(forResource: "en", ofType: "lproj") ?? "") ?? .main

        let d499 = try XCTUnwrap(JSONValue.parse(#"{"threadId":"t1","attempt":2,"maxAttempts":3,"statusCode":499,"message":"upstream gateway closed","retryInMs":2000}"#))
        guard case .set(let s499)? = RetryStatus.parse(d499, now: now) else {
            return XCTFail("expected .set for 499")
        }
        XCTAssertEqual(
            s499.formattedLabel(now: now, bundle: enBundle),
            "Upstream error (499) · retrying in 2s (2/3)… · upstream gateway closed"
        )

        let dNet = try XCTUnwrap(JSONValue.parse(#"{"threadId":"t1","attempt":3,"maxAttempts":6,"message":"Connection reset","retryInMs":4000}"#))
        guard case .set(let sNet)? = RetryStatus.parse(dNet, now: now) else {
            return XCTFail("expected .set for network")
        }
        XCTAssertEqual(
            sNet.formattedLabel(now: now, bundle: enBundle),
            "Connection reset · retrying in 4s (3/6)…"
        )

        let dClear = try XCTUnwrap(JSONValue.parse(#"{"threadId":"t1","clear":true}"#))
        XCTAssertEqual(RetryStatus.parse(dClear, now: now), .clear)
    }

    func testThreadModelSetsAndClearsRetryStatus() throws {
        let app = AppModel()
        self.app = app
        let model = ThreadModel(threadId: "t1", app: app)

        model.handle(try event("thread_generating", #"{"id":"t1","isGenerating":true}"#))
        model.handle(try event("generation_retry", #"{"threadId":"t1","attempt":2,"maxAttempts":3,"statusCode":500,"retryInMs":2000}"#))
        XCTAssertEqual(model.retryStatus?.statusCode, 500)
        XCTAssertEqual(model.retryStatus?.attempt, 2)

        // First delta clears immediately.
        model.handle(try event("message_delta", #"{"threadId":"t1","messageId":"m1","deltas":[{"type":"text_append","partIndex":0,"text":"ok"}]}"#))
        XCTAssertNil(model.retryStatus)

        // Empty assistant shell does not clear; non-empty assistant message clears.
        model.handle(try event("generation_retry", #"{"threadId":"t1","attempt":2,"maxAttempts":3,"statusCode":499,"retryInMs":2000}"#))
        model.handle(try event("message_added", #"{"id":"m2","threadId":"t1","message":{"role":"assistant","parts":[]}}"#))
        XCTAssertNotNil(model.retryStatus)
        model.handle(try event("message_added", #"{"id":"m3","threadId":"t1","message":{"role":"assistant","parts":[{"type":"text","text":"hi"}]}}"#))
        XCTAssertNil(model.retryStatus)

        // Reset broadcast does not clear; real turn end clears.
        model.handle(try event("generation_retry", #"{"threadId":"t1","attempt":2,"maxAttempts":3,"statusCode":503,"retryInMs":2000}"#))
        model.handle(try event("thread_generating", #"{"id":"t1","isGenerating":false,"reason":"reset"}"#))
        XCTAssertNotNil(model.retryStatus)
        model.handle(try event("thread_generating", #"{"id":"t1","isGenerating":false}"#))
        XCTAssertNil(model.retryStatus)

        // Explicit clear & generation_error both clear.
        model.handle(try event("generation_retry", #"{"threadId":"t1","attempt":2,"maxAttempts":3,"statusCode":500,"retryInMs":2000}"#))
        model.handle(try event("generation_retry", #"{"threadId":"t1","clear":true}"#))
        XCTAssertNil(model.retryStatus)

        model.handle(try event("generation_retry", #"{"threadId":"t1","attempt":2,"maxAttempts":3,"statusCode":500,"retryInMs":2000}"#))
        model.handle(try event("generation_error", #"{"threadId":"t1","error":"failed"}"#))
        XCTAssertNil(model.retryStatus)
    }
}
