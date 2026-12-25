// Sent messages the Mac has not acknowledged yet, per thread. The composer
// clears the moment the reader sends, so until the Mac echoes the message
// back this is the only copy: kept in UserDefaults, it survives the app
// being closed or killed while the link is down, and the chat restores it
// as an unsent bubble with Retry (Discord report: a message sent during a
// ten-minute disconnect was simply gone). Attachments are not kept; a
// voice message keeps its clip (the recording on the phone, or the Mac's
// copy once uploaded) as long as the file is still there. Kept
// per paired computer (MacScope): a message waiting for one computer stays
// with it while another is on screen, and comes back when it is again.

import Foundation

enum SendOutbox {
    struct Entry: Codable, Equatable {
        let id: String
        let text: String
        let at: Date
        var voice: VoiceNote? = nil
    }

    private static let base = "chat.outbox"
    /// Older than this, an unsent message is stale enough to drop.
    private static let maxAge: TimeInterval = 7 * 24 * 3600

    static func entries(_ threadId: String, mac: String?, defaults: UserDefaults = .standard) -> [Entry] {
        let cutoff = Date().addingTimeInterval(-maxAge)
        return (load(mac, defaults)[threadId] ?? []).filter { $0.at > cutoff }
    }

    static func put(_ threadId: String, id: String, text: String, voice: VoiceNote? = nil, mac: String?, defaults: UserDefaults = .standard) {
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        var all = load(mac, defaults)
        var list = all[threadId] ?? []
        list.removeAll { $0.id == id }
        list.append(Entry(id: id, text: text, at: Date(), voice: voice))
        all[threadId] = list
        store(all, mac, defaults)
    }

    static func remove(_ threadId: String, id: String, mac: String?, defaults: UserDefaults = .standard) {
        var all = load(mac, defaults)
        guard var list = all[threadId], list.contains(where: { $0.id == id }) else { return }
        list.removeAll { $0.id == id }
        all[threadId] = list.isEmpty ? nil : list
        store(all, mac, defaults)
    }

    /// A draft's entries, once the chat it was got its id on the computer.
    static func rename(_ from: String, to: String, mac: String?, defaults: UserDefaults = .standard) {
        guard from != to else { return }
        var all = load(mac, defaults)
        guard let moved = all.removeValue(forKey: from) else { return }
        let there = all[to] ?? []
        all[to] = there + moved.filter { m in !there.contains { $0.id == m.id } }
        store(all, mac, defaults)
    }

    private static func load(_ mac: String?, _ defaults: UserDefaults) -> [String: [Entry]] {
        guard let data = defaults.data(forKey: MacScope.key(base, mac)) else { return [:] }
        do {
            return try JSONDecoder().decode([String: [Entry]].self, from: data)
        } catch {
            // Unreadable (an older shape): start over rather than fail sends.
            return [:]
        }
    }

    private static func store(_ all: [String: [Entry]], _ mac: String?, _ defaults: UserDefaults) {
        do {
            defaults.set(try JSONEncoder().encode(all), forKey: MacScope.key(base, mac))
        } catch {
            // Encoding plain strings and dates cannot fail in practice; the
            // in-memory bubble and Retry still cover this session.
        }
    }
}
