import Foundation

/// Accessibility-tree diffing for `get_app_state`.
///
/// Codex's model-facing contract (`@oai/sky` docs/sky-window-api.md) takes a
/// `disableDiff` flag on `get_app_state`, whose wording gives the default away:
/// "Return a FULL accessibility tree instead of a diff from the previous tree."
/// So a diff is what an agent normally receives.
///
/// This matters far beyond tidiness. A real app window is hundreds of elements;
/// an agent that reads the state after every action was re-reading the entire
/// tree each time, and paying for it. Between two actions almost nothing
/// changes — a value here, a focus ring there — so the diff is usually a few
/// elements instead of a few hundred.
///
/// The diff is per (app, window): elements are keyed by their `ref`, and an
/// element is "changed" when anything the model can act on differs. Refs that
/// vanished are reported explicitly so the agent knows not to aim at them.
enum AppStateDiff {
    /// Previous element set per diff key: ref -> fingerprint.
    private static var previous: [String: [String: String]] = [:]
    private static let lock = NSLock()

    /// Key a snapshot by app + window: two windows of the same app have
    /// completely different trees and must not diff against each other.
    static func key(pid: Int, windowId: Int?) -> String {
        "\(pid):\(windowId.map(String.init) ?? "-")"
    }

    /// A stable summary of everything about an element the model can act on.
    /// Deliberately excludes nothing that matters: if a title, value, position,
    /// enabled/focused state or action list changes, the agent must see it.
    private static func fingerprint(_ dict: [String: Any?]) -> String {
        var parts: [String] = []
        for k in ["role", "subrole", "title", "value", "description", "role_description", "enabled", "focused", "children_count", "actions"] {
            if let v = dict[k] ?? nil {
                parts.append("\(k)=\(v)")
            }
        }
        if let b = dict["bounds"] as? [String: Any] {
            // Round: sub-pixel jitter during animations is not a change worth
            // re-sending an element for.
            let nums = ["x", "y", "w", "h"].map { key -> String in
                let d = (b[key] as? Double) ?? Double((b[key] as? Int) ?? 0)
                return String(Int(d.rounded()))
            }
            parts.append("bounds=" + nums.joined(separator: ","))
        }
        return parts.joined(separator: "|")
    }

    struct Result {
        let elements: [[String: Any?]]
        let removedRefs: [String]
        let unchangedCount: Int
        /// False when the caller asked for everything, or nothing was cached yet.
        let isDiff: Bool
    }

    /// Reduce `elements` to what changed since the last call for this key, and
    /// remember the new state. `disabled` (or a first-ever call) returns the
    /// full set — an agent must always be able to ask for the whole tree.
    static func apply(elements: [[String: Any?]], key: String, disabled: Bool) -> Result {
        lock.lock()
        defer { lock.unlock() }

        var fresh: [String: String] = [:]
        for e in elements {
            guard let ref = (e["ref"] ?? nil) as? String else { continue }
            fresh[ref] = fingerprint(e)
        }

        guard !disabled, let old = previous[key] else {
            previous[key] = fresh
            return Result(elements: elements, removedRefs: [], unchangedCount: 0, isDiff: false)
        }

        var changed: [[String: Any?]] = []
        var unchanged = 0
        for e in elements {
            guard let ref = (e["ref"] ?? nil) as? String else {
                changed.append(e)
                continue
            }
            if old[ref] == fresh[ref] {
                unchanged += 1
            } else {
                changed.append(e)
            }
        }
        let removed = old.keys.filter { fresh[$0] == nil }.sorted()

        previous[key] = fresh
        return Result(elements: changed, removedRefs: removed, unchangedCount: unchanged, isDiff: true)
    }

    /// Forget a window's baseline (app quit, window closed) so the next read is
    /// a full tree rather than a diff against something that no longer exists.
    static func forget(key: String) {
        lock.lock()
        defer { lock.unlock() }
        previous.removeValue(forKey: key)
    }

    static func forgetAll() {
        lock.lock()
        defer { lock.unlock() }
        previous.removeAll()
    }
}
