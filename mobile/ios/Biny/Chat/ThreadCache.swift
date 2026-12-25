import Foundation
import UIKit

/// What the phone last saw of a Mac's chats, kept on disk so a cold start
/// (or a Mac that is out of reach) shows the list and the open
/// conversation at once instead of a spinner while the link comes up.
/// Only a stand-in: the first answer from the Mac replaces it, through the
/// same ledger reconcile a live page uses, so nothing cached can outlive
/// what the Mac says.
struct ThreadCache: Sendable {
    let dir: URL

    /// The newest messages kept per conversation: what the first screen
    /// shows, not the whole history.
    static let messageLimit = 60
    /// Conversations kept; the least recently written go first.
    static let threadLimit = 40

    /// One folder per paired Mac.
    init?(pairing: String?) {
        guard let pairing, let base = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first else { return nil }
        dir = base.appendingPathComponent("threads", isDirectory: true).appendingPathComponent(Self.safe(pairing), isDirectory: true)
    }

    init(dir: URL) { self.dir = dir }

    // MARK: The list

    struct List: Sendable {
        /// To show, none of them generating.
        var threads: [ChatThread]
        var workspaces: [Workspace]
        /// The same as the computer sent it, when the copy knows its ETag.
        var listing: ThreadListing?
    }

    func list() -> List? {
        guard let j = read(Self.listFile) else { return nil }
        let threads = (j["threads"]?.array ?? []).compactMap(ChatThread.init)
        let workspaces = (j["workspaces"]?.array ?? []).compactMap(Workspace.init)
        guard !threads.isEmpty else { return nil }
        guard let etag = j["etag"]?.string else { return List(threads: threads, workspaces: workspaces, listing: nil) }
        let generating = Set((j["generating"]?.array ?? []).compactMap(\.string))
        var listing = ThreadListing(etag: etag, threads: generating.isEmpty ? threads : threads.map { t in
            guard generating.contains(t.id) else { return t }
            var t = t
            t.isGenerating = true
            return t
        })
        // The changes since, in order. One cut short by a crash, or left
        // from another list, ends it: what came before still stands.
        let changes = (try? Data(contentsOf: dir.appendingPathComponent(Self.changesFile))) ?? Data()
        var read = changes.startIndex
        while read < changes.endIndex, let end = changes[read...].firstIndex(of: 0x0A) {
            guard let c = JSONValue.parse(Data(changes[read..<end])), let change = c["change"],
                  let next = listing.with(change, etag: c["etag"]?.string) else { break }
            listing = next
            read = end + 1
        }
        if read == changes.endIndex, let etag = listing.etag {
            let dir = dir
            Self.io.async {
                guard Self.lastList?.dir != dir else { return }
                Self.lastList = LastList(dir: dir, etag: etag, workspaces: workspaces, changes: changes.count)
            }
        }
        return List(threads: listing.threads.map { t in
            guard t.isGenerating else { return t }
            var t = t
            t.isGenerating = false
            return t
        }, workspaces: workspaces, listing: listing)
    }

    /// Keeps `listing` as the computer sent it: with its ETag, the next cold
    /// start asks for what changed since instead of all of it.
    func save(listing: ThreadListing, workspaces: [Workspace]) {
        let me = self
        Self.io.async {
            // Every return to the app comes here, most with the list that is
            // already on disk or a chat or two away from it: writing it all
            // again was most of what the app did then.
            let file = me.dir.appendingPathComponent(Self.listFile)
            let last = Self.lastList.flatMap { l in
                l.dir == me.dir && l.workspaces == workspaces && FileManager.default.fileExists(atPath: file.path) ? l : nil
            }
            if let last, last.etag == listing.etag { return }
            Self.lastList = nil
            let size: Int
            if let last, let added = me.addChange(to: last, listing) {
                size = added
            } else {
                guard me.writeList(listing, workspaces: workspaces) else { return }
                size = 0
            }
            if let etag = listing.etag { Self.lastList = LastList(dir: me.dir, etag: etag, workspaces: workspaces, changes: size) }
        }
    }

    /// The changes' size with `listing`'s added; nil when it isn't one
    /// change away from `last`, or it is time for the whole list again.
    private func addChange(to last: LastList, _ listing: ThreadListing) -> Int? {
        guard let etag = listing.etag, let change = listing.change, change["base"]?.string == last.etag else { return nil }
        var line = JSONValue.object(["etag": .string(etag), "change": change]).encoded()
        line.append(0x0A)
        let size = last.changes + line.count
        guard size <= Self.changesLimit else { return nil }
        let file = dir.appendingPathComponent(Self.changesFile)
        do {
            if last.changes == 0 {
                try line.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            } else {
                let h = try FileHandle(forWritingTo: file)
                defer { try? h.close() }
                try h.seekToEnd()
                try h.write(contentsOf: line)
            }
            return size
        } catch { return nil }
    }

    private func writeList(_ listing: ThreadListing, workspaces: [Workspace]) -> Bool {
        var value: [String: JSONValue] = [
            "threads": .array(listing.threads.map { $0.cacheJSON.saying(flags: ChatThread.flags) }),
            "workspaces": .array(workspaces.map(\.cacheJSON)),
            "generating": .array(listing.threads.filter(\.isGenerating).map { .string($0.id) }),
        ]
        if let etag = listing.etag { value["etag"] = .string(etag) }
        let data = JSONValue.object(value).encoded()
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        // First, so none is ever read on top of a list it isn't from.
        try? FileManager.default.removeItem(at: dir.appendingPathComponent(Self.changesFile))
        do {
            try data.write(to: dir.appendingPathComponent(Self.listFile), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            return true
        } catch { return false }
    }

    private static let listFile = "list.json"
    /// What changed since `list.json` was written, a line each: the
    /// server's own difference, about 1 KB a chat, instead of the whole
    /// list again. Past the limit the list is written anew.
    private static let changesFile = "list-changes.jsonl"
    private static let changesLimit = 48 << 10

    private struct LastList {
        var dir: URL
        var etag: String
        var workspaces: [Workspace]
        var changes: Int
    }

    /// What is on disk, the changes included. Only touched on `io`.
    nonisolated(unsafe) private static var lastList: LastList?

    // MARK: One conversation

    struct Conversation: Sendable {
        var thread: ChatThread
        var messages: [ChatMessage]
    }

    private final class CachedConversation: @unchecked Sendable {
        let value: Conversation
        init(_ value: Conversation) { self.value = value }
    }

    /// Bounded RAM hot cache so switching back to a recently opened or fetched
    /// conversation avoids synchronous disk reads and JSON parsing on the main
    /// thread. Auto-evicted by NSCache and cleared on memory warnings.
    nonisolated(unsafe) private static let memCache: NSCache<NSString, CachedConversation> = {
        let c = NSCache<NSString, CachedConversation>()
        c.countLimit = 24
        NotificationCenter.default.addObserver(
            forName: UIApplication.didReceiveMemoryWarningNotification,
            object: nil,
            queue: nil
        ) { _ in
            Self.memCache.removeAllObjects()
        }
        return c
    }()

    private static func memKey(dir: URL, file: String) -> String {
        "\(dir.path)/\(file)"
    }

    func conversation(_ threadId: String) -> Conversation? {
        let file = Self.threadFile(threadId)
        let key = Self.memKey(dir: dir, file: file)
        if let hit = Self.memCache.object(forKey: key as NSString) {
            return hit.value
        }
        guard let j = read(file), let t = j["thread"].flatMap(ChatThread.init) else { return nil }
        let messages = (j["messages"]?.array ?? []).compactMap(ChatMessage.init)
        let conv = Conversation(thread: t, messages: messages)
        Self.memCache.setObject(CachedConversation(conv), forKey: key as NSString)
        return conv
    }

    /// The copy if it is already in memory: never touches the disk, so a
    /// page opening on the main thread can ask. Reading and decoding the
    /// file put a few to tens of ms into the frame of the tap that opened
    /// the chat (postmortem/378).
    func cached(_ threadId: String) -> Conversation? {
        Self.memCache.object(forKey: Self.memKey(dir: dir, file: Self.threadFile(threadId)) as NSString)?.value
    }

    /// `cached`, else the copy read on the cache's own queue, in order with
    /// its writes.
    func load(_ threadId: String) async -> Conversation? {
        if let hit = cached(threadId) { return hit }
        let me = self
        return await withCheckedContinuation { cont in
            Self.io.async { cont.resume(returning: me.conversation(threadId)) }
        }
    }

    /// Reads these conversations into memory in the background, so
    /// opening one finds it in `cached`.
    func prewarm(_ threadIds: [String]) {
        let me = self
        for id in threadIds where cached(id) == nil {
            Self.io.async { _ = me.conversation(id) }
        }
    }

    /// The tail of the conversation; optimistic bubbles stay out (the
    /// outbox owns those, and restores them itself). JSON construction and
    /// disk I/O run off the main thread on `Self.io`.
    func save(thread: ChatThread, messages: [ChatMessage]) {
        let kept = Array(messages.filter { !$0.isOptimistic }.suffix(Self.messageLimit))
        let dir = dir
        let file = Self.threadFile(thread.id)
        let key = Self.memKey(dir: dir, file: file)
        Self.io.async {
            let threadJSON = thread.cacheJSON
            let messageJSONs = kept.map(\.cacheJSON)
            let value: JSONValue = .object(["thread": threadJSON, "messages": .array(messageJSONs)])
            let data = value.encoded()
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            try? data.write(to: dir.appendingPathComponent(file), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            if let normalizedThread = ChatThread(threadJSON) {
                let normalizedMessages = messageJSONs.compactMap(ChatMessage.init)
                Self.memCache.setObject(
                    CachedConversation(Conversation(thread: normalizedThread, messages: normalizedMessages)),
                    forKey: key as NSString
                )
            }
        }
        prune()
    }

    func remove(_ threadId: String) {
        let file = Self.threadFile(threadId)
        let key = Self.memKey(dir: dir, file: file)
        Self.memCache.removeObject(forKey: key as NSString)
        let url = dir.appendingPathComponent(file)
        Self.io.async {
            Self.memCache.removeObject(forKey: key as NSString)
            try? FileManager.default.removeItem(at: url)
        }
    }

    static func threadFile(_ id: String) -> String { "thread-" + safe(id) + ".json" }

    private static func safe(_ s: String) -> String {
        s.unicodeScalars.map { CharacterSet.alphanumerics.contains($0) || $0 == "-" ? String($0) : "_" }.joined()
    }

    private func prune() {
        let dir = dir
        Self.io.async {
            let fm = FileManager.default
            let urls = (try? fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.contentModificationDateKey])) ?? []
            let threads = urls.filter { $0.lastPathComponent.hasPrefix("thread-") }
            guard threads.count > Self.threadLimit else { return }
            func modified(_ u: URL) -> Date { (try? u.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast }
            for u in threads.sorted(by: { modified($0) > modified($1) }).dropFirst(Self.threadLimit) {
                Self.memCache.removeObject(forKey: Self.memKey(dir: dir, file: u.lastPathComponent) as NSString)
                try? fm.removeItem(at: u)
            }
        }
    }

    private static let io = DispatchQueue(label: "com.biny.mobile.thread-cache", qos: .utility)
    static func flushForTesting() { io.sync {} }

    private func read(_ name: String) -> JSONValue? {
        guard let data = try? Data(contentsOf: dir.appendingPathComponent(name)) else { return nil }
        return JSONValue.parse(data)
    }
}

// The wire shape back out of the models, for the cache. Each model keeps
// the JSON it was read from; the fields the phone edits in place (streamed
// text, a rename, reactions) are written over it.

private let cacheISO = Date.ISO8601FormatStyle(includingFractionalSeconds: true)

extension ChatThread {
    var cacheJSON: JSONValue {
        var o = raw.object ?? [:]
        o["id"] = .string(id)
        o["title"] = .string(title)
        o["model"] = model.map(JSONValue.string) ?? .null
        o["reasoningEffort"] = reasoningEffort.map(JSONValue.string) ?? .null
        o["fastMode"] = fastMode.map(JSONValue.bool) ?? .null
        o["isFavorited"] = .bool(isFavorited)
        o["workspaceId"] = workspaceId.map(JSONValue.string) ?? .null
        // A turn that was running when the copy was taken is long over by
        // the time it is read back; the Mac says if one still is.
        o["isGenerating"] = .bool(false)
        return .object(o)
    }
}

extension Workspace {
    var cacheJSON: JSONValue {
        .object([
            "id": .string(id), "name": .string(name), "path": .string(path),
            "isTemporary": .bool(isTemporary), "isSession": .bool(isSession), "isWorktree": .bool(isWorktree),
            "parentWorkspaceId": parentWorkspaceId.map(JSONValue.string) ?? .null,
            "threadCount": .number(Double(threadCount)),
        ])
    }
}

extension Part {
    var cacheJSON: JSONValue {
        var o = raw.object ?? [:]
        switch kind {
        case .text, .reasoning: o["text"] = .string(text)
        case .tool:
            if input != .null { o["input"] = input }
            if output != .null { o["output"] = output }
            if let errorText { o["errorText"] = .string(errorText) }
            if let so = streamingOutput { o["streamingOutput"] = ["stdout": .string(so.stdout), "stderr": .string(so.stderr)] }
        default: break
        }
        // Whatever was still streaming stopped with the app.
        if let state { o["state"] = .string(state == "streaming" ? "done" : state) }
        if let reasoningDuration { o["reasoningDurationMs"] = .number(reasoningDuration * 1000) }
        return .object(o)
    }
}

extension ChatMessage {
    var cacheJSON: JSONValue {
        var meta = metadata.raw.object ?? [:]
        if let slotId = metadata.slotId { meta["slotId"] = .string(slotId) }
        if !metadata.reactions.isEmpty || meta["reactions"] != nil {
            meta["reactions"] = .array(metadata.reactions.map(\.json))
        }
        return .object([
            "id": .string(id),
            "threadId": .string(threadId),
            "createdAt": .string(cacheISO.format(createdAt)),
            "message": ["role": .string(role.rawValue), "parts": .array(parts.map(\.cacheJSON))],
            "metadata": .object(meta),
        ])
    }
}
