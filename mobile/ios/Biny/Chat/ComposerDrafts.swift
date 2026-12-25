// Unsent composer text per thread. The composer is rebuilt every time a
// chat is pushed, so without this a half-written message vanished as soon as
// the reader went back to the thread list. Kept in UserDefaults so it also
// survives the app being closed; attachments are not kept. Per paired
// computer (MacScope): thread ids are each computer's own.

import Foundation
import os

enum ComposerDrafts {
    private static let base = "composer.drafts"

    private struct CacheState: Sendable {
        var dicts: [String: [String: String]] = [:]
        var dirtyKeys: Set<String> = []
        var generation: UInt64 = 0
    }

    private static let store = OSAllocatedUnfairLock(initialState: CacheState())

    private static func cachedDict(forKey key: String) -> [String: String] {
        store.withLock { state in
            if let hit = state.dicts[key] { return hit }
            let loaded = (UserDefaults.standard.dictionary(forKey: key) as? [String: String]) ?? [:]
            state.dicts[key] = loaded
            return loaded
        }
    }

    /// The draft in wire form (`@label` references materialized).
    static func load(_ threadId: String, mac: String?, defaults: UserDefaults = .standard) -> String? {
        let key = MacScope.key(base, mac)
        if defaults === UserDefaults.standard {
            return cachedDict(forKey: key)[threadId]
        }
        return (defaults.dictionary(forKey: key) as? [String: String])?[threadId]
    }

    /// Whether `threadId` currently holds a non-empty unsent draft (information
    /// scent on thread list rows, matching Desktop's `sbDraftPen`).
    static func hasDraft(_ threadId: String, mac: String?, defaults: UserDefaults = .standard) -> Bool {
        if defaults === UserDefaults.standard { DraftPens.read(MacScope.key(threadId, mac)) }
        guard let raw = load(threadId, mac: mac, defaults: defaults) else { return false }
        return !raw.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    static func draftThreadIds(mac: String?, defaults: UserDefaults = .standard) -> Set<String> {
        let key = MacScope.key(base, mac)
        let dict: [String: String]
        if defaults === UserDefaults.standard {
            dict = cachedDict(forKey: key)
        } else {
            guard let raw = defaults.dictionary(forKey: key) as? [String: String] else { return [] }
            dict = raw
        }
        return Set(dict.compactMap { k, v in
            v.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : k
        })
    }

    static func save(_ threadId: String, _ text: String, mac: String?, defaults d: UserDefaults = .standard) {
        let key = MacScope.key(base, mac)
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if d === UserDefaults.standard {
            let scheduledGen: UInt64? = store.withLock { state in
                var all = state.dicts[key] ?? ((UserDefaults.standard.dictionary(forKey: key) as? [String: String]) ?? [:])
                if trimmed.isEmpty {
                    guard all.removeValue(forKey: threadId) != nil else { return nil }
                    DraftPens.change(MacScope.key(threadId, mac))
                } else {
                    guard all[threadId] != text else { return nil }
                    if all.updateValue(text, forKey: threadId) == nil { DraftPens.change(MacScope.key(threadId, mac)) }
                }
                state.dicts[key] = all
                state.dirtyKeys.insert(key)
                state.generation &+= 1
                return state.generation
            }
            if let gen = scheduledGen {
                Task {
                    try? await Task.sleep(for: .milliseconds(350))
                    flush(ifGeneration: gen)
                }
            }
            return
        }
        var all = (d.dictionary(forKey: key) as? [String: String]) ?? [:]
        if trimmed.isEmpty {
            guard all.removeValue(forKey: threadId) != nil else { return }
        } else {
            guard all[threadId] != text else { return }
            all[threadId] = text
        }
        d.set(all, forKey: key)
    }

    /// Synchronously persists all pending draft changes to `UserDefaults.standard`.
    static func flush() {
        flush(ifGeneration: nil)
    }

    private static func flush(ifGeneration expected: UInt64?) {
        let pending: [(String, [String: String])] = store.withLock { state in
            if let expected, state.generation != expected { return [] }
            if expected == nil { state.generation &+= 1 }
            guard !state.dirtyKeys.isEmpty else { return [] }
            let out = state.dirtyKeys.compactMap { k -> (String, [String: String])? in
                guard let dict = state.dicts[k] else { return nil }
                return (k, dict)
            }
            state.dirtyKeys.removeAll(keepingCapacity: true)
            return out
        }
        for (key, dict) in pending {
            UserDefaults.standard.set(dict, forKey: key)
        }
    }
}

/// What was just sent, against a keyboard that puts it back in the field
/// once it has been cleared (a voice keyboard holding its words as marked
/// text commits them again). The guard was armed for 1.5 s only, and a
/// commit that lands later, as it can while the app is busy back from the
/// background, would have left a sent message in the field (Discord:
/// pseudoyu saw one stay; not reproduced). It now stays armed until the
/// first edit after the send, for at most `window`.
struct SentEcho {
    let text: String
    let at: Date

    static let window: TimeInterval = 30

    enum Verdict: Equatable {
        /// The field going empty (the send itself): stay armed.
        case ignore
        /// The sent words came back whole: clear the field.
        case drop
        /// Anything else is the reader typing: stop watching.
        case disarm
    }

    func judge(_ new: String, now: Date = Date()) -> Verdict {
        if new.isEmpty { return .ignore }
        guard now.timeIntervalSince(at) < Self.window else { return .disarm }
        return new.trimmingCharacters(in: .whitespacesAndNewlines) == text ? .drop : .disarm
    }
}
