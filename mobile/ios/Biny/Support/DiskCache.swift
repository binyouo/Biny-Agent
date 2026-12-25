// Bytes fetched from the Mac, kept on the phone across launches: a chat
// full of pictures came down again, over the relay, every time it was
// opened (Discord: Spike — slow and unreliable through the relay).

import CryptoKit
import Foundation

/// A size-capped folder of files in Caches, one per key, least recently
/// used first out. Only for bytes that never change under their key: a
/// gallery-cache URL (named by the content's hash, or written once under its
/// message id) or a workspace file at a given size and modification time.
/// iOS may empty Caches when storage runs low; a miss just fetches again.
final class DiskCache: @unchecked Sendable {
    static let shared = DiskCache(
        directory: FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("RemoteFiles", isDirectory: true),
        capacity: 500 << 20
    )

    let directory: URL
    let capacity: Int
    private let lock = NSLock()
    /// Bytes in the folder; nil until first counted.
    private var total: Int?

    init(directory: URL, capacity: Int) {
        self.directory = directory
        self.capacity = capacity
    }

    /// The file name for `parts` (a paired computer, then what names the
    /// bytes there): a hash, so a path never reaches the file system and
    /// two computers' `/api/gallery/cache/x.png` stay apart.
    static func key(_ parts: String...) -> String {
        SHA256.hash(data: Data(parts.joined(separator: "\n").utf8))
            .prefix(20).map { String(format: "%02x", $0) }.joined()
    }

    func data(for key: String) -> Data? {
        lock.lock(); defer { lock.unlock() }
        let url = file(key)
        guard let data = try? Data(contentsOf: url), !data.isEmpty else { return nil }
        // Read just now: last to be evicted.
        try? FileManager.default.setAttributes([.modificationDate: Date()], ofItemAtPath: url.path)
        return data
    }

    func store(_ data: Data, for key: String) {
        guard !data.isEmpty, data.count <= capacity else { return }
        lock.lock(); defer { lock.unlock() }
        let fm = FileManager.default
        try? fm.createDirectory(at: directory, withIntermediateDirectories: true)
        let url = file(key)
        var size = total ?? count()
        let old = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
        guard (try? data.write(to: url, options: [.atomic])) != nil else { total = size; return }
        size += data.count - old
        if size > capacity { size = trim(to: capacity * 9 / 10) }
        total = size
    }

    /// Drops `key`'s file: bytes that turned out not to be what they were kept as.
    func remove(_ key: String) {
        lock.lock(); defer { lock.unlock() }
        let url = file(key)
        let n = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
        if (try? FileManager.default.removeItem(at: url)) != nil, let t = total { total = t - n }
    }

    func removeAll() {
        lock.lock(); defer { lock.unlock() }
        try? FileManager.default.removeItem(at: directory)
        total = 0
    }

    private func file(_ key: String) -> URL { directory.appendingPathComponent(key) }

    private func entries() -> [(url: URL, size: Int, used: Date)] {
        let keys: [URLResourceKey] = [.fileSizeKey, .contentModificationDateKey, .isRegularFileKey]
        let urls = (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: keys)) ?? []
        return urls.compactMap { url in
            guard let v = try? url.resourceValues(forKeys: Set(keys)), v.isRegularFile == true else { return nil }
            return (url: url, size: v.fileSize ?? 0, used: v.contentModificationDate ?? .distantPast)
        }
    }

    private func count() -> Int { entries().reduce(0) { $0 + $1.size } }

    /// Oldest-read first until the folder holds `limit` bytes; the new total.
    private func trim(to limit: Int) -> Int {
        let all = entries().sorted { $0.used < $1.used }
        var size = all.reduce(0) { $0 + $1.size }
        for e in all where size > limit {
            if (try? FileManager.default.removeItem(at: e.url)) != nil { size -= e.size }
        }
        return size
    }
}
