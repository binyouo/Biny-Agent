// What the share sheet hands Biny. The BinyShare extension stores what was
// shared (text, a link, images, files), then opens the app; the app asks
// which chat it goes to and puts it in that composer.
//
// The two meet in a shared keychain group, which every profile of the team
// already allows (`TEAMID.*`), rather than an app group, which would need
// registering. A share is one payload item (service `biny.share`, account =
// its id) and its files' bytes in chunks (service `biny.share.<id>`); the
// payload is written last, so a share missing it is still being made.

import Foundation
import Security

enum ShareInbox {
    /// The signing team's prefix comes from Info.plist, so any team can build.
    static let accessGroup = (Bundle.main.object(forInfoDictionaryKey: "BinyAppIdentifierPrefix") as? String ?? "") + "com.biny.mobile.share"
    static let service = "biny.share"
    /// Older than this, a share nobody picked up is dropped.
    static let lifetime: TimeInterval = 24 * 60 * 60
    /// Bigger files are named but not carried (the composer's own limit).
    static let maxFileBytes = 20 * 1024 * 1024
    private static let chunkBytes = 512 * 1024

    struct File: Codable, Sendable, Equatable {
        var name: String
        var bytes: Int
        /// 0 when the file was too big to carry.
        var chunks: Int
    }

    struct Payload: Codable, Sendable, Equatable, Identifiable {
        var id: String
        var text: String
        var files: [File]
        var at: Date
    }

    private static func base(_ service: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccessGroup as String: accessGroup,
            kSecUseDataProtectionKeychain as String: true,
        ]
    }

    private static func put(_ data: Data, service: String, account: String) -> Bool {
        var q = base(service)
        q[kSecAttrAccount as String] = account
        SecItemDelete(q as CFDictionary)
        q[kSecValueData as String] = data
        q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        return SecItemAdd(q as CFDictionary, nil) == errSecSuccess
    }

    private static func get(service: String, account: String) -> Data? {
        var q = base(service)
        q[kSecAttrAccount as String] = account
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: AnyObject?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess else { return nil }
        return out as? Data
    }

    /// The extension: one file's bytes, under the share `id`, as its
    /// `index`th file.
    static func storeFile(_ data: Data, name: String, id: String, index: Int) -> File? {
        guard data.count <= maxFileBytes else { return File(name: name, bytes: data.count, chunks: 0) }
        var n = 0
        var offset = 0
        repeat {
            let end = min(offset + chunkBytes, data.count)
            guard put(data.subdata(in: offset..<end), service: "\(service).\(id)", account: "\(index).\(n)") else {
                return nil
            }
            n += 1
            offset = end
        } while offset < data.count
        return File(name: name, bytes: data.count, chunks: n)
    }

    /// The extension, last: the share is complete.
    static func finish(_ payload: Payload) -> Bool {
        guard let data = try? JSONEncoder().encode(payload) else { return false }
        return put(data, service: service, account: payload.id)
    }

    /// The app: shares waiting, oldest first. Stale ones are removed.
    static func pending() -> [Payload] {
        var q = base(service)
        q[kSecReturnData as String] = true
        q[kSecReturnAttributes as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitAll
        var out: AnyObject?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let items = out as? [[String: Any]] else { return [] }
        var payloads: [Payload] = []
        for item in items {
            guard let data = item[kSecValueData as String] as? Data,
                  let p = try? JSONDecoder().decode(Payload.self, from: data) else {
                if let account = item[kSecAttrAccount as String] as? String { remove(account) }
                continue
            }
            if Date().timeIntervalSince(p.at) > lifetime {
                remove(p.id)
                continue
            }
            payloads.append(p)
        }
        return payloads.sorted { $0.at < $1.at }
    }

    /// The app: a file's bytes; nil when they are gone or were too big.
    static func data(of index: Int, in payload: Payload) -> Data? {
        guard payload.files.indices.contains(index) else { return nil }
        let file = payload.files[index]
        guard file.chunks > 0 else { return nil }
        var data = Data(capacity: file.bytes)
        for n in 0..<file.chunks {
            guard let part = get(service: "\(service).\(payload.id)", account: "\(index).\(n)") else { return nil }
            data.append(part)
        }
        return data
    }

    static func remove(_ id: String) {
        var q = base(service)
        q[kSecAttrAccount as String] = id
        SecItemDelete(q as CFDictionary)
        SecItemDelete(base("\(service).\(id)") as CFDictionary)
    }
}
