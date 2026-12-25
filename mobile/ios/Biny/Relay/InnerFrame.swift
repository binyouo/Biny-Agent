// Plaintext layout of the inner frames inside the E2E AEAD envelope.
// Port of shared/lib/relayE2E/frames.ts; the two must stay byte-compatible.
//
//   JSON    `{...}`   bytes travel as base64 in "b"; every Mac understands it
//   binary  0x00 | u32 BE headerLen | header JSON | payload
//           the header is the frame without its bytes field, plus
//           "$": "b" (raw bytes) or "s" (UTF-8 text) naming the field the
//           payload fills
//
// Binary goes out only when the Mac answered our `hi` with `bin: 1`, so an
// older Mac keeps getting JSON. Decoding takes either form. Frames handed in
// and out carry bytes as `Data` under "b".

import Compression
import Foundation

enum InnerFrame {
    /// Handshake `hi` field that offers / accepts binary inner frames.
    static let binaryField = "bin"
    /// Handshake `hi` field that offers / accepts raw-deflate compressed binary
    /// `wmsg` text payloads (`"z": 1`). Only active when `bin: 1` is also agreed.
    static let compressField = "gz"
    static let compressMinBytes = 1024
    static let compressMinSavings = 64
    static let maxDecompressedFrame = 64 * 1024 * 1024
    private static let jpegFramePrefix = Data("{\"type\":\"frame\",".utf8)
    /// Handshake `hi` field that offers / accepts streamed request bodies:
    /// `hreq` with `stream: true` and no "b", the body in `hbody` frames,
    /// then `hreqend`; the Mac paces it with `hack {n}`. See frames.ts.
    static let streamedBodiesField = "sb"
    /// Handshake `hi` field that offers / accepts the response window: we
    /// acknowledge the `hchunk` bytes we take in with `hrack {n}`, and the
    /// Mac keeps only a window of response body unacknowledged. See frames.ts.
    static let responseWindowField = "rw"
    /// Handshake `hi` field that offers / accepts strict order: each side
    /// checks that sealed frames arrive numbered 0, 1, 2… with none missing.
    /// The Mac then keeps our tunnel across a drop of its own relay link
    /// (biny-relay 1.5.0 resume) and sends `sync`, which we answer with
    /// `synced`; a frame lost meanwhile fails the tunnel instead of going
    /// unnoticed.
    static let strictOrderField = "so"
    private static let marker: UInt8 = 0x00

    static func encode(_ frame: [String: Any], binary: Bool, compress: Bool = false) -> Data {
        let bytes = frame["b"] as? Data
        if binary {
            var field: String?
            var payload: Data?
            var compressed = false
            if let bytes {
                field = "b"
                payload = bytes
            } else if frame["t"] as? String == "wmsg", let s = frame["s"] as? String {
                field = "s"
                let raw = Data(s.utf8)
                if compress, let packed = deflateRaw(raw) {
                    payload = packed
                    compressed = true
                } else {
                    payload = raw
                }
            }
            if let field, let payload {
                var header = frame
                header[field] = nil
                header["$"] = field
                if compressed { header["z"] = 1 }
                let head = json(header)
                var out = Data(capacity: 5 + head.count + payload.count)
                out.append(marker)
                var len = UInt32(head.count).bigEndian
                withUnsafeBytes(of: &len) { out.append(contentsOf: $0) }
                out.append(head)
                out.append(payload)
                return out
            }
        }
        if let bytes {
            var copy = frame
            copy["b"] = Base64URL.encode(bytes)
            return json(copy)
        }
        return json(frame)
    }

    static func decode(_ plaintext: Data) throws -> [String: Any] {
        let p = plaintext.startIndex
        if plaintext.first == marker {
            guard plaintext.count >= 5 else { throw RelayError.crypto("E2E frame header truncated") }
            let headLen = plaintext[(p + 1)..<(p + 5)].reduce(0) { ($0 << 8) | Int($1) }
            guard 5 + headLen <= plaintext.count else { throw RelayError.crypto("E2E frame header truncated") }
            let headStart = p + 5
            guard var frame = try JSONSerialization.jsonObject(with: plaintext[headStart..<(headStart + headLen)]) as? [String: Any] else {
                throw RelayError.crypto("E2E frame header is not an object")
            }
            let field = frame.removeValue(forKey: "$") as? String
            let isCompressed = (frame.removeValue(forKey: "z") as? NSNumber)?.intValue == 1
            var payload = Data(plaintext[(headStart + headLen)...])
            if isCompressed {
                payload = try inflateRaw(payload, limit: maxDecompressedFrame)
            }
            if field == "s" { frame["s"] = String(decoding: payload, as: UTF8.self) } else { frame["b"] = payload }
            return frame
        }
        guard var frame = try JSONSerialization.jsonObject(with: plaintext) as? [String: Any] else {
            throw RelayError.crypto("E2E frame is not an object")
        }
        if let b = frame["b"] as? String {
            guard let bytes = Base64URL.decode(b) else { throw RelayError.crypto("E2E frame has bad base64") }
            frame["b"] = bytes
        }
        return frame
    }

    static func deflateRaw(_ src: Data) -> Data? {
        guard src.count >= compressMinBytes, !src.starts(with: jpegFramePrefix) else { return nil }
        guard let packed = try? (src as NSData).compressed(using: .zlib) as Data,
              packed.count + compressMinSavings < src.count else { return nil }
        return packed
    }

    /// Streaming raw RFC 1951 inflate bounded by `limit` bytes to guard against zip bombs.
    static func inflateRaw(_ src: Data, limit: Int) throws -> Data {
        let dummy = UnsafeMutablePointer<UInt8>.allocate(capacity: 1)
        defer { dummy.deallocate() }
        var stream = compression_stream(dst_ptr: dummy, dst_size: 0, src_ptr: UnsafePointer(dummy), src_size: 0, state: nil)
        guard compression_stream_init(&stream, COMPRESSION_STREAM_DECODE, COMPRESSION_ZLIB) == COMPRESSION_STATUS_OK else {
            throw RelayError.crypto("E2E deflate init failed")
        }
        defer { compression_stream_destroy(&stream) }
        let chunkSize = 64 * 1024
        let dstBuf = UnsafeMutablePointer<UInt8>.allocate(capacity: chunkSize)
        defer { dstBuf.deallocate() }
        var out = Data()
        return try src.withUnsafeBytes { rawBuf in
            let base = rawBuf.bindMemory(to: UInt8.self).baseAddress ?? UnsafePointer(dummy)
            stream.src_ptr = base
            stream.src_size = rawBuf.count
            while true {
                stream.dst_ptr = dstBuf
                stream.dst_size = chunkSize
                let status = compression_stream_process(&stream, Int32(COMPRESSION_STREAM_FINALIZE.rawValue))
                let produced = chunkSize - stream.dst_size
                if produced > 0 {
                    if out.count + produced > limit {
                        throw RelayError.crypto("E2E compressed frame exceeds size limit")
                    }
                    out.append(dstBuf, count: produced)
                }
                switch status {
                case COMPRESSION_STATUS_OK:
                    continue
                case COMPRESSION_STATUS_END:
                    return out
                default:
                    throw RelayError.crypto("E2E compressed frame corrupt")
                }
            }
        }
    }

    static func json(_ obj: [String: Any]) -> Data {
        (try? JSONSerialization.data(withJSONObject: obj, options: [.withoutEscapingSlashes])) ?? Data("{}".utf8)
    }
}
