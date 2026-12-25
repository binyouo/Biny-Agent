// A tolerant JSON tree. The chat API's message parts are heterogeneous
// (tool inputs/outputs are arbitrary), so models decode into this rather
// than fighting Codable's rigidity.

import Foundation

enum JSONValue: Sendable, Equatable, Hashable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([JSONValue])
    case object([String: JSONValue])

    init(any: Any?) {
        switch any {
        case nil, is NSNull: self = .null
        case let n as NSNumber:
            // NSNumber must be checked BEFORE `as Bool`: Foundation bridges the
            // integers 0 and 1 to Bool as well, which turned `partIndex: 1` into
            // `true` and broke every streaming delta aimed at part 1. Only a
            // real CFBoolean (objCType "c"/"B") is a bool.
            let t = String(cString: n.objCType)
            if n === kCFBooleanTrue || n === kCFBooleanFalse || t == "c" || t == "B" { self = .bool(n.boolValue) } else { self = .number(n.doubleValue) }
        case let b as Bool: self = .bool(b)
        case let i as Int: self = .number(Double(i))
        case let d as Double: self = .number(d)
        case let s as String: self = .string(Self.native(s))
        case let a as [Any]: self = .array(a.map { JSONValue(any: $0) })
        case let o as [String: Any]:
            var out: [String: JSONValue] = [:]
            out.reserveCapacity(o.count)
            for (k, v) in o { out[Self.native(k)] = JSONValue(any: v) }
            self = .object(out)
        default: self = .string(String(describing: any!))
        }
    }

    /// A native UTF-8 copy of a string JSONSerialization handed back as a
    /// bridged NSString. Bridged strings compare through the slow path
    /// (Unicode normalization, characterAtIndex) every time, and a long chat
    /// compares its whole message list on every update: profiled, that was
    /// most of the main thread while scrolling a long conversation.
    private static func native(_ s: String) -> String {
        var c = s
        c.makeContiguousUTF8()
        return c
    }

    var any: Any {
        switch self {
        case .null: return NSNull()
        case .bool(let b): return b
        case .number(let n): return n == n.rounded() && abs(n) < 1e15 ? Int(n) as Any : n
        case .string(let s): return s
        case .array(let a): return a.map(\.any)
        case .object(let o): return o.mapValues(\.any)
        }
    }

    subscript(key: String) -> JSONValue? {
        if case .object(let o) = self { return o[key] }
        return nil
    }

    subscript(index: Int) -> JSONValue? {
        if case .array(let a) = self, a.indices.contains(index) { return a[index] }
        return nil
    }

    var string: String? { if case .string(let s) = self { return s }; return nil }
    var double: Double? { if case .number(let n) = self { return n }; return nil }
    var int: Int? { double.map { Int($0) } }
    var bool: Bool? {
        switch self {
        case .bool(let b): return b
        case .number(let n): return n != 0
        case .string(let s): return s == "true"
        default: return nil
        }
    }
    var array: [JSONValue]? { if case .array(let a) = self { return a }; return nil }
    var object: [String: JSONValue]? { if case .object(let o) = self { return o }; return nil }
    var isNull: Bool { if case .null = self { return true }; return false }
    /// Whether JavaScript, and so the server, takes it as on: a missing,
    /// null, false, 0 or "" one is off.
    var truthy: Bool {
        switch self {
        case .null: return false
        case .bool(let b): return b
        case .number(let n): return n != 0 && !n.isNaN
        case .string(let s): return !s.isEmpty
        case .array, .object: return true
        }
    }

    static func parse(_ data: Data) -> JSONValue? {
        if let any = try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed]) { return JSONValue(any: any) }
        // JavaScript writes half of an emoji cut in two as a lone `\ud83d`,
        // and JSONSerialization refuses the whole document over it, so one
        // truncated title made a chat "Couldn't load". Swap the strays for
        // U+FFFD and try once more.
        guard let repaired = repairingLoneSurrogates(data),
              let any = try? JSONSerialization.jsonObject(with: repaired, options: [.fragmentsAllowed]) else { return nil }
        return JSONValue(any: any)
    }

    /// `data` with every `\uD800`–`\uDFFF` escape that isn't half of a
    /// high-low pair replaced by `\uFFFD`, or nil when there are none.
    static func repairingLoneSurrogates(_ data: Data) -> Data? {
        let b = [UInt8](data)
        func unit(at i: Int) -> UInt16? {
            guard i + 5 < b.count, b[i] == UInt8(ascii: "\\"), b[i + 1] == UInt8(ascii: "u"),
                  let v = UInt16(String(decoding: b[(i + 2)..<(i + 6)], as: UTF8.self), radix: 16) else { return nil }
            return v
        }
        var out: [UInt8] = []
        out.reserveCapacity(b.count)
        var changed = false
        var i = 0
        while i < b.count {
            guard b[i] == UInt8(ascii: "\\"), i + 1 < b.count else { out.append(b[i]); i += 1; continue }
            guard let u = unit(at: i) else {
                // Any other escape: copy it whole, so `\\` never pairs with the next byte.
                out.append(b[i]); out.append(b[i + 1]); i += 2; continue
            }
            if (0xD800...0xDBFF).contains(u), let low = unit(at: i + 6), (0xDC00...0xDFFF).contains(low) {
                out.append(contentsOf: b[i..<(i + 12)]); i += 12
            } else if (0xD800...0xDFFF).contains(u) {
                out.append(contentsOf: Array("\\ufffd".utf8)); i += 6; changed = true
            } else {
                out.append(contentsOf: b[i..<(i + 6)]); i += 6
            }
        }
        return changed ? Data(out) : nil
    }

    static func parse(_ text: String) -> JSONValue? { parse(Data(text.utf8)) }

    func encoded(pretty: Bool = false) -> Data {
        var opts: JSONSerialization.WritingOptions = [.fragmentsAllowed, .withoutEscapingSlashes]
        if pretty { opts.insert(.prettyPrinted); opts.insert(.sortedKeys) }
        return (try? JSONSerialization.data(withJSONObject: any, options: opts)) ?? Data()
    }

    var text: String { String(decoding: encoded(), as: UTF8.self) }
    var prettyText: String { String(decoding: encoded(pretty: true), as: UTF8.self) }

    /// This object without the fields that say nothing: null, an empty list
    /// or object, and the `flags` that are false. A chat's row has 22 fields
    /// and says something in six or seven of them, two thousand rows at a
    /// time.
    func saying(flags: Set<String>) -> JSONValue {
        guard case .object(let o) = self else { return self }
        let says: (String, JSONValue) -> Bool = { key, v in
            switch v {
            case .null: false
            case .bool(let b): b || !flags.contains(key)
            case .array(let a): !a.isEmpty
            case .object(let o): !o.isEmpty
            default: true
            }
        }
        var n = 0
        for (k, v) in o where says(k, v) { n += 1 }
        if n == o.count { return self }
        // Sized for what stays: `filter` keeps the storage of all of it.
        var out: [String: JSONValue] = [:]
        out.reserveCapacity(n)
        for (k, v) in o where says(k, v) { out[k] = v }
        return .object(out)
    }

    /// Shallow merge for objects; other values are replaced.
    func merging(_ other: JSONValue) -> JSONValue {
        guard case .object(var a) = self, case .object(let b) = other else { return other }
        for (k, v) in b { a[k] = v }
        return .object(a)
    }
}

extension JSONValue: ExpressibleByStringLiteral, ExpressibleByDictionaryLiteral, ExpressibleByArrayLiteral, ExpressibleByBooleanLiteral, ExpressibleByIntegerLiteral {
    init(stringLiteral value: String) { self = .string(value) }
    init(dictionaryLiteral elements: (String, JSONValue)...) { self = .object(Dictionary(elements, uniquingKeysWith: { $1 })) }
    init(arrayLiteral elements: JSONValue...) { self = .array(elements) }
    init(booleanLiteral value: Bool) { self = .bool(value) }
    init(integerLiteral value: Int) { self = .number(Double(value)) }
}

extension Date {
    /// Parse the server's ISO-8601 strings (with fractional seconds).
    static func fromISO(_ s: String?) -> Date? {
        guard let s else { return nil }
        if let d = try? Date(s, strategy: .iso8601.year().month().day().time(includingFractionalSeconds: true)) { return d }
        return try? Date(s, strategy: .iso8601)
    }
}
