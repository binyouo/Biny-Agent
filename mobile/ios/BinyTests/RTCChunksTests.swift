import XCTest
@testable import Biny

/// The WebRTC direct framing (RTCDirect.swift) must match server-go's
/// rtcdirect.go byte for byte: kind byte, then at most 16 KiB - 1 of payload.
final class RTCChunksTests: XCTestCase {
    private func roundTrip(_ message: URLSessionWebSocketTask.Message) throws -> RTCChunks.Piece? {
        var a = RTCChunks.Assembler()
        let chunks = RTCChunks.split(message)
        var out: RTCChunks.Piece?
        for (i, c) in chunks.enumerated() {
            XCTAssertLessThanOrEqual(c.count, RTCChunks.maxBytes)
            let piece = try a.push(c)
            if i < chunks.count - 1 { XCTAssertNil(piece) } else { out = piece }
        }
        return out
    }

    func testSmallText() throws {
        let chunks = RTCChunks.split(.string("hi"))
        XCTAssertEqual(chunks, [Data([0x01]) + Data("hi".utf8)])
        XCTAssertEqual(try roundTrip(.string("hi")), .text("hi"))
    }

    func testEmptyBinary() throws {
        XCTAssertEqual(RTCChunks.split(.data(Data())), [Data([0x00])])
        XCTAssertEqual(try roundTrip(.data(Data())), .binary(Data()))
    }

    func testLargeBinarySplitsAndJoins() throws {
        let data = Data((0..<100_000).map { UInt8($0 % 251) })
        let chunks = RTCChunks.split(.data(data))
        XCTAssertEqual(chunks.count, 7)
        XCTAssertEqual(chunks.first?.first, 0x02)
        XCTAssertEqual(chunks.last?.first, 0x00)
        XCTAssertEqual(try roundTrip(.data(data)), .binary(data))
    }

    func testExactlyOneChunk() throws {
        let data = Data(repeating: 7, count: RTCChunks.maxBytes - 1)
        XCTAssertEqual(RTCChunks.split(.data(data)).count, 1)
        XCTAssertEqual(try roundTrip(.data(data)), .binary(data))
    }

    func testPingPong() throws {
        var a = RTCChunks.Assembler()
        XCTAssertEqual(try a.push(Data([0x04, 0, 0, 0, 9])), .ping(Data([0, 0, 0, 9])))
        XCTAssertEqual(try a.push(Data([0x05, 1])), .pong(Data([1])))
    }

    func testPingBetweenChunks() throws {
        var a = RTCChunks.Assembler()
        XCTAssertNil(try a.push(Data([0x02, 1, 2])))
        XCTAssertEqual(try a.push(Data([0x04, 7])), .ping(Data([7])))
        XCTAssertEqual(try a.push(Data([0x00, 3])), .binary(Data([1, 2, 3])))
    }

    func testRejectsBadChunks() {
        var a = RTCChunks.Assembler()
        XCTAssertThrowsError(try a.push(Data()))
        XCTAssertThrowsError(try a.push(Data([0x09])))
        var b = RTCChunks.Assembler()
        XCTAssertNil(try b.push(Data([0x03, 0x61])))
        XCTAssertThrowsError(try b.push(Data([0x00, 1])))
    }
}
