// When Biny hands coding work to a herdr chat, the reply ends with it: a
// card with the chat, its workspace and how it is doing, live. Tapped, the
// chat opens. Found in the turn's own tool output (`biny herdr new|send`
// prints `Herdr chat <started|continued>: <pane> [<agent>] in "<workspace>"`;
// `biny herdr card` the same with no verb, for a chat it only shows, busy or not).

import SwiftUI

struct HerdrChatMade: Equatable, Identifiable {
    let paneID: String
    let agent: String
    let workspace: String
    let reused: Bool
    /// Only shown (`biny herdr card`): nothing was sent to it.
    var shown = false

    var id: String { paneID }

    /// Every chat the turn handed work to, in order, each once.
    static func find(in parts: [Part]) -> [HerdrChatMade] {
        var out: [HerdrChatMade] = []
        // A reply's row asks on every body pass, a long work log has dozens
        // of tool outputs, and the regex (after dropping colour codes) went
        // through each in full: most of a scrolled chat's main thread. The
        // line is plain text (task.ts), so outputs without it are passed by.
        for p in parts where p.kind == .tool && mentions(p.output) {
            for made in parse(text(p.output)) where !out.contains(where: { $0.paneID == made.paneID }) {
                out.append(made)
            }
        }
        return out
    }

    /// The line is printed first and last (so a `| tail` keeps it); anything
    /// may lead it (`✅ `) and colour codes are dropped first. Each chat once.
    static func parse(_ s: String) -> [HerdrChatMade] {
        var out: [HerdrChatMade] = []
        let plain = s.replacing(/\u{1B}\[[0-9;?]*[ -\/]*[@-~]/, with: "")
        for m in plain.matches(of: /Herdr chat(?: (started|continued))?: (\S+) \[([a-z]+)\] in "([^"\n]*)"/)
        where !out.contains(where: { $0.paneID == String(m.2) }) {
            out.append(HerdrChatMade(paneID: String(m.2), agent: String(m.3), workspace: String(m.4), reused: m.1 != "started", shown: m.1 == nil))
        }
        return out
    }

    /// The folder the chat works in, by name, when the workspace's own name
    /// doesn't already say it. The name is what tells a project apart; the
    /// path above it (`~/workspace/projects/`) is the same on every card.
    static func folder(cwd: String?, workspace: String) -> String? {
        guard var cwd, !cwd.isEmpty else { return nil }
        while cwd.count > 1, cwd.hasSuffix("/") { cwd.removeLast() }
        let home = cwd == "~" || cwd.wholeMatch(of: /\/(Users|home)\/[^\/]+/) != nil
        let name = cwd == "/" ? "/" : home ? "~" : (cwd as NSString).lastPathComponent
        return name.caseInsensitiveCompare(workspace) == .orderedSame ? nil : name
    }

    /// Whether some string in v says "Herdr chat", without joining them.
    static func mentions(_ v: JSONValue) -> Bool {
        switch v {
        case .string(let s): return s.contains("Herdr chat")
        case .array(let a): return a.contains(where: mentions)
        case .object(let o): return o.values.contains(where: mentions)
        default: return false
        }
    }

    /// A tool part's output as plain text (also read for dispatched runs).
    static func text(_ v: JSONValue) -> String {
        switch v {
        case .string(let s): return s
        case .array(let a): return a.map(text).joined(separator: "\n")
        case .object(let o): return o.values.map(text).joined(separator: "\n")
        default: return ""
        }
    }
}

struct PersonalHerdrCard: View {
    @AppEnvironment private var app
    let made: HerdrChatMade

    private var pane: HerdrPane? { app.agents?.snapshot.pane(made.paneID) }
    /// herdr is answering and the chat isn't in it: its tab was closed,
    /// even when it was herdr's last (AgentsModel.chatGone).
    private var gone: Bool { app.agents?.chatGone(made.paneID) ?? false }

    var body: some View {
        HerdrCardFace(made: made, pane: pane, gone: gone, tabName: pane.flatMap { app.agents?.snapshot.tab($0.tabID) }.flatMap { $0.isNamed ? $0.label : nil }) {
            Haptics.impact(.light)
            app.open(threadId: AgentRoute.pane(made.paneID), push: true)
        }
    }
}

/// The card itself, from what herdr says of the chat.
struct HerdrCardFace: View {
    let made: HerdrChatMade
    let pane: HerdrPane?
    let gone: Bool
    /// The name the chat's tab was given (`biny herdr new --title`), nil
    /// for a tab nobody named.
    var tabName: String? = nil
    var open: () -> Void = {}

    var body: some View {
        let kind = AgentKind(rawValue: pane?.agent ?? made.agent)
        let status = pane?.agentStatus ?? .unknown
        Button {
            guard !gone else { return }
            open()
        } label: {
            // The title and one line under it, as on the Mac: a turn that
            // opened several chats lists them, where a tile each for the
            // workspace and the status took half a screen a card (Discord: ɴᴇᴋᴏ).
            HStack(spacing: 10) {
                SwiftUI.Group {
                    if let kind {
                        Image(kind.image).renderingMode(.template).resizable().scaledToFit().frame(width: 15, height: 15)
                    } else {
                        Image(systemName: "terminal").font(.system(size: 12, weight: .bold))
                    }
                }
                // The ink disc flips to near-white in dark mode, so the mark
                // takes the paired on-primary ink, not a fixed white.
                .foregroundStyle(Theme.Personal.onPrimary)
                .frame(width: 28, height: 28)
                .background(Theme.Personal.primary, in: Circle())
                VStack(alignment: .leading, spacing: 2) {
                    Text(headline)
                        .font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(Theme.Personal.ink)
                        .multilineTextAlignment(.leading)
                        .lineLimit(2)
                        .fixedSize(horizontal: false, vertical: true)
                    HStack(spacing: 5) {
                        if !gone, status != .idle, status != .unknown {
                            Circle().fill(status.color).frame(width: 6, height: 6)
                        }
                        Text(verbatim: detail(status))
                            .font(.system(size: 12.5))
                            .foregroundStyle(Theme.Personal.muted)
                            .lineLimit(1)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if !gone {
                    Image(systemName: "chevron.right")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(Theme.Personal.muted)
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .personalGlass(RoundedRectangle(cornerRadius: 16, style: .continuous), .regular, shadow: false)
            .contentShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
            .opacity(gone ? 0.6 : 1)
        }
        .buttonStyle(.pressable)
        .disabled(gone)
        .padding(.trailing, 40)
        .accessibilityElement(children: .combine)
        .accessibilityHint(gone ? "" : "Opens the chat in herdr")
    }

    /// What the chat is on: the name its tab was given (`biny herdr new
    /// --title`, as on the Mac), else the pane's, else its latest turn once
    /// named, else its title, else which agent it is ("… is on it" only
    /// while it works: a pane with no title of its own otherwise said so long
    /// after it had finished). A paste placeholder is never a name.
    private var headline: String {
        if let t = tabName?.trimmingCharacters(in: .whitespaces), !t.isEmpty, !HerdrPane.isPastePlaceholder(t) { return t }
        if let t = pane?.label, !t.isEmpty, !HerdrPane.isPastePlaceholder(t) { return t }
        if let t = pane?.turnTitle, !t.isEmpty { return t }
        if let t = pane?.title, !t.isEmpty { return t }
        let who = AgentKind(rawValue: made.agent)?.title ?? made.agent
        return pane == nil && !gone || pane?.agentStatus == .working ? String(localized: "\(who) is on it") : who
    }

    /// "Working · biny · biny-wt-chip": how the chat is doing, its
    /// workspace, and the folder when the workspace's name doesn't say it.
    private func detail(_ status: AgentStatus) -> String {
        let state = gone ? String(localized: "Closed") : status == .unknown ? "Herdr" : String(localized: String.LocalizationValue(status.label))
        return ([state, made.workspace] + [HerdrChatMade.folder(cwd: pane?.cwd, workspace: made.workspace)].compactMap { $0 })
            .filter { !$0.isEmpty }.joined(separator: " · ")
    }
}
