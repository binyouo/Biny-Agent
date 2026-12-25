// Search in the Agents list: which chats a query finds. Every word of it
// has to be somewhere in what the row says about the chat, or in the
// workspace, agent or folder it is in, ignoring case and accents.

import Foundation

enum AgentSearch {
    /// The query's words; none for a blank query.
    static func terms(_ query: String) -> [String] {
        query.split(whereSeparator: \.isWhitespace).map(String.init)
    }

    /// Whether every word of the query is in the haystack. A blank query
    /// finds everything.
    static func matches(query: String, haystack: [String]) -> Bool {
        let terms = terms(query)
        guard !terms.isEmpty else { return true }
        let text = haystack.joined(separator: "\n")
        return terms.allSatisfy { text.localizedStandardContains($0) }
    }

    /// What a chat can be found by: its name, the workspace it is in, and
    /// for each pane the agent, what it is on, its folder; the branch of
    /// its pull request.
    static func haystack(_ tab: HerdrTab, in snapshot: HerdrSnapshot, pr: HerdrPR? = nil) -> [String] {
        var out = [tab.displayName]
        if let ws = snapshot.workspace(tab.workspaceID) {
            out.append(ws.label)
            if let m = ws.machine, !m.isEmpty { out.append(m) }
        }
        for pane in snapshot.panes(in: tab) {
            if let agent = pane.agent { out.append(AgentKind(rawValue: agent)?.title ?? agent) }
            if let t = pane.label { out.append(t) }
            if let t = pane.turnTitle { out.append(t) }
            if let t = pane.title { out.append(t) }
            if let cwd = pane.cwd { out.append(cwd) }
        }
        if let pr { out += [pr.branch, pr.title, "#\(pr.number)"] }
        return out
    }

    /// The chats a query finds, in the order given, each once.
    static func filter(_ tabs: [HerdrTab], query: String, in snapshot: HerdrSnapshot, pr: (HerdrTab) -> HerdrPR? = { _ in nil }) -> [HerdrTab] {
        var seen = Set<String>()
        return tabs.filter { tab in
            seen.insert(tab.id).inserted && matches(query: query, haystack: haystack(tab, in: snapshot, pr: pr(tab)))
        }
    }
}
