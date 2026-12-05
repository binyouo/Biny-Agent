import UIKit

@MainActor
final class ThumbnailStore {
    private let cache = NSCache<NSString, UIImage>()
    private var failed = Set<String>()
    private var busy = false
    private var waiters: [CheckedContinuation<Void, Never>] = []

    init() {
        cache.countLimit = 120
        cache.totalCostLimit = 48 * 1024 * 1024
    }

    static func key(projectId: String, path: String) -> String { "\(projectId)\n\(path)" }

    func cached(_ key: String) -> UIImage? { cache.object(forKey: key as NSString) }

    func insert(_ image: UIImage, for key: String) {
        let pixels = image.size.width * image.scale * image.size.height * image.scale
        cache.setObject(image, forKey: key as NSString, cost: Int(pixels) * 4)
        failed.remove(key)
    }

    func removeAll() {
        cache.removeAllObjects()
        failed.removeAll()
    }

    func image(for key: String, fetch: () async throws -> Data) async -> UIImage? {
        if let hit = cached(key) { return hit }
        guard !failed.contains(key) else { return nil }
        await acquire()
        defer { release() }
        if let hit = cached(key) { return hit }
        guard !Task.isCancelled, !failed.contains(key) else { return nil }
        do {
            guard let image = UIImage(data: try await fetch()) else { failed.insert(key); return nil }
            insert(image, for: key)
            return image
        } catch is ThumbnailUnavailable {
            failed.insert(key)
            return nil
        } catch {
            return nil
        }
    }

    private func acquire() async {
        guard busy else { busy = true; return }
        await withCheckedContinuation { waiters.append($0) }
    }

    private func release() {
        if waiters.isEmpty { busy = false } else { waiters.removeFirst().resume() }
    }
}

struct ThumbnailUnavailable: Error {}
