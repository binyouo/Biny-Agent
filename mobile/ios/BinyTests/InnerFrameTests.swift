import XCTest
@testable import Biny

/// E2E inner frames: binary with a Mac that offers it, JSON + base64 otherwise.
/// The hex vectors are what the Mac's encoder (shared/lib/relayE2E/frames.ts)
/// emits; frames.test.ts pins the same bytes.
final class InnerFrameTests: XCTestCase {
    private func hex(_ s: String) -> Data {
        var data = Data()
        var i = s.startIndex
        while i < s.endIndex {
            let j = s.index(i, offsetBy: 2)
            data.append(UInt8(s[i..<j], radix: 16)!)
            i = j
        }
        return data
    }

    func testDecodesTheMacsBinaryChunk() throws {
        let frame = try InnerFrame.decode(hex("00000000207b2274223a22686368756e6b222c226964223a226831222c2224223a2262227d010203ff00"))
        XCTAssertEqual(frame["t"] as? String, "hchunk")
        XCTAssertEqual(frame["id"] as? String, "h1")
        XCTAssertEqual(frame["b"] as? Data, Data([1, 2, 3, 255, 0]))
        XCTAssertNil(frame["$"])
    }

    func testDecodesTheMacsBinaryText() throws {
        let frame = try InnerFrame.decode(hex("000000001e7b2274223a22776d7367222c226964223a227732222c2224223a2273227de4bda0e5a5bd20227822"))
        XCTAssertEqual(frame["t"] as? String, "wmsg")
        XCTAssertEqual(frame["s"] as? String, "你好 \"x\"")
        XCTAssertNil(frame["b"])
    }

    func testDecodesAnOlderMacsPaddedBase64() throws {
        // Older Macs send Node's padded standard base64.
        let bytes = Data((0..<300).map { UInt8($0 & 0xff) })
        let json = #"{"t":"hchunk","id":"h3","b":"\#(bytes.base64EncodedString())"}"#
        let frame = try InnerFrame.decode(Data(json.utf8))
        XCTAssertEqual(frame["b"] as? Data, bytes)
    }

    func testBinaryRoundTripCarriesBytesWithoutBase64() throws {
        let body = Data((0..<32768).map { UInt8(($0 * 7 + 3) & 0xff) })
        let wire = InnerFrame.encode(["t": "hreq", "id": "h4", "method": "POST", "path": "/api/x", "headers": ["a": "b"], "b": body], binary: true)
        XCTAssertEqual(wire.first, 0)
        XCTAssertLessThan(wire.count, body.count + 128)
        let frame = try InnerFrame.decode(wire)
        XCTAssertEqual(frame["b"] as? Data, body)
        XCTAssertEqual(frame["path"] as? String, "/api/x")
        XCTAssertEqual((frame["headers"] as? [String: String])?["a"], "b")
    }

    func testTextRoundTripsAsBinaryPayload() throws {
        let wire = InnerFrame.encode(["t": "wmsg", "id": "w5", "s": "{\"k\":\"v\"}"], binary: true)
        XCTAssertEqual(wire.first, 0)
        XCTAssertEqual(try InnerFrame.decode(wire)["s"] as? String, "{\"k\":\"v\"}")
    }

    func testOlderMacGetsJSONWithBase64() throws {
        let bytes = Data([9, 8, 7, 250])
        let wire = InnerFrame.encode(["t": "wmsg", "id": "w6", "b": bytes], binary: false)
        let obj = try JSONSerialization.jsonObject(with: wire) as? [String: Any]
        XCTAssertEqual(obj?["b"] as? String, Base64URL.encode(bytes))
        XCTAssertEqual(try InnerFrame.decode(wire)["b"] as? Data, bytes)
        // Control frames are untouched JSON either way.
        let cancel = InnerFrame.encode(["t": "hcancel", "id": "h7"], binary: true)
        XCTAssertEqual(cancel.first, UInt8(ascii: "{"))
    }

    func testRejectsTruncatedHeader() {
        XCTAssertThrowsError(try InnerFrame.decode(Data([0, 0, 0, 0, 9, 1])))
    }
}
