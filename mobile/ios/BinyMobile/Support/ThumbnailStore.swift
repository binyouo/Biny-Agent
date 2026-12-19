import UIKit

/// 用户消息里图片附件的缩略图：本机上传时留下的预览和向电脑按需读取的缩略图共用一份有上限的内存缓存。
/// 读取逐个进行，避免一屏历史图片同时占满上行链路和电脑的单通道发送缓冲；离开页面后还没轮到的读取直接放弃。
@MainActor
final class ThumbnailStore {
    private let cache = NSCache<NSString, UIImage>()
    /// 电脑明确无法生成缩略图的附件（不是图片、文件已删除等）；这次连接电脑期间不再重复请求。
    private var failed = Set<String>()
    private var busy = false
    private var waiters: [CheckedContinuation<Void, Never>] = []

    init() {
        cache.countLimit = 120
        cache.totalCostLimit = 48 * 1024 * 1024
    }

    /// 附件路径只在所属项目的附件存储里有意义，键里带上项目。
    static func key(projectId: String, path: String) -> String { "\(projectId)\n\(path)" }

    func cached(_ key: String) -> UIImage? { cache.object(forKey: key as NSString) }

    func insert(_ image: UIImage, for key: String) {
        let pixels = image.size.width * image.scale * image.size.height * image.scale
        cache.setObject(image, forKey: key as NSString, cost: Int(pixels) * 4)
        failed.remove(key)
    }

    /// 换了电脑后附件属于另一台电脑，全部丢弃。
    func removeAll() {
        cache.removeAllObjects()
        failed.removeAll()
    }

    /// 读取并缓存一张缩略图。`fetch` 抛出 `ThumbnailUnavailable` 表示电脑明确不能提供，之后不再请求；
    /// 其它失败（断线、结果未知）下次出现时再试。
    func image(for key: String, fetch: () async throws -> Data) async -> UIImage? {
        if let hit = cached(key) { return hit }
        guard !failed.contains(key) else { return nil }
        await acquire()
        defer { release() }
        if let hit = cached(key) { return hit }
        guard !Task.isCancelled, !failed.contains(key) else { return nil }
        do {
            let bytes = try await fetch()
            let image = await Task.detached(priority: .userInitiated) { UIImage(data: bytes) }.value
            guard let image else { failed.insert(key); return nil }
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
        // 被唤醒时占用权已经直接交给这里。
        await withCheckedContinuation { waiters.append($0) }
    }

    private func release() {
        if waiters.isEmpty { busy = false } else { waiters.removeFirst().resume() }
    }
}

/// 电脑明确回复无法提供这张缩略图。
struct ThumbnailUnavailable: Error {}
