import CoreFoundation
import Foundation

enum JSONValue: Codable, Hashable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([JSONValue])
    case object([String: JSONValue])

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() { self = .null }
        else if let value = try? container.decode(Bool.self) { self = .bool(value) }
        else if let value = try? container.decode(Double.self) { self = .number(value) }
        else if let value = try? container.decode(String.self) { self = .string(value) }
        else if let value = try? container.decode([JSONValue].self) { self = .array(value) }
        else { self = .object(try container.decode([String: JSONValue].self)) }
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .null: try container.encodeNil()
        case .bool(let value): try container.encode(value)
        case .number(let value): try container.encode(value)
        case .string(let value): try container.encode(value)
        case .array(let value): try container.encode(value)
        case .object(let value): try container.encode(value)
        }
    }

    subscript(key: String) -> JSONValue? {
        if case .object(let object) = self { return object[key] }
        return nil
    }

    var string: String? {
        if case .string(let value) = self { return value }
        return nil
    }

    var array: [JSONValue]? {
        if case .array(let value) = self { return value }
        return nil
    }

    var number: Double? {
        if case .number(let value) = self { return value }
        return nil
    }

    var bool: Bool? {
        if case .bool(let value) = self { return value }
        return nil
    }

    var foundationValue: Any {
        switch self {
        case .null: return NSNull()
        case .bool(let value): return value
        case .number(let value): return value
        case .string(let value): return value
        case .array(let value): return value.map(\.foundationValue)
        case .object(let value): return value.mapValues(\.foundationValue)
        }
    }

    var displayText: String {
        if case .string(let value) = self { return value }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        guard let data = try? encoder.encode(self) else { return "" }
        return String(decoding: data, as: UTF8.self)
    }

    /// 直接把 Foundation 对象图转为 JSONValue，省去 JSONSerialization + JSONDecoder 往返和异常开销。
    static func from(foundation value: Any) throws -> JSONValue {
        switch value {
        case is NSNull:
            return .null
        case let string as String:
            return .string(string)
        case let number as NSNumber:
            if CFGetTypeID(number) == CFBooleanGetTypeID() {
                return .bool(number.boolValue)
            }
            return .number(number.doubleValue)
        case let array as [Any]:
            return .array(try array.map { try from(foundation: $0) })
        case let dictionary as [String: Any]:
            var object: [String: JSONValue] = [:]
            object.reserveCapacity(dictionary.count)
            for (key, item) in dictionary {
                object[key] = try from(foundation: item)
            }
            return .object(object)
        default:
            let data = try JSONSerialization.data(withJSONObject: ["value": value], options: [.fragmentsAllowed])
            return try JSONDecoder().decode([String: JSONValue].self, from: data)["value"] ?? .null
        }
    }

    func decode<T: Decodable>(_ type: T.Type) throws -> T {
        let data: Data
        switch self {
        case .object, .array:
            data = try JSONSerialization.data(withJSONObject: foundationValue)
        default:
            data = try JSONEncoder().encode(self)
        }
        return try JSONDecoder().decode(T.self, from: data)
    }
}
