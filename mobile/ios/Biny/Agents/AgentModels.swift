// herdr's view of the Mac's terminals: workspaces, tabs, panes and the
// coding agents running in them, as /ws/herdr reports it. Named Herdr* so
// they never clash with Biny's own workspaces.

import Foundation

/// The lifecycle state herdr reports for an agent.
enum AgentStatus: String, Sendable, Comparable {
    case blocked, working, done, idle, unknown

    init(_ json: JSONValue?) { self = json?.string.flatMap(AgentStatus.init(rawValue:)) ?? .unknown }

    /// Lower sorts first: what needs the user comes before what doesn't.
    private var rank: Int {
        switch self {
        case .blocked: 0
        case .done: 1
        case .working: 2
        case .idle: 3
        case .unknown: 4
        }
    }

    static func < (a: Self, b: Self) -> Bool { a.rank < b.rank }

    var needsYou: Bool { self == .blocked || self == .done }

    var label: String {
        switch self {
        case .blocked: String(localized: "Needs input")
        case .working: String(localized: "Working")
        case .done: String(localized: "Done")
        case .idle: String(localized: "Idle")
        case .unknown: "—"
        }
    }
}

struct HerdrWorkspace: Identifiable, Hashable, Sendable {
    var id: String
    var label: String
    /// The workspace's configured root directory from herdr (`space.folder` /
    /// worktree root); nil from older servers or spaces without one.
    var folder: String? = nil
    var tabCount: Int
    /// The other workspaces of this name folded into this one
    /// (`HerdrSnapshot.fold`); their tabs and panes read as this one's.
    var also: [String] = []
    /// Its id and those folded into it.
    var ids: [String] { [id] + also }
    /// The folders it spans besides its own: every agent started in it gets
    /// them (--add-dir). An older Mac doesn't send them.
    var extraDirs: [String] = []
    /// Its folder is a git repository: its new chats may each get a
    /// worktree of their own. An older Mac doesn't say.
    var gitRepo = false
    /// Whether they do, and the branch they start from (nil: the default
    /// one); the computer remembers it per workspace.
    var worktree = WorktreeSetting()
    /// A new chat here opens in a worktree of its own.
    var worktreeOn: Bool { gitRepo && worktree.on }
    /// The other machine (`hc machine`) this workspace runs on; nil for this computer's.
    var machine: String? = nil

    /// The workspace's display name with its remote `hc` machine when set.
    var title: String {
        guard let machine, !machine.isEmpty else { return label }
        return "\(label) · \(machine)"
    }

    var shortFolder: String? {
        folder.flatMap(HerdrPane.shortenCwd)
    }

    init?(_ j: JSONValue) {
        guard let id = j["workspace_id"]?.string else { return nil }
        self.id = id
        label = j["label"]?.string ?? id
        let wt = j["worktree"]
        folder = j["folder"]?.string.flatMap { $0.isEmpty ? nil : $0 }
            ?? wt?["checkout_path"]?.string.flatMap { $0.isEmpty ? nil : $0 }
            ?? wt?["repo_root"]?.string.flatMap { $0.isEmpty ? nil : $0 }
        tabCount = j["tab_count"]?.int ?? 0
        extraDirs = (j["extra_dirs"]?.array ?? []).compactMap(\.string).filter { !$0.isEmpty }
        gitRepo = j["git_repo"]?.bool ?? false
        if let w = j["worktree_setting"] { worktree = WorktreeSetting(w) }
        machine = j["machine"]?.string.flatMap { $0.isEmpty ? nil : $0 }
    }
}

/// A workspace's worktree choice (electron/herdr/worktree.ts).
struct WorktreeSetting: Hashable, Sendable {
    var on = false
    var base = ""

    init(on: Bool = false, base: String = "") {
        self.on = on
        self.base = base
    }

    init(_ j: JSONValue) {
        on = j["on"]?.bool ?? false
        base = j["base"]?.string ?? ""
    }
}

struct HerdrTab: Identifiable, Hashable, Sendable {
    var id: String
    var workspaceID: String
    var number: Int
    var label: String
    var agentStatus: AgentStatus

    init?(_ j: JSONValue) {
        guard let id = j["tab_id"]?.string, let ws = j["workspace_id"]?.string else { return nil }
        self.id = id
        workspaceID = ws
        number = j["number"]?.int ?? 0
        label = j["label"]?.string ?? ""
        agentStatus = AgentStatus(j["agent_status"])
    }

    private static let unnamedTabRe = try! NSRegularExpression(pattern: #"^(\d+|tab \d+)$"#, options: [.caseInsensitive])

    /// Whether someone named the tab: one nobody named carries its number
    /// for a label ("3"), which reads as nothing to do with the conversation.
    var isNamed: Bool {
        let l = label.trimmingCharacters(in: .whitespaces)
        return !l.isEmpty && Self.unnamedTabRe.firstMatch(in: l, range: NSRange(l.startIndex..., in: l)) == nil
    }

    var displayName: String { isNamed ? label : String(localized: "Tab \(number)") }
}

struct HerdrUsageLimit: Hashable, Sendable {
    var message: String
    var resetText: String?
    var resetAt: Date?
    var windowKind: String?

    var windowLabel: String? {
        switch windowKind?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
        case "5h": String(localized: "5-hour limit")
        case "session": String(localized: "Session limit")
        case "daily": String(localized: "Daily limit")
        case "weekly": String(localized: "Weekly limit")
        case "monthly": String(localized: "Monthly limit")
        default: nil
        }
    }

    func formattedReset(now: Date = .now) -> String? {
        if let resetAt {
            return HerdrSnoozeFormat.target(resetAt, now: now)
        }
        return resetText
    }

    func title(now: Date = .now) -> String {
        let reset = formattedReset(now: now)
        if let kind = windowLabel {
            if let reset {
                return String(localized: "\(kind) · resets \(reset)")
            }
            return kind
        }
        if let reset {
            return String(localized: "Usage limit reached · Resets at \(reset)")
        }
        return String(localized: "Usage limit reached")
    }

    init?(_ j: JSONValue?) {
        guard let j, let message = j["message"]?.string, !message.isEmpty else { return nil }
        self.message = message
        resetText = j["reset_text"]?.string.flatMap { $0.isEmpty ? nil : $0 }
        resetAt = j["reset_at"]?.double.flatMap { $0 > 0 ? Date(timeIntervalSince1970: $0 / 1000) : nil }
        windowKind = j["window_kind"]?.string.flatMap { $0.isEmpty ? nil : $0 }
    }
}

struct HerdrScheduledResume: Hashable, Sendable {
    var sendAt: Date
    var text: String
    var auto: Bool
    var reason: String
    var snoozedAt: Date?
    var windowKind: String?

    var isManualWakeOnly: Bool { reason == "manual" && text.isEmpty }

    init?(_ j: JSONValue?) {
        guard let j, let ms = j["send_at"]?.double, ms > 0 else { return nil }
        sendAt = Date(timeIntervalSince1970: ms / 1000)
        text = j["text"]?.string ?? ""
        auto = j["auto"]?.bool ?? false
        let r = j["reason"]?.string ?? ""
        reason = r.isEmpty ? "usage_limit" : r
        snoozedAt = j["snoozed_at"]?.double.flatMap { $0 > 0 ? Date(timeIntervalSince1970: $0 / 1000) : nil }
        windowKind = j["window_kind"]?.string.flatMap { $0.isEmpty ? nil : $0 }
    }
}

enum HerdrSnoozeFormat {
    static func target(_ target: Date, now: Date = .now) -> String {
        if Calendar.current.isDate(target, inSameDayAs: now) {
            return target.formatted(date: .omitted, time: .shortened)
        }
        return target.formatted(date: .abbreviated, time: .shortened)
    }

    static func countdown(until: Date, now: Date = .now) -> String {
        let secs = until.timeIntervalSince(now)
        if secs <= 0 { return String(localized: "soon") }
        if secs < 60 { return "\(max(1, Int(secs.rounded())))s" }
        let totalMin = Int((secs + 30) / 60)
        if totalMin < 60 { return "\(totalMin)m" }
        let totalHours = totalMin / 60
        let remMin = totalMin % 60
        if totalHours < 24 {
            return remMin == 0 ? "\(totalHours)h" : "\(totalHours)h \(remMin)m"
        }
        let days = totalHours / 24
        let remHours = totalHours % 24
        return remHours == 0 ? "\(days)d" : "\(days)d \(remHours)h"
    }

    static func subtitle(until: Date, autoResume: Bool, now: Date = .now) -> String {
        let cd = countdown(until: until, now: now)
        return autoResume
            ? String(localized: "Snoozed · resumes in \(cd)")
            : String(localized: "Snoozed · wakes in \(cd)")
    }

    static func subtitleWithTarget(until: Date, autoResume: Bool, now: Date = .now) -> String {
        "\(subtitle(until: until, autoResume: autoResume, now: now)) (\(target(until, now: now)))"
    }
}

struct HerdrPane: Identifiable, Hashable, Sendable {
    var id: String
    var workspaceID: String
    var tabID: String
    var cwd: String?
    var agent: String?
    var title: String?
    /// What the session's latest turn was about, named by the Mac's tool model.
    /// The terminal title is set once, from the session's first message.
    var turnTitle: String?
    /// The name someone gave the pane in herdr (Herdr.app's pane rename, the
    /// old herdr's `pane rename`); nil when nobody did.
    var label: String?
    var agentStatus: AgentStatus
    var sessionAgent: String?
    var sessionKind: String?
    var sessionID: String?
    /// What a blocked agent waits for: "ask", an answer to its question,
    /// or "approve", leave to go on. An older Mac doesn't say.
    var blockedKind: String?
    /// The agent that left this pane mid-turn (crashed, killed), and when.
    var exitedAgent: String?
    var exitedAt: Double?
    /// When the chat last moved: someone used it, or its agent wrote to its
    /// session, to the minute. An older Mac doesn't say.
    var lastActive: Date?
    /// Asleep: the Mac quit its idle agent and kept the tab (herdr/sleep.ts);
    /// the first message wakes it on the same session.
    var sleeping = false
    /// The Herdr Core terminal it shows: `t7`, or `box/t7` for one on the
    /// machine this computer's hc calls box.
    var terminalID: String?
    /// The Herdr Core that terminal lives on, by its permanent id
    /// (electron/herdr/core-ids.ts). An older Mac doesn't say.
    var machineID: String?
    /// The pane of the agent that started this one (parent_pane_id: Herdr
    /// Core's `hc run --bg` helpers); nil for one a person opened.
    var parentPaneID: String?
    /// Per-pane permission mode: "ask" (confirm each time), "auto" (Claude
    /// auto mode), or "bypass" (full access). Nil for unsupported agents or an
    /// older host.
    var permissionMode: String? = nil
    /// Provider/plan quota limit detected on this pane.
    var usageLimit: HerdrUsageLimit?
    /// Server-side scheduled auto-resume or manual snooze on this pane.
    var scheduledResume: HerdrScheduledResume?
    /// A message the computer types in for the user at a set time
    /// (`scheduled_send`), once the agent is free; nil when none waits.
    var scheduledSend: ScheduledSend?

    func isSnoozed(at now: Date = .now) -> Bool {
        guard let sr = scheduledResume else { return false }
        return sr.sendAt > now
    }

    init?(_ j: JSONValue) {
        guard let id = j["pane_id"]?.string, let ws = j["workspace_id"]?.string, let tab = j["tab_id"]?.string else { return nil }
        self.id = id
        workspaceID = ws
        tabID = tab
        cwd = j["cwd"]?.string
        agent = j["agent"]?.string
        title = j["terminal_title_stripped"]?.string.flatMap { Self.isPastePlaceholder($0) ? nil : $0 }
        turnTitle = j["turn_title"]?.string.flatMap { Self.isPastePlaceholder($0) ? nil : $0 }
        label = j["label"]?.string.map { $0.trimmingCharacters(in: .whitespaces) }.flatMap { $0.isEmpty ? nil : $0 }
        agentStatus = AgentStatus(j["agent_status"])
        sessionAgent = j["agent_session"]?["agent"]?.string
        sessionKind = j["agent_session"]?["kind"]?.string
        sessionID = j["agent_session"]?["value"]?.string
        blockedKind = j["blocked_kind"]?.string
        exitedAgent = j["agent_exited"]?["agent"]?.string
        exitedAt = j["agent_exited"]?["at"]?.double
        lastActive = j["last_active"]?.double.map { Date(timeIntervalSince1970: $0 / 1000) }
        sleeping = j["sleeping"]?.bool ?? false
        terminalID = j["terminal_id"]?.string
        machineID = j["machine_id"]?.string
        parentPaneID = j["parent_pane_id"]?.string.flatMap { $0.isEmpty ? nil : $0 }
        permissionMode = j["permission_mode"]?.string.flatMap { $0 == "ask" || $0 == "auto" || $0 == "bypass" ? $0 : nil }
        usageLimit = HerdrUsageLimit(j["usage_limit"])
        scheduledResume = HerdrScheduledResume(j["scheduled_resume"])
        scheduledSend = ScheduledSend(herdr: j["scheduled_send"])
    }

    /// The terminal as one key across computers (its core and its address
    /// there), and whether it lives on the computer listing it; nil where
    /// the Mac doesn't say.
    var meshKey: (key: String, own: Bool)? {
        guard let machineID, !machineID.isEmpty, let terminalID, !terminalID.isEmpty else { return nil }
        guard let slash = terminalID.firstIndex(of: "/") else { return ("\(machineID)|\(terminalID)", true) }
        return ("\(machineID)|\(terminalID[terminalID.index(after: slash)...])", false)
    }

    /// Its agent quit mid-turn and nothing runs there now: someone should look.
    var exited: Bool { agent == nil && exitedAgent != nil }

    /// What the pane waits on the user for, as a key that changes when it
    /// waits for something new; nil while it waits for nothing.
    var attentionKey: String? {
        if exited { return "\(id)|exited|\(Int(exitedAt ?? 0))" }
        guard agent != nil else { return nil }
        switch agentStatus {
        case .blocked: return "\(id)|blocked"
        case .done: return "\(id)|done"
        default: return nil
        }
    }

    /// Needs You's order: questions, then agents that quit, then finished ones.
    var urgency: Int {
        if exited { return 1 }
        return agentStatus == .blocked ? 0 : 2
    }

    /// Whether the pane can be shown as a chat rather than a screen.
    var hasChat: Bool {
        ((sessionAgent == "claude" || sessionAgent == "codex" || sessionAgent == "agy" || sessionAgent == "opencode" || sessionAgent == "grok") && sessionKind == "id") || (sessionAgent == "pi" && sessionKind != nil)
    }

    /// Whether the pane opens as a chat: one with a session, or a new one
    /// whose agent keeps chats. Codex names its session only with the
    /// first message, so its new tab starts with an empty chat to write in.
    /// omp (oh-my-pi) keeps pi's session files, and the Mac reads it as pi.
    var opensInChat: Bool {
        hasChat || agent == "claude" || agent == "codex" || agent == "pi" || agent == "omp" || agent == "agy" || agent == "opencode" || agent == "grok"
    }

    /// Whether a message is a slash command the chat can't follow: pi,
    /// Codex and agy keep their commands out of the session, and most open a
    /// picker on the terminal. A message that starts with a path isn't one.
    func commandShowsOnScreen(_ message: String) -> Bool {
        guard agent == "pi" || agent == "omp" || agent == "codex" || agent == "agy" || agent == "opencode" || agent == "grok" else { return false }
        let m = message.drop { $0.isWhitespace }
        return m.firstMatch(of: /^\/[A-Za-z][\w:.\-]*(\s|$)/) != nil
    }

    /// Whether sending a command takes the person to the terminal: one the
    /// chat can't follow, but not one pi's chat shows itself. A skill
    /// (`/skill:<name>`, omp's too) goes into the session as the user's
    /// message, and pi's `/model` switches at once or opens its list, which
    /// the chat shows as a question. The chat flipped to the terminal for
    /// them (X: @Oxidane1).
    func commandOpensScreen(_ message: String) -> Bool {
        guard commandShowsOnScreen(message) else { return false }
        let m = message.drop { $0.isWhitespace }
        if agent == "pi" || agent == "omp", m.firstMatch(of: /^\/skill:\S/) != nil { return false }
        if agent == "pi", m.firstMatch(of: /^\/(?:model|thinking)(\s|$)/) != nil { return false }
        // omp's /switch is pi's /model there: its sheet of models is read as
        // a question too (X: @Orz_C). omp's own /model is a full-screen hub.
        if agent == "omp", m.firstMatch(of: /^\/(?:switch|effort)(\s|$)/) != nil { return false }
        if agent == "grok", m.firstMatch(of: /^\/(?:model|effort)(\s|$)/) != nil { return false }
        if agent == "agy", m.firstMatch(of: /^\/(?:model|effort)\s+\S/) != nil { return false }
        // Codex switches at once with the model named, as Biny's own picker
        // names it: the chat flipped to the terminal (X: @Tomyu_2034).
        if agent == "codex", CodexModelSwitch.isSwitch(message) { return false }
        return true
    }

    /// Whether the Mac can quit the agent and open its session again (agy
    /// has no resume the Mac can run).
    var canRestart: Bool { hasChat && agent != nil && agent != "agy" && agent != "opencode" && agent != "grok" }

    /// Agents with an interactive per-pane permission tier (ask vs bypass).
    static let permissionModeAgents: Set<String> = [
        "claude", "codex", "agy", "pi", "omp", "opencode", "gemini", "grok", "devin", "amp",
    ]

    /// The supported agent kind whose remembered permission mode applies to this pane.
    /// Checks `agent` before `sessionAgent` so `omp` (whose session reports `pi`) saves under `omp`.
    var permissionAgentKind: String? {
        if let a = agent, Self.permissionModeAgents.contains(a) { return a }
        if sleeping, let a = sessionAgent, Self.permissionModeAgents.contains(a) { return a }
        return nil
    }

    /// Whether this pane's agent supports per-pane permission levels.
    var supportsPermissionMode: Bool {
        permissionAgentKind != nil
    }

    /// Whether the user can switch this pane's permission level right now.
    var canSetPermission: Bool {
        supportsPermissionMode && (agent != nil || sleeping)
    }

    /// Effective permission level ("ask", "auto", or "bypass") for a supported pane.
    var effectivePermissionMode: String? {
        guard supportsPermissionMode else { return nil }
        if permissionMode == "bypass" { return "bypass" }
        if permissionMode == "auto" { return "auto" }
        return "ask"
    }

    /// The agent's name in a sentence ("Restart Claude"). omp's session
    /// comes as pi's, but it's still omp.
    var agentName: String {
        switch agent == "omp" ? agent : sessionAgent ?? agent {
        case "claude": "Claude"
        case "codex": "Codex"
        case "pi": "pi"
        case "omp": "omp"
        case "agy": "Antigravity"
        case "amp": "Amp"
        case "opencode": "OpenCode"
        case "grok": "Grok"
        case "devin": "Devin"
        case "gemini": "Gemini"
        case let other?: other.capitalized
        case nil: String(localized: "the agent")
        }
    }

    /// Whether the terminal title only names the agent ("Claude Code",
    /// pi's "π - folder"), which a row's agent mark already says.
    var titleIsAgentName: Bool {
        guard let title else { return false }
        switch agent {
        case "claude": return title == "Claude Code"
        case "pi", "omp": return title == "π" || title.hasPrefix("π - ")
        default: return false
        }
    }

    private static let genericTitleRe = try! NSRegularExpression(
        pattern: #"^(lead mode is (on|off) for this conversation.*|<?lead-report>.*|claude( code)?|codex|pi|omp|agy|antigravity|opencode|amp|devin|π( - .*)?|zsh|bash|fish|sh|pwsh|powershell|cmd|~.*|/.*|[a-z]:\\.*|.*\.exe( .*)?)$"#,
        options: [.caseInsensitive]
    )

    private static let pastePlaceholderRe = try! NSRegularExpression(
        pattern: #"^(?:</?\\?pasted[_ -]?content\b[^>]*>?|\[pasted text #[0-9]+(?: \+[0-9]+ lines?)?\])$"#,
        options: [.caseInsensitive]
    )

    /// A title that only stands in for pasted text: the `<pasted_content
    /// id="…">` tag a long task sent with `biny herdr new` came wrapped in
    /// (a server that named the turn after it sent `<pasted content id="bb30"`),
    /// or Claude Code's `[Pasted text #1 +20 lines]`. It says nothing about
    /// the conversation, so it counts as no title at all.
    static func isPastePlaceholder(_ text: String) -> Bool {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return pastePlaceholderRe.firstMatch(in: t, range: NSRange(t.startIndex..., in: t)) != nil
    }

    static func isGenericTitle(_ text: String) -> Bool {
        genericTitleRe.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) != nil
    }

    private static let leadGlyphs = Set<Character>([
        "✳", "✽", "✻", "✶", "✢", "✴", "✵", "✸", "✹", "✷", "∗", "✦", "✧",
        "·", "•", "●", "○", "◐", "◑", "◒", "◓", "★", "☆",
        "▪", "▫", "▸", "▹", "▶", "▷", "◆", "◇", "❖", "⏳", "⌛"
    ])

    private static func isLeadGlyph(_ c: Character) -> Bool {
        if c.isWhitespace { return true }
        if leadGlyphs.contains(c) { return true }
        if c.unicodeScalars.count == 1, let v = c.unicodeScalars.first?.value, (0x2800...0x28FF).contains(v) {
            return true
        }
        return false
    }

    /// The terminal title when it names a topic, not only the agent, the
    /// shell or a path: on Windows a pi run from PowerShell leaves the
    /// shell's title up (the path to powershell.exe).
    var topicTitle: String? {
        guard let title else { return nil }
        let t = String(title.drop(while: Self.isLeadGlyph)).trimmingCharacters(in: .whitespaces)
        if t.isEmpty || Self.isGenericTitle(t) {
            return nil
        }
        return t
    }

    var displayName: String {
        if let title, !title.isEmpty { return title }
        if let agent { return agent.capitalized }
        return cwd.map { ($0 as NSString).lastPathComponent } ?? id
    }

    static func shortenCwd(_ cwd: String) -> String? {
        guard !cwd.isEmpty else { return nil }
        let home = "/Users/"
        if cwd.hasPrefix(home), let slash = cwd.dropFirst(home.count).firstIndex(of: "/") {
            return "~" + cwd[slash...]
        }
        return cwd
    }

    var shortCwd: String? {
        cwd.flatMap(Self.shortenCwd)
    }
}

struct HerdrSnapshot: Equatable, Sendable {
    var version: String?
    var workspaces: [HerdrWorkspace] = [] { didSet { indexWorkspaces() } }
    var tabs: [HerdrTab] = [] { didSet { indexTabs() } }
    var panes: [HerdrPane] = [] { didSet { indexPanes() } }

    /// Where each workspace, tab and pane sits, kept with the arrays. The agents
    /// page asks for a tab's panes for every row and in every sort comparison;
    /// a scan of all the panes each time made the page's first frames after
    /// a launch quadratic, a second of a stalled main thread on an iPhone
    /// with a hundred-odd panes.
    private var at = Positions()

    private struct Positions: Sendable {
        var workspace: [String: Int] = [:]
        var tab: [String: Int] = [:]
        var tabsOf: [String: [Int]] = [:]
        var pane: [String: Int] = [:]
        var panesOf: [String: [Int]] = [:]
    }

    private mutating func indexWorkspaces() {
        var map: [String: Int] = [:]
        map.reserveCapacity(workspaces.count)
        for (i, w) in workspaces.enumerated() {
            if map[w.id] == nil { map[w.id] = i }
            for a in w.also where map[a] == nil { map[a] = i }
        }
        at.workspace = map
    }

    private mutating func indexTabs() {
        var tab: [String: Int] = [:], of: [String: [Int]] = [:]
        tab.reserveCapacity(tabs.count)
        for (i, t) in tabs.enumerated() {
            if tab[t.id] == nil { tab[t.id] = i }
            of[t.workspaceID, default: []].append(i)
        }
        at.tab = tab
        at.tabsOf = of
    }

    private mutating func indexPanes() {
        var pane: [String: Int] = [:], of: [String: [Int]] = [:]
        pane.reserveCapacity(panes.count)
        for (i, p) in panes.enumerated() {
            if pane[p.id] == nil { pane[p.id] = i }
            of[p.tabID, default: []].append(i)
        }
        at.pane = pane
        at.panesOf = of
    }

    /// The index is derived from the arrays, so it takes no part.
    static func == (a: Self, b: Self) -> Bool {
        a.version == b.version && a.workspaces == b.workspaces && a.tabs == b.tabs && a.panes == b.panes
    }

    static let empty = HerdrSnapshot()

    init() {}

    init(_ j: JSONValue) {
        version = j["version"]?.string
        let (spaces, into) = Self.fold((j["workspaces"]?.array ?? []).compactMap(HerdrWorkspace.init))
        workspaces = spaces
        tabs = (j["tabs"]?.array ?? []).compactMap(HerdrTab.init).map { t in
            var t = t
            if let w = into[t.workspaceID] { t.workspaceID = w }
            return t
        }
        panes = (j["panes"]?.array ?? []).compactMap(HerdrPane.init).map { p in
            var p = p
            if let w = into[p.workspaceID] { p.workspaceID = w }
            return p
        }
        indexWorkspaces()
        indexTabs()
        indexPanes()
    }

    /// The old herdr's workspace and Herdr Core's of the same name are one
    /// project while its chats move from one to the other, as on the Mac;
    /// so are the copies an early move made in Herdr Core. The one standing
    /// for them is Herdr Core's with the most tabs, in the place of the
    /// first. `into` maps each folded id to the one it went into.
    /// Whether any workspace in this snapshot lives on a remote `hc` machine.
    var hasRemoteMachine: Bool { workspaces.contains { $0.machine?.isEmpty == false } }

    private static func normFoldFolder(_ folder: String?) -> String {
        let s = (folder ?? "").trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: "\\", with: "/")
        if s.isEmpty || s == "/" { return s }
        if s.count >= 2, s[s.index(after: s.startIndex)] == ":" {
            let drive = String(s[s.startIndex]).lowercased()
            let rest = String(s.dropFirst(2)).replacingOccurrences(of: "/+$", with: "", options: .regularExpression)
            return rest.isEmpty ? "\(drive):/" : "\(drive):\(rest)"
        }
        return s.replacingOccurrences(of: "/+$", with: "", options: .regularExpression)
    }

    static func fold(_ list: [HerdrWorkspace]) -> (spaces: [HerdrWorkspace], into: [String: String]) {
        func core(_ w: HerdrWorkspace) -> Bool { w.id.hasPrefix("hc:") }
        func baseKey(_ w: HerdrWorkspace) -> String { "\(w.machine ?? "")\0\(w.label)" }
        var folders: [String: Set<String>] = [:]
        for w in list {
            let f = normFoldFolder(w.folder)
            if !f.isEmpty { folders[baseKey(w), default: []].insert(f) }
        }
        func key(_ w: HerdrWorkspace) -> String {
            let b = baseKey(w)
            if (folders[b]?.count ?? 0) > 1 { return "\(b)\0\(normFoldFolder(w.folder))" }
            return b
        }
        let named = Set(list.filter(core).map(key))
        var lead: [String: HerdrWorkspace] = [:]
        for w in list where named.contains(key(w)) {
            let k = key(w)
            guard let l = lead[k] else { lead[k] = w; continue }
            if core(w), !core(l) || w.tabCount > l.tabCount { lead[k] = w }
        }
        var out: [HerdrWorkspace] = []
        var at: [String: Int] = [:]
        var into: [String: String] = [:]
        for w in list {
            let wk = key(w)
            guard let l = lead[wk] else { out.append(w); continue }
            let k: Int
            if let i = at[wk] {
                k = i
            } else {
                k = out.count
                at[wk] = k
                var first = l
                first.also = []
                first.tabCount = 0
                out.append(first)
            }
            out[k].tabCount += w.tabCount
            if out[k].folder == nil, let f = w.folder, !f.isEmpty {
                out[k].folder = f
            }
            if w.id != l.id {
                out[k].also.append(w.id)
                into[w.id] = l.id
            }
        }
        return (out, into)
    }

    /// In herdr's order, which is the order on screen. `number` can lag
    /// behind a tab that was moved, so it isn't used for sorting.
    func tabs(in workspace: HerdrWorkspace) -> [HerdrTab] { (at.tabsOf[workspace.id] ?? []).map { tabs[$0] } }

    /// The workspace's configured root directory, falling back to its first
    /// tab's first pane cwd only when the server didn't report one
    /// (Discord: humorce).
    func workspaceFolder(for ws: HerdrWorkspace) -> String? {
        if let f = ws.folder, !f.isEmpty { return f }
        if let current = workspace(ws.id), let f = current.folder, !f.isEmpty { return f }
        if let cwd = tabs(in: ws).first.flatMap({ panes(in: $0).first?.cwd }), !cwd.isEmpty { return cwd }
        return panes.first(where: { ws.ids.contains($0.workspaceID) && !($0.cwd ?? "").isEmpty })?.cwd
    }
    func panes(in tab: HerdrTab) -> [HerdrPane] { panes(inTab: tab.id) }
    func panes(inTab id: String) -> [HerdrPane] { (at.panesOf[id] ?? []).map { panes[$0] } }
    /// The lead pane a tab shows: a root agent pane in the tab (not a child
    /// of another pane in the same tab, preferring one that is itself a
    /// parent), else a parent pane in the tab, else any agent pane, else the
    /// first pane.
    func leadPane(in tab: HerdrTab) -> HerdrPane? {
        let list = panes(in: tab)
        guard !list.isEmpty else { return nil }
        let inTab = Set(list.map(\.id))
        var isParent = Set<String>()
        for p in list {
            if let par = p.parentPaneID, inTab.contains(par) { isParent.insert(par) }
        }
        var rootAgent: HerdrPane?
        var parentPane: HerdrPane?
        var anyAgent: HerdrPane?
        for p in list {
            let isRoot = p.parentPaneID.map { !inTab.contains($0) } ?? true
            if p.agent != nil && isRoot {
                if isParent.contains(p.id) { return p }
                if rootAgent == nil { rootAgent = p }
            }
            if isParent.contains(p.id), parentPane == nil { parentPane = p }
            if p.agent != nil, anyAgent == nil { anyAgent = p }
        }
        return rootAgent ?? parentPane ?? anyAgent ?? list.first
    }
    /// A tab's status read from its agents' panes, as the desktop does:
    /// the Mac corrects a pane (a turn its transcript shows still running)
    /// where an older Mac leaves the tab's roll-up at herdr's word.
    func status(of tab: HerdrTab) -> AgentStatus {
        (at.panesOf[tab.id] ?? []).lazy.filter { self.panes[$0].agent != nil }.map { self.panes[$0].agentStatus }.min() ?? tab.agentStatus
    }
    func pane(_ id: String) -> HerdrPane? { at.pane[id].map { panes[$0] } }
    func tab(_ id: String) -> HerdrTab? { at.tab[id].map { tabs[$0] } }
    func workspace(_ id: String) -> HerdrWorkspace? { at.workspace[id].map { workspaces[$0] } }

    /// What to call a pane's conversation, as on the Mac: the tab's name when
    /// someone gave it one, else the pane's (renamed in herdr, X: @Orz_C),
    /// else the topic in the terminal title, else what the latest turn was
    /// about, else the tab's number.
    func name(of pane: HerdrPane) -> String {
        let tab = tab(pane.tabID)
        if let tab, tab.isNamed { return tab.label }
        if let label = pane.label { return label }
        if let title = pane.topicTitle { return title }
        if let turn = pane.turnTitle?.trimmingCharacters(in: .whitespaces), !turn.isEmpty { return turn }
        return tab?.displayName ?? pane.displayName
    }

    /// What the tab's agents named their sessions and latest turns, the lead
    /// pane first, without the tab's own label or a title that only names the
    /// agent or the shell: the names the rename sheet offers in a tap.
    func sessionTitles(of tab: HerdrTab) -> [String] {
        let panes = panes(in: tab)
        let lead = leadPane(in: tab)
        let label = tab.label.trimmingCharacters(in: .whitespaces)
        var seen = Set<String>()
        var out: [String] = []
        func add(_ raw: String?) {
            guard let title = raw?.trimmingCharacters(in: .whitespaces), !title.isEmpty,
                  title != label, !HerdrPane.isGenericTitle(title), seen.insert(title).inserted else { return }
            out.append(title)
        }
        for pane in [lead].compactMap({ $0 }) + panes {
            add(pane.topicTitle)
            add(pane.turnTitle)
        }
        return out
    }

    /// Agents waiting on the user, most urgent first (snoozed panes stay out).
    var needsYou: [HerdrPane] {
        panes.filter { !$0.isSnoozed() && (($0.agent != nil && $0.agentStatus.needsYou) || $0.exited) }.sorted { $0.urgency < $1.urgency }
    }

    var anyBlocked: Bool { panes.contains { !$0.isSnoozed() && $0.agent != nil && $0.agentStatus == .blocked } }

    /// When the tab's chat last moved: its latest pane's.
    func lastActive(of tab: HerdrTab) -> Date? {
        (at.panesOf[tab.id] ?? []).lazy.compactMap { self.panes[$0].lastActive }.max()
    }

    /// Whether the Mac says when chats last moved (an older one doesn't).
    var knowsTimes: Bool { panes.contains { $0.lastActive != nil } }

    /// The row's title: the tab's name when someone gave it one, else what
    /// its lead agent's chat is about (`name(of:)`), else its number.
    func title(of tab: HerdrTab) -> String {
        if tab.isNamed { return tab.label }
        guard let lead = leadPane(in: tab) else { return tab.displayName }
        return name(of: lead)
    }
}

// MARK: - Pull requests

/// One swarm as the agents list needs it (GET /api/herdr/swarms): its
/// coordinator's pane and its other live members' panes.
struct AgentSwarmTeam: Equatable, Sendable {
    var lead: String
    var panes: [String]

    init(lead: String, panes: [String]) {
        self.lead = lead
        self.panes = panes
    }

    init?(_ j: JSONValue) {
        guard let lead = j["coordinatorPane"]?.string, !lead.isEmpty else { return nil }
        self.lead = lead
        panes = (j["panes"]?.array ?? []).compactMap(\.string).filter { !$0.isEmpty && $0 != lead }
    }

    /// Each lead on this computer whose members are herdr chats here, from
    /// GET /api/lead/all: a legion commander's members sit under its row as
    /// a swarm's workers do (Discord: 毛丁). Biny threads and another
    /// computer's panes (herdr:<computerId>/<pane>) are left out.
    static func leadTeams(_ leads: JSONValue?) -> [AgentSwarmTeam] {
        func pane(_ ref: String?) -> String? {
            guard let ref, ref.hasPrefix("herdr:") else { return nil }
            let rest = String(ref.dropFirst("herdr:".count))
            return rest.isEmpty || rest.contains("/") ? nil : rest
        }
        let list = (leads?.array ?? []).sorted { ($0["ref"]?.string ?? "") < ($1["ref"]?.string ?? "") }
        return list.compactMap { l in
            guard let lead = pane(l["ref"]?.string) else { return nil }
            let panes = (l["children"]?.array ?? []).compactMap { pane($0.string) }.filter { $0 != lead }
            return panes.isEmpty ? nil : AgentSwarmTeam(lead: lead, panes: panes)
        }
    }

    /// Each worker's or child terminal's tab, to the tab whose row it is
    /// listed under: its coordinator's or parent pane's tab, followed up to
    /// the top ancestor. A member in its parent's own tab is that tab's
    /// further agent.
    static func under(_ snapshot: HerdrSnapshot, _ teams: [AgentSwarmTeam]) -> [String: String] {
        var direct: [String: String] = [:]
        for team in teams {
            guard let lead = snapshot.pane(team.lead), let leadTab = snapshot.tab(lead.tabID) else { continue }
            for id in team.panes {
                guard let p = snapshot.pane(id), p.tabID != lead.tabID, direct[p.tabID] == nil,
                      snapshot.tab(p.tabID)?.workspaceID == leadTab.workspaceID else { continue }
                direct[p.tabID] = lead.tabID
            }
        }
        for tab in snapshot.tabs where direct[tab.id] == nil {
            guard let lead = snapshot.leadPane(in: tab),
                  let parentID = lead.parentPaneID,
                  let parent = snapshot.pane(parentID),
                  parent.tabID != tab.id,
                  snapshot.tab(parent.tabID) != nil else { continue }
            direct[tab.id] = parent.tabID
        }
        var out: [String: String] = [:]
        for (tab, first) in direct {
            var home = first
            var seen: Set<String> = [tab]
            var cycle = false
            for _ in 0..<8 {
                if !seen.insert(home).inserted { cycle = true; break }
                guard let up = direct[home] else { break }
                if up == tab { cycle = true; break }
                home = up
            }
            if !cycle && home != tab { out[tab] = home }
        }
        return out
    }
}

/// The GitHub pull request a pane's folder is on: its branch's PR, as the
/// computer's `gh` sees it (GET /api/herdr/prs).
struct HerdrPR: Hashable, Sendable {
    enum State: String, Sendable { case open = "OPEN", merged = "MERGED", closed = "CLOSED" }
    enum Checks: String, Sendable { case pending, success, failure }

    var number: Int
    var url: URL
    var title: String
    var state: State
    var draft: Bool
    var branch: String
    var base: String
    var checks: Checks?
    /// MERGEABLE, CONFLICTING or UNKNOWN.
    var mergeable: String

    init?(_ j: JSONValue) {
        guard let n = j["number"]?.int, let u = j["url"]?.string.flatMap(URL.init(string:)) else { return nil }
        number = n
        url = u
        title = j["title"]?.string ?? ""
        state = j["state"]?.string.flatMap(State.init(rawValue:)) ?? .open
        draft = j["draft"]?.bool ?? false
        branch = j["branch"]?.string ?? ""
        base = j["base"]?.string ?? ""
        checks = j["checks"]?.string.flatMap(Checks.init(rawValue:))
        mergeable = j["mergeable"]?.string ?? "UNKNOWN"
    }

    var isOpen: Bool { state == .open }
    var failing: Bool { isOpen && checks == .failure }
    /// Open, ready, not in conflict, checks passed (or none): Merge is offered.
    var canMerge: Bool { isOpen && !draft && mergeable != "CONFLICTING" && (checks == nil || checks == .success) }
}

/// Whether a pane's folder has landed in the remote's default branch, as
/// the computer's git sees it (GET /api/herdr/landed): uncommitted changes,
/// commits origin's default branch lacks, or neither. No fetch: as fresh as
/// the folder's last fetch or push.
struct HerdrLanded: Hashable, Sendable {
    enum State: String, Sendable { case dirty, ahead, landed }

    var state: State
    var branch: String
    /// The branch compared against, e.g. "origin/main".
    var base: String
    var ahead: Int
    var changes: Int

    init?(_ j: JSONValue) {
        guard let st = j["state"]?.string.flatMap(State.init(rawValue:)) else { return nil }
        state = st
        branch = j["branch"]?.string ?? ""
        base = j["base"]?.string ?? ""
        ahead = j["ahead"]?.int ?? 0
        changes = j["changes"]?.int ?? 0
    }

    /// Shown beside a PR's badge only for uncommitted changes: the badge
    /// already tells an open branch from a merged one.
    func shown(withPR: Bool) -> Bool { !withPR || state == .dirty }
}

// MARK: - Chat

/// An image the transcript refers to, as a path the backend serves.
struct HerdrImage: Hashable, Sendable {
    var url: String

    init?(_ j: JSONValue) {
        guard let url = j["url"]?.string else { return nil }
        self.url = url
    }
}

struct HerdrToolCall: Hashable, Sendable {
    var id: String
    var name: String
    var summary: String?
    var input: [String: JSONValue]
    var result: String?
    var resultImages: [HerdrImage]
    var isError: Bool
    var done: Bool
    /// A background job's start, so its card can say how long it ran.
    var startedAt: Date?

    init?(_ j: JSONValue) {
        guard let id = j["id"]?.string, let name = j["name"]?.string else { return nil }
        self.id = id
        self.name = name
        summary = j["summary"]?.string
        input = j["input"]?.object ?? [:]
        result = j["result"]?.string
        resultImages = (j["result_images"]?.array ?? []).compactMap(HerdrImage.init)
        isError = j["is_error"]?.bool ?? false
        done = j["done"]?.bool ?? false
        startedAt = j["started_at"]?.string.flatMap {
            (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse($0)) ?? (try? Date.ISO8601FormatStyle().parse($0))
        }
    }

    func string(_ key: String) -> String? { input[key]?.string }
}

extension HerdrChatItem {
    /// The chat, read from the agent's own session file, has it at work on
    /// its next step with no call of its waiting: nothing on its screen is a
    /// question for the person, whatever a reading of the screen says, or an
    /// Biny that read it (agy shows the message sent last above its input
    /// box, "esc to cancel" under it: it read as a choice, X: @Orz_C). A
    /// question, or a leave to run something, is a call written before the
    /// agent waits. The newest item says: the person's message, thinking, or
    /// a call with its result → at work; a call waiting, an answer, a notice
    /// (an interruption), or a chat untouched for 10 minutes → it may ask.
    /// As the desktop's herdr.ChatBusy.
    static func busy(_ items: [HerdrChatItem], now: Date = .now) -> Bool {
        guard let it = items.last, let time = it.time, now.timeIntervalSince(time) <= 600 else { return false }
        switch it.kind {
        case .user, .thinking: return true
        case .tool: return it.tool?.done == true
        default: return false
        }
    }
}

struct HerdrChatItem: Identifiable, Hashable, Sendable {
    /// `recap`: Claude Code's summary of where an idle session stands.
    /// `teammate`: a message an agent-teams teammate sent to this (lead) session.
    enum Kind: String, Sendable { case user, assistant, thinking, tool, notice, recap, teammate }

    var id: String
    var kind: Kind
    var text: String?
    /// `teammate`: who sent it.
    var from: String?
    /// `teammate`: the sender's one-line summary, if any.
    var summary: String?
    var images: [HerdrImage]
    var tool: HerdrToolCall?
    /// A message the user sent while the agent was working, which it took
    /// in mid-turn rather than as a new turn.
    var queued: Bool
    /// When the agent wrote it, if the transcript says.
    var time: Date?

    /// A message the phone just sent, shown until the transcript has it.
    init(sending text: String, id: String = "sending-\(UUID().uuidString)") {
        self.id = id
        kind = .user
        self.text = text
        images = []
        tool = nil
        queued = false
        time = .now
    }

    init?(_ j: JSONValue) {
        guard let id = j["id"]?.string, let kind = j["kind"]?.string.flatMap(Kind.init(rawValue:)) else { return nil }
        self.id = id
        self.kind = kind
        text = j["text"]?.string
        from = j["from"]?.string
        summary = j["summary"]?.string
        images = (j["images"]?.array ?? []).compactMap(HerdrImage.init)
        tool = j["tool"].flatMap(HerdrToolCall.init)
        queued = j["queued"]?.bool ?? false
        time = j["time"]?.string.flatMap {
            (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse($0)) ?? (try? Date.ISO8601FormatStyle().parse($0))
        }
    }
}

/// A message waiting in Claude Code's queue until the agent takes it.
struct HerdrQueuedMessage: Identifiable, Hashable, Sendable {
    var id: String
    var text: String

    init?(_ j: JSONValue) {
        guard let id = j["id"]?.string, let text = j["text"]?.string else { return nil }
        self.id = id
        self.text = text
    }

    static func list(_ j: JSONValue?) -> [HerdrQueuedMessage] { (j?.array ?? []).compactMap(HerdrQueuedMessage.init) }
}

enum HerdrQueue {
    /// Claude Code's send-now key (ctrl+x ctrl+s): the queued messages go in
    /// at the agent's next step instead of after its turn. Not a stop.
    static let sendNowKeys = ["ctrl+x", "ctrl+s"]
}

/// What a Claude Code session runs on, as the Mac reads it from the
/// transcript (`readAgentSettings` in electron/herdr/transcript.ts).
struct HerdrAgentSettings: Equatable, Sendable {
    /// A model ID ("claude-opus-5-5") or the name `/model` printed ("Opus 5.5").
    var model: String?
    var effort: String?
    /// Whether the Mac reads them at all: one older than 0.4.383 doesn't.
    var known = false
    /// What each alias runs where the user pointed it elsewhere (Claude Code
    /// routed to another provider: `ANTHROPIC_DEFAULT_SONNET_MODEL=glm-4.6`),
    /// by alias. The Mac reads them from the session's environment and
    /// settings files (electron/herdr/claude-models.ts); an older one sends none.
    var aliases: [String: String] = [:]
    /// Other model IDs the user configured (ANTHROPIC_MODEL, settings `model`…).
    var configured: [String] = []
    /// What the session starts on, for before its first reply names the model.
    var defaultModel: String?
    /// What it was started with, an alias as is ("opus"): what the chat
    /// names until a reply or /model, /effort says. An older Mac sends none.
    var startModel: String?
    var startEffort: String?
    /// How many tokens of the conversation the model last read, and the
    /// window they are out of where the agent says it.
    var contextTokens: Int?
    var contextWindow: Int?

    init(model: String? = nil, effort: String? = nil, aliases: [String: String] = [:], configured: [String] = [], defaultModel: String? = nil, startModel: String? = nil, startEffort: String? = nil, contextTokens: Int? = nil, contextWindow: Int? = nil) {
        self.model = model
        self.effort = effort
        self.aliases = aliases
        self.configured = configured
        self.defaultModel = defaultModel
        self.startModel = startModel
        self.startEffort = startEffort
        self.contextTokens = contextTokens
        self.contextWindow = contextWindow
    }

    init(_ j: JSONValue?) {
        let text = { (v: JSONValue?) -> String? in
            guard let s = v?.string?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty else { return nil }
            return s
        }
        model = text(j?["model"])
        effort = text(j?["effort"])
        known = j != nil
        let models = j?["models"]
        for (alias, target) in models?["aliases"]?.object ?? [:] {
            if let t = text(target) { aliases[alias.lowercased()] = t }
        }
        configured = (models?["configured"]?.array ?? []).compactMap { text($0) }
        defaultModel = text(models?["default"])
        startModel = text(models?["start"])
        startEffort = text(models?["effort"])?.lowercased()
        contextTokens = j?["contextTokens"]?.int.flatMap { $0 > 0 ? $0 : nil }
        contextWindow = j?["contextWindow"]?.int.flatMap { $0 > 0 ? $0 : nil }
    }

    /// The aliases Claude Code's `/model` takes.
    static let models: [(alias: String, name: String)] = [("fable", "Fable"), ("opus", "Opus"), ("sonnet", "Sonnet"), ("haiku", "Haiku")]

    /// The model in use: the transcript's, or before any reply what the session starts on.
    var current: String? { model ?? defaultModel ?? startModel }
    /// The level in use: the transcript's, or what the session was started with.
    var currentEffort: String? { effort ?? startEffort }

    /// "claude-opus-5-5" reads "Opus 5.5"; a name, or another provider's ID, stays as it is.
    var modelName: String? { current.map(Self.displayName) }

    /// "claude-opus-5-5" reads "Opus 5.5" and an alias a session starts on
    /// ("opus[1m]") as Claude Code's menu has it; a name, or another
    /// provider's ID, stays as it is.
    static func displayName(_ model: String) -> String {
        guard let m = model.wholeMatch(of: /claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(\[1m\])?/) else {
            let low = model.lowercased()
            let oneM = low.hasSuffix("[1m]")
            let base = oneM ? String(low.dropLast(4)) : low
            guard let alias = models.first(where: { $0.alias == base }) else { return model }
            return alias.name + (oneM ? " (1M)" : "")
        }
        let version = [String(m.output.2), m.output.3.map(String.init)].compactMap { $0 }.joined(separator: ".")
        return "\(m.output.1.capitalized) \(version)" + (m.output.4 == nil ? "" : " (1M)")
    }

    /// A model ID typed in for `/model`, or nil when it can't be one.
    static func customModel(_ typed: String) -> String? {
        let id = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        return id.isEmpty || id.contains(where: \.isWhitespace) ? nil : id
    }
}

struct HerdrChatPage: Sendable {
    var items: [HerdrChatItem]
    var start: Int64
    var end: Int64

    init?(_ j: JSONValue?) {
        guard let j, let start = j["start"]?.double, let end = j["end"]?.double else { return nil }
        items = (j["items"]?.array ?? []).compactMap(HerdrChatItem.init)
        self.start = Int64(start)
        self.end = Int64(end)
    }
}

enum HerdrMedia {
    static let extensions: Set<String> = ["png", "jpg", "jpeg", "gif", "webp", "heic"]

    /// What RemoteImage fetches for an image the chat refers to: the
    /// backend's own `/api/herdr/image/…` URL, or a file on the Mac.
    static func url(for ref: String) -> String {
        if ref.hasPrefix("/api/") { return ref }
        var c = URLComponents()
        c.path = "/api/herdr/file"
        c.queryItems = [URLQueryItem(name: "path", value: ref)]
        return c.string ?? ref
    }

    /// Absolute image paths mentioned in a piece of text, for showing the
    /// screenshots an agent talks about. A path may follow any punctuation
    /// ("全开：/tmp/a.png") but not a word or another path, and "//" is a
    /// URL's, not a path; CJK punctuation ends one.
    ///
    /// Every user and assistant bubble asks on every redraw, so the pattern
    /// is compiled once, and text naming no image file skips it: built per
    /// call it was an eighth of the main thread in a long, busy pane
    /// (X: @Orz_C).
    static func imagePaths(in text: String) -> [String] {
        guard text.contains("/"), mentionsImageFile(text) else { return [] }
        var seen = Set<String>()
        return text.matches(of: imagePathPattern).compactMap { m in
            let p = String(m.output.1)
            return seen.insert(p).inserted ? p : nil
        }
    }
    nonisolated(unsafe) private static let imagePathPattern = /(?:^|[^A-Za-z0-9_.\/~\\-])(~?\/(?!\/)[^\s`)\]"'<>，。；、！？）」》]+\.(?:png|jpe?g|gif|webp|heic))(?![A-Za-z0-9_-]|\.[A-Za-z0-9])/.ignoresCase()

    /// A "." followed by one of the extensions, in any case.
    private static func mentionsImageFile(_ text: String) -> Bool {
        var text = text
        return text.withUTF8 { u in
            func at(_ i: Int) -> UInt8 { i < u.count ? u[i] | 0x20 : 0 }
            func has(_ i: Int, _ ext: StaticString) -> Bool {
                let e = UnsafeBufferPointer(start: ext.utf8Start, count: ext.utf8CodeUnitCount)
                return e.indices.allSatisfy { at(i + $0) == e[$0] }
            }
            for i in u.indices where u[i] == 0x2E {
                let n = i + 1
                if has(n, "png") || has(n, "jpg") || has(n, "jpeg") || has(n, "gif") || has(n, "webp") || has(n, "heic") { return true }
            }
            return false
        }
    }
}

/// The prompt Claude Code suggests next. It draws it as dim text on an
/// empty prompt line (`❯ ` then SGR 2), which the transcript never sees.
enum ClaudeSuggestion {
    static func parse(ansi: String) -> String? {
        // A terminal ends its lines with "\r\n", which Swift reads as one
        // Character, so a split on "\n" alone would never split.
        for line in ansi.split(whereSeparator: \.isNewline).reversed() {
            guard line.hasPrefix("❯\u{a0}") || line.hasPrefix("❯ ") else { continue }
            let rest = line.dropFirst(2)
            // Only dim text: anything the user typed draws in plain colors.
            // Herdr Core's repaint writes dim as "\e[0;2m".
            guard let m = rest.wholeMatch(of: /(?:\e\[0m)?\e\[(?:0;)?2m([^\e]+)\e\[0m\s*/) else { return nil }
            let text = String(m.output.1).trimmingCharacters(in: .whitespaces)
            return text.isEmpty ? nil : text
        }
        return nil
    }
}

/// What sits typed in Claude Code's input box. Interrupted before it
/// answers, Claude Code puts the prompt (and any queued ones) back there;
/// left in place, the next message the phone sends is typed onto its end
/// and goes as one, and each stop and send after that adds another.
enum ClaudeInput {
    /// The typed text, its rows as drawn (a long line wraps), or nil when
    /// the box is empty or shows only dim text (a suggestion, a placeholder).
    static func typedRows(ansi: String) -> [String]? {
        let rows = ansi.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline).map(cells)
        guard let top = rows.lastIndex(where: { $0.first?.char == "❯" }) else { return nil }
        // The box closes with a rule under it; no rule, no box.
        guard let bottom = rows[(top + 1)...].firstIndex(where: isRule) else { return nil }
        var lines: [String] = []
        var typed = false
        for (n, row) in rows[top..<bottom].enumerated() {
            // "❯ " opens the first row; the rest are indented to match.
            var cells = Array(row.dropFirst(n == 0 ? 1 : 0))
            for _ in 0..<2 where cells.first.map({ $0.char == " " || $0.char == "\u{a0}" }) == true { cells.removeFirst() }
            // A panel drawn beside the pane on the same rows is not the box's.
            let chars = cells.map(\.char)
            if let bar = chars.indices.first(where: { chars[$0] == "│" && $0 >= 2 && chars[$0 - 1] == " " && chars[$0 - 2] == " " }) {
                cells = Array(cells[..<bar])
            }
            let kept = cells.filter { !$0.dim }
            if kept.contains(where: { !$0.inverse && !$0.char.isWhitespace }) { typed = true }
            lines.append(String(kept.map(\.char)).replacingOccurrences(of: "\u{a0}", with: " ").trimmingCharacters(in: .whitespaces))
        }
        guard typed else { return nil }
        while lines.last?.isEmpty == true { lines.removeLast() }
        return lines
    }

    /// The text to give back for `rows`: the sent messages it is, verbatim,
    /// when it matches the last of them (Claude Code joins queued prompts
    /// with a newline, and wraps long ones), else the rows as lines.
    static func restored(_ rows: [String], sent: [String]) -> String {
        let shown = squeezed(rows.joined())
        for k in stride(from: min(sent.count, 6), through: 1, by: -1) {
            let tail = sent.suffix(k)
            if squeezed(tail.joined()) == shown { return tail.joined(separator: "\n") }
        }
        return rows.joined(separator: "\n")
    }

    private static func squeezed(_ s: String) -> String { String(s.unicodeScalars.filter { !CharacterSet.whitespacesAndNewlines.contains($0) }.map(Character.init)) }

    private static func isRule(_ row: [Cell]) -> Bool {
        guard let first = row.first(where: { !$0.char.isWhitespace }) else { return false }
        return "─━".contains(first.char)
    }

    private struct Cell { let char: Character; let dim: Bool; let inverse: Bool }

    /// A row's characters with whether each is drawn dim or inverted (a
    /// drawn cursor), its SGR codes read and dropped.
    private static func cells(_ row: Substring) -> [Cell] {
        var out: [Cell] = []
        var dim = false, inverse = false
        var i = row.startIndex
        while i < row.endIndex {
            if row[i] == "\u{1B}" {
                let next = row.index(after: i)
                guard next < row.endIndex, row[next] == "[" else { i = next; continue }
                var j = row.index(after: next)
                while j < row.endIndex, !(row[j].isLetter || row[j] == "~") { j = row.index(after: j) }
                guard j < row.endIndex else { break }
                if row[j] == "m" {
                    let params = row[row.index(after: next)..<j].split(separator: ";", omittingEmptySubsequences: false).map { Int($0) ?? 0 }
                    var p = 0
                    while p < params.count {
                        switch params[p] {
                        case 0: dim = false; inverse = false
                        case 2: dim = true
                        case 22: dim = false
                        case 7: inverse = true
                        case 27: inverse = false
                        // A colour's own numbers are not codes.
                        case 38, 48, 58: p += params.indices.contains(p + 1) && params[p + 1] == 2 ? 4 : 2
                        default: break
                        }
                        p += 1
                    }
                }
                i = row.index(after: j)
                continue
            }
            out.append(Cell(char: row[i], dim: dim, inverse: inverse))
            i = row.index(after: i)
        }
        return out
    }
}

/// How long a terminal is still read once herdr calls its agent done: a
/// moment, as herdr says so while PreCompact hooks run; then as long as a
/// spinner's counters move. It used to stop after a minute whatever the
/// screen showed, so a longer compaction lost the Stop button (Discord:
/// Blues). A screen that stands still is a dead one.
struct IdleStatusWatch {
    static let grace: TimeInterval = 2.5
    static let still: TimeInterval = 60

    private var liveAt: Date
    private var movedAt: Date
    private var last: AgentStatusLine?

    init(start: Date) { liveAt = start; movedAt = start }

    /// `line` was read at `now` (nil: no running spinner): read on?
    mutating func goesOn(_ line: AgentStatusLine?, now: Date) -> Bool {
        guard let line else { return now.timeIntervalSince(liveAt) <= Self.grace }
        liveAt = now
        if line != last {
            last = line
            movedAt = now
        }
        return now.timeIntervalSince(movedAt) <= Self.still
    }
}

/// The line a working agent shows above its input box: Claude Code's
/// spinner ("✽ Compacting conversation… (40s · ↓ 2.6k tokens)", "✻ Waiting
/// for 3 background agents to finish") or Codex's "• Working (12s • esc to
/// interrupt)", the text without the counters, which the bar shows itself.
/// Compaction, hooks and waiting on agents leave no transcript item, so this
/// is the only place they show.
struct AgentStatusLine: Equatable {
    let text: String
    /// The agent's own counter in brackets ("3m 12s"): how long this step has run.
    let elapsed: TimeInterval?
    /// Counters in brackets: the spinner is running, not a finished turn's summary.
    let live: Bool

    private static let spinners: Set<Character> = ["·", "✢", "✳", "✶", "✻", "✽", "*", "•"]
    private static let ompSpinners: Set<Character> = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏", "◜", "◠", "◝", "◞", "◡", "◟"]

    private static func ompWorkingText(_ line: String) -> String? {
        let rest: String
        if line.hasPrefix("⎋ ") {
            rest = line.dropFirst(2).trimmingCharacters(in: .whitespaces)
        } else if line.hasPrefix("Esc ") {
            rest = line.dropFirst(4).trimmingCharacters(in: .whitespaces)
            let low = rest.lowercased()
            if low.hasPrefix("to ") || low.hasPrefix("again") || low.hasPrefix(":") { return nil }
        } else {
            return nil
        }
        return rest.isEmpty ? nil : rest
    }

    static func parse(_ screen: String) -> AgentStatusLine? {
        let edge = CharacterSet(charactersIn: "│ \u{a0}").union(.whitespaces)
        let lines = screen.split(whereSeparator: \.isNewline).map { raw in
            // herdr's side panel sits to the right of a │ on the same rows.
            let line = raw.trimmingCharacters(in: edge)
            return line.split(separator: "│", maxSplits: 1).first.map { $0.trimmingCharacters(in: edge) } ?? line
        }
        guard let input = lines.lastIndex(where: { $0.hasPrefix("❯") || $0.hasPrefix("›") || $0 == "╰─" || $0.hasPrefix("╰─ ") }) else { return nil }
        let ompBand = lines[input] == "╰─" || lines[input].hasPrefix("╰─ ")
        let lower = max(0, input - 8)
        for idx in stride(from: input - 1, through: lower, by: -1) {
            let line = lines[idx]
            if line.isEmpty || line.hasPrefix("⎿") || line.allSatisfy({ "─━═╭╮╰╯".contains($0) }) { continue }
            // omp's default `band` composer puts its status band right above `╰─`
            // and active background-job child lines (`└─` / `├─`) under the working row.
            if ompBand, idx == input - 1 || line.hasPrefix("└─") || line.hasPrefix("├─") { continue }
            if var ompText = ompWorkingText(line) {
                if let gap = ompText.firstMatch(of: /\s{3,}/) { ompText = String(ompText[..<gap.range.lowerBound]) }
                ompText = ompText.trimmingCharacters(in: .whitespaces)
                return ompText.isEmpty ? nil : AgentStatusLine(text: ompText, elapsed: nil, live: true)
            }
            guard let glyph = line.first else { return nil }
            let isOmpSpin = ompSpinners.contains(glyph)
            guard spinners.contains(glyph) || isOmpSpin else { return nil }
            var text = line.dropFirst().trimmingCharacters(in: .whitespaces)
            // Codex draws its output with the same bullet; only its status line can be interrupted.
            if glyph == "•", !text.contains("interrupt") { return nil }
            // Whatever box drawing shares the row (a rule, a panel's border) is not the status.
            if let box = text.firstMatch(of: /\s*[\u{2500}-\u{257F}].*$/) { text = String(text[..<box.range.lowerBound]) }
            // Cells of earlier frames can linger on the row ("… (4s · ↓ 145 tokens)    22985   else {"):
            // the status ends at its counters, or at a wide gap.
            if let closed = text.firstMatch(of: /\([^()]*(?:\d+s|interrupt|tokens|to cancel)[^()]*\)/) { text = String(text[..<closed.range.upperBound]) }
            if let gap = text.firstMatch(of: /\s{3,}/) { text = String(text[..<gap.range.lowerBound]) }
            // The counters in brackets, cut off at the edge when the pane is narrow.
            var elapsed: TimeInterval?
            var live = false
            if let m = text.firstMatch(of: /\s*\(([^()]*)\)?\s*$/), m.output.1.contains(/\d+s|interrupt|tokens|to cancel/) {
                elapsed = counter(String(m.output.1))
                live = true
                text = String(text[..<m.range.lowerBound])
            }
            if isOmpSpin, !live { return nil }
            text = text.trimmingCharacters(in: .whitespaces)
            return text.isEmpty ? nil : AgentStatusLine(text: text, elapsed: elapsed, live: live)
        }
        return nil
    }

    /// "1h 2m 3s" / "45s" at the start of the counters.
    private static func counter(_ s: String) -> TimeInterval? {
        guard let m = s.prefixMatch(of: /\s*(?:(\d+)h\s*)?(?:(\d+)m\s*)?(?:(\d+)s)?/),
              m.output.1 != nil || m.output.2 != nil || m.output.3 != nil else { return nil }
        let h = Double(m.output.1 ?? "0") ?? 0, mi = Double(m.output.2 ?? "0") ?? 0, sec = Double(m.output.3 ?? "0") ?? 0
        return (h * 60 + mi) * 60 + sec
    }
}

/// An agent the phone can start in a new tab; the raw value is its command.
enum AgentKind: String, CaseIterable, Identifiable {
    case claude
    case codex
    case pi
    /// oh-my-pi: pi's fork, whose sessions are pi's, so it opens as a chat.
    case omp
    /// Sourcegraph's Amp: shown as its terminal, Biny reads no transcript of it.
    case amp
    /// OpenCode: shown as its terminal, Biny reads no transcript of it.
    case opencode
    /// Cognition's Devin CLI: shown as its terminal, Biny reads no transcript of it.
    case devin
    /// Antigravity's CLI: shown as its terminal, Biny reads no transcript of it.
    case agy
    /// xAI's Grok Build (its command is grok): its chat is read from its
    /// chat_history.jsonl on the Mac.
    case grok

    var id: String { rawValue }

    var title: String {
        switch self {
        case .claude: "Claude Code"
        case .codex: "Codex"
        case .pi: "pi"
        case .omp: "omp"
        case .amp: "Amp"
        case .opencode: "OpenCode"
        case .devin: "Devin"
        case .agy: "Antigravity"
        case .grok: "Grok Build"
        }
    }

    /// Whether Biny shows this agent as a chat with a composer rather than a terminal only.
    var hasChat: Bool {
        switch self {
        case .claude, .codex, .pi, .omp, .agy, .opencode, .grok: true
        case .amp, .devin: false
        }
    }

    /// The agent's short name in a sentence ("Starting Claude…", "Message Claude").
    var shortName: String {
        switch self {
        case .claude: "Claude"
        case .codex: "Codex"
        case .pi: "pi"
        case .omp: "omp"
        case .amp: "Amp"
        case .opencode: "OpenCode"
        case .devin: "Devin"
        case .agy: "Antigravity"
        case .grok: "Grok"
        }
    }

    /// The agent's monochrome mark in the asset catalog.
    var image: String {
        switch self {
        case .claude: "AgentClaude"
        case .codex: "AgentCodex"
        case .pi, .omp: "AgentPi"
        case .amp: "AgentAmp"
        case .opencode: "AgentOpenCode"
        case .devin: "AgentDevin"
        case .agy: "AgentAgy"
        case .grok: "AgentGrok"
        }
    }

    /// The agent's mark in its own colours, padded to an SF Symbol's size,
    /// for menus and pickers: there a template image takes the accent tint
    /// and fills the whole slot.
    var menuImage: String { image + "Menu" }
}

/// How the home page lists chats and spaces.
enum AgentSort: String, CaseIterable, Identifiable {
    /// The order on the Mac.
    case herdr
    /// What needs the user first.
    case status
    case name

    var id: String { rawValue }

    var title: String {
        switch self {
        case .herdr: String(localized: "As on Computer")
        case .status: String(localized: "Needs You First")
        case .name: String(localized: "Name")
        }
    }

    var icon: String {
        switch self {
        case .herdr: "desktopcomputer"
        case .status: "exclamationmark.bubble"
        case .name: "textformat"
        }
    }
}

extension HerdrSnapshot {
    func workspaces(sortedBy sort: AgentSort, pinned: [String] = []) -> [HerdrWorkspace] {
        var out: [HerdrWorkspace] = switch sort {
        case .herdr: workspaces
        case .status: workspaces.stableSorted { status(of: $0) < status(of: $1) }
        case .name: workspaces.stableSorted { $0.label.localizedStandardCompare($1.label) == .orderedAscending }
        }
        guard !pinned.isEmpty else { return out }
        var rank: [String: Int] = [:]
        for (i, id) in pinned.enumerated() where rank[id] == nil { rank[id] = i }
        func wsRank(_ ws: HerdrWorkspace) -> Int? {
            ws.ids.compactMap { rank[$0] }.min()
        }
        out = out.stableSorted { a, b in
            switch (wsRank(a), wsRank(b)) {
            case let (ra?, rb?): ra < rb
            case (_?, nil): true
            case (nil, _): false
            }
        }
        return out
    }

    func tabs(in workspace: HerdrWorkspace, sortedBy sort: AgentSort) -> [HerdrTab] {
        let tabs = tabs(in: workspace)
        switch sort {
        case .herdr: return tabs
        case .status: return tabs.stableSorted { status(of: $0) < status(of: $1) }
        case .name: return tabs.stableSorted { $0.displayName.localizedStandardCompare($1.displayName) == .orderedAscending }
        }
    }

    /// The most pressing status among a workspace's panes.
    private func status(of workspace: HerdrWorkspace) -> AgentStatus {
        panes.filter { $0.workspaceID == workspace.id }.map(\.agentStatus).min() ?? .unknown
    }
}

private extension Array {
    /// Sorted, ties kept in their order.
    func stableSorted(by less: (Element, Element) -> Bool) -> [Element] {
        enumerated().sorted { less($0.element, $1.element) || (!less($1.element, $0.element) && $0.offset < $1.offset) }.map(\.element)
    }
}

/// A restart of a pane's agent, as the phone follows it.
struct AgentRestart: Equatable {
    enum Phase: Equatable {
        case quitting, reopening
        /// Back, shown for a moment before the bar goes.
        case ready
        case done
        case failed(String)
    }

    var phase: Phase = .quitting
    let agentName: String
    let thenPrompt: String?
    let started = Date()
    var finished: Date?
    /// The request was cut off, so the snapshot says when it's done.
    var lost = false
    var afterItemID: String?
    var anchored = false

    var running: Bool { phase == .quitting || phase == .reopening }

    static func message(code: String?, detail: String?, name: String) -> String {
        switch code {
        case "quit_timeout": String(localized: "\(name) wouldn't quit, even when it was killed.")
        case "start_failed": detail.map { String(localized: "\(name) quit but didn't open again: \($0)") } ?? String(localized: "\(name) quit but didn't open again.")
        case "no_agent_session": String(localized: "\(name) has no session to open again yet.")
        case "unsupported_agent": String(localized: "\(name) can't be restarted from the phone.")
        case "pane_not_found": String(localized: "This pane is no longer open.")
        default: detail ?? String(localized: "The restart didn't work.")
        }
    }
}
