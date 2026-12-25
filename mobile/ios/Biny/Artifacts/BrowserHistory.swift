// The Browser tab's recent pages (Discord: EC): while the address bar is
// being edited, the page area lists the pages opened last, and the ones
// matching what is typed, so an address visited once never has to be typed
// out again. A swipe forgets one.
//
// Kept on this phone, as the desktop keeps its own (bp_history.go), with
// the same matching: an address typed without its scheme or www. matches,
// pages whose address starts with it before those that only contain it. The
// agent's tabs are left out: they are not where the user went.

import Foundation
import Observation

@MainActor @Observable
final class BrowserHistory {
    static let shared = BrowserHistory()

    struct Visit: Codable, Equatable, Identifiable {
        var url: String
        var title: String
        var at: Double
        var id: String { url }
    }

    static let max = 300
    static let shown = 8
    private static let key = "browser.history"

    private(set) var visits: [Visit] = []
    private let defaults: UserDefaults

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        if let data = defaults.data(forKey: Self.key), let list = try? JSONDecoder().decode([Visit].self, from: data) {
            visits = list
        }
    }

    private func save() {
        if let data = try? JSONEncoder().encode(visits) { defaults.set(data, forKey: Self.key) }
    }

    static func webURL(_ u: String) -> Bool { u.hasPrefix("https://") || u.hasPrefix("http://") }

    /// A visit to url: to the front, or, when it is the newest already, its title.
    func note(url: String, title: String, now: Date = Date()) {
        guard Self.webURL(url) else { return }
        if let first = visits.first, first.url == url {
            guard !title.isEmpty, first.title != title else { return }
            visits[0].title = title
            save()
            return
        }
        var v = Visit(url: url, title: title, at: now.timeIntervalSince1970 * 1000)
        if let i = visits.firstIndex(where: { $0.url == url }) {
            if v.title.isEmpty { v.title = visits[i].title }
            visits.remove(at: i)
        }
        visits.insert(v, at: 0)
        if visits.count > Self.max { visits.removeLast(visits.count - Self.max) }
        save()
    }

    func forget(_ url: String) {
        visits.removeAll { $0.url == url }
        save()
    }

    /// An address as it is typed: no scheme, no www., no trailing slash.
    static func bare(_ u: String) -> String {
        var s = u.lowercased()
        if let r = s.range(of: "://") { s = String(s[r.upperBound...]) }
        if s.hasPrefix("www.") { s.removeFirst(4) }
        if s.hasSuffix("/") { s.removeLast() }
        return s
    }

    /// The pages to offer for query: the newest when it is empty or the
    /// address shown (which is left out), else address prefixes, then
    /// pages whose address or title contains it.
    func matches(_ query: String, current: String) -> [Visit] {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
        if q.isEmpty || q == current {
            return Array(visits.lazy.filter { $0.url != current }.prefix(Self.shown))
        }
        let bq = Self.bare(q), lq = q.lowercased()
        var first: [Visit] = [], later: [Visit] = []
        for v in visits {
            let bu = Self.bare(v.url)
            if bu.hasPrefix(bq) || v.url.lowercased().hasPrefix(lq) {
                if bu != bq { first.append(v) }
            } else if bu.contains(bq) || v.title.lowercased().contains(lq) {
                later.append(v)
            }
            if first.count >= Self.shown { break }
        }
        return Array((first + later).prefix(Self.shown))
    }
}
