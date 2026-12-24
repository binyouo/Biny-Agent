// Topology deltas on /ws/herdr?delta=1 (electron/herdr/snapshotDelta.ts):
// after one whole snapshot the Mac sends only the list entries and top-level
// fields that changed, numbered by seq. A busy Mac's snapshot is ~170 KB and
// changes several times a minute, usually in one pane; through the relay the
// phone got all of it every time. A delta that doesn't fit what is held here
// makes the socket redial for a whole snapshot.

import Foundation

enum HerdrSnapshotDelta {
    /// The lists sent entry by entry, and the field naming each entry.
    static let lists: [String: String] = [
        "workspaces": "workspace_id",
        "tabs": "tab_id",
        "panes": "pane_id",
        "layouts": "tab_id",
        "agents": "pane_id",
    ]

    /// `prev` with the delta message `d` applied; nil when it doesn't fit.
    static func apply(_ d: JSONValue, to prev: JSONValue) -> JSONValue? {
        guard case .object(let before) = prev else { return nil }
        var next = before
        if let unset = d["unset"] {
            guard let keys = strings(unset) else { return nil }
            for k in keys { next[k] = nil }
        }
        if let set = d["set"] {
            guard case .object(let fields) = set else { return nil }
            for (k, v) in fields { next[k] = v }
        }
        if case .object(let deltas)? = d["lists"] {
            for (key, ld) in deltas {
                guard let idKey = lists[key], case .array(let items)? = before[key], let ids = ids(items, idKey) else { return nil }
                var byID = Dictionary(uniqueKeysWithValues: zip(ids, items))
                if let r = ld["remove"] {
                    guard let gone = strings(r) else { return nil }
                    for id in gone { byID[id] = nil }
                }
                if let u = ld["upsert"] {
                    guard case .array(let changed) = u else { return nil }
                    for item in changed {
                        guard let id = item[idKey]?.string else { return nil }
                        byID[id] = item
                    }
                }
                let order: [String]
                if let o = ld["order"] {
                    guard let named = strings(o) else { return nil }
                    order = named
                } else {
                    order = ids.filter { byID[$0] != nil }
                }
                // Every entry placed exactly once: a new one needs an order naming it.
                guard order.count == byID.count, Set(order).count == order.count else { return nil }
                var list: [JSONValue] = []
                list.reserveCapacity(order.count)
                for id in order {
                    guard let item = byID[id] else { return nil }
                    list.append(item)
                }
                next[key] = .array(list)
            }
        } else if d["lists"] != nil {
            return nil
        }
        return .object(next)
    }

    /// Ids of a list in order; nil when an entry has none or one repeats.
    private static func ids(_ items: [JSONValue], _ key: String) -> [String]? {
        var out: [String] = []
        var seen = Set<String>()
        out.reserveCapacity(items.count)
        for item in items {
            guard let id = item[key]?.string, seen.insert(id).inserted else { return nil }
            out.append(id)
        }
        return out
    }

    private static func strings(_ v: JSONValue) -> [String]? {
        guard case .array(let a) = v else { return nil }
        var out: [String] = []
        for x in a {
            guard let s = x.string else { return nil }
            out.append(s)
        }
        return out
    }
}
