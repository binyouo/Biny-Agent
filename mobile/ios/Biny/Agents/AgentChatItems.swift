// One entry of an agent's transcript: the user's message, the agent's
// reply, its thinking, a tool call, or a notice such as a slash command.

import SwiftUI

struct AgentChatItemView: View, Equatable {
    let item: HerdrChatItem

    var body: some View {
        content.environment(\.rowFoldKey, item.id)
    }

    @ViewBuilder
    private var content: some View {
        switch item.kind {
        case .user: UserBubble(item: item)
        case .assistant: AssistantText(id: item.id, text: item.text ?? "")
        case .thinking: ThinkingView(text: item.text ?? "")
        case .tool:
            if let tool = item.tool {
                if let ask = tool.askPart { AnsweredQuestionCard(part: ask) } else { AgentToolCard(tool: tool) }
            }
        case .notice: NoticeView(item: item)
        case .recap: RecapView(text: item.text ?? "")
        case .teammate: TeammateView(item: item)
        }
    }
}

/// One row of the transcript: a message, or the run of tool calls and
/// thinking between two messages.
struct AgentChatGroup: Identifiable, Equatable {
    var items: [HerdrChatItem]
    /// Timestamp of the item immediately before this group, so a leading
    /// thinking item inside an expanded steps group can show "Thought for Ns".
    var prevTime: Date? = nil
    /// When the agent's next words came after this run, the run's end.
    var nextTime: Date? = nil
    var id: String { items[0].id }
    /// A group is a steps run when it contains at least one non-question tool
    /// call. Pure-thinking runs stay standalone thinking items.
    var isSteps: Bool { items.contains(where: \.isStep) }

    /// How long a run of steps took: from the item before it (the person's
    /// message, or the agent's words before the calls) to the agent's next
    /// words — or, with none after it, to the run's last call. Unknown, or
    /// longer than a working day (a call left open overnight): nil. The
    /// desktop's hdcStepsSpan.
    var span: TimeInterval? {
        guard let start = prevTime, let end = nextTime ?? items.last?.time else { return nil }
        let d = end.timeIntervalSince(start).rounded()
        guard d >= 1, d <= 12 * 3600 else { return nil }
        return d
    }

    /// Merge contiguous thinking and tool items between messages into one
    /// collapsed work unit so long multi-step turns fold into a single
    /// human-readable summary instead of stacked "Thought · 1 other step" rows.
    /// `hiding` is items left out: BackgroundEvent.superseded's.
    static func grouping(_ items: some Sequence<HerdrChatItem>, precedingTime: Date? = nil, hiding: Set<String> = []) -> [AgentChatGroup] {
        var out: [AgentChatGroup] = []
        var prevTime = precedingTime
        // The run waiting for the item after it, which may end it.
        var openRun: Int?
        for item in items where !hiding.contains(item.id) {
            if item.isStepOrThinking, let last = out.last, last.items.first?.isStepOrThinking == true {
                out[out.count - 1].items.append(item)
            } else {
                if item.kind != .recap, let i = openRun {
                    if item.kind == .assistant { out[i].nextTime = item.time }
                    openRun = nil
                }
                out.append(AgentChatGroup(items: [item], prevTime: prevTime))
                if item.isStepOrThinking { openRun = out.count - 1 }
            }
            if item.kind != .recap {
                prevTime = item.time
            }
        }
        return out
    }

    /// The items a turn is read from: the transcript, then each message
    /// sent while the agent was idle that the transcript doesn't show yet.
    /// Such a message starts the next turn, so the one before stays
    /// finished while the agent picks it up. Read from the transcript
    /// alone, the pane turning working a moment before the message reached
    /// the transcript reopened the last turn — its footer went and its
    /// steps unfolded — and closed it again once the message landed, so
    /// everything above the message just sent was drawn twice.
    static func turn(_ items: some Collection<HerdrChatItem>, sending: [HerdrChatItem], opening: Set<String>) -> [HerdrChatItem] {
        Array(items) + sending.filter { opening.contains($0.id) }
    }

    /// The steps group (by id) that keeps its latest steps in view: the
    /// last one of the turn still going, until the turn ends or the next
    /// group of calls starts — not just while a call runs. Folding as each
    /// call finished and unfolding as the next one started grew and shrank
    /// the end of the chat every few seconds (with Codex, whose every call
    /// sits between two messages, the whole conversation bounced). The
    /// turn's earlier groups fold to their line: held open too, a long turn
    /// stacked the tails of every group and the chat read as a wall of
    /// calls.
    static func held(_ items: [HerdrChatItem], working: Bool) -> Set<String> {
        guard working else { return [] }
        let start = items.lastIndex { $0.kind == .user && !$0.queued } ?? -1
        var last: String?
        var runStart: String?
        var runHasTool = false
        for item in items[(start + 1)...] {
            if item.isStepOrThinking {
                if runStart == nil {
                    runStart = item.id
                    runHasTool = false
                }
                if item.isStep { runHasTool = true }
                if runHasTool { last = runStart }
            } else {
                runStart = nil
                runHasTool = false
            }
        }
        return last.map { [$0] } ?? []
    }
}

struct AgentChatGroupView: View, Equatable {
    let group: AgentChatGroup
    var held = false
    var liveThought = false

    var body: some View {
        if group.isSteps {
            AgentStepsGroup(items: group.items, prevTime: group.prevTime, span: group.span, held: held, liveThought: liveThought)
                .environment(\.rowFoldKey, group.id)
        } else if group.items.count == 1 {
            AgentChatItemView(item: group.items[0]).equatable()
        } else {
            VStack(alignment: .leading, spacing: 14) {
                ForEach(group.items) { AgentChatItemView(item: $0).equatable() }
            }
        }
    }
}

/// Deterministic readable fallback classifier and labeler for a run of Herdr
/// tool calls, used while live or before a persisted tool-model summary lands.
enum AgentStepsSummary {
    enum Kind: CaseIterable { case command, edit, read, search, web, agent, other }

    static func normalizeName(_ raw: String) -> String {
        var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        let lower = s.lowercased()
        for prefix in ["default_api:", "functions.", "mcp_tools_"] {
            if lower.hasPrefix(prefix) {
                s = String(s.dropFirst(prefix.count))
                break
            }
        }
        return s
    }

    static func prettyName(_ raw: String) -> String {
        var s = normalizeName(raw)
        if s.hasPrefix("mcp__") {
            let parts = s.components(separatedBy: "__")
            if parts.count >= 3, let last = parts.last, !last.isEmpty {
                s = last
            }
        }
        let words = s.replacingOccurrences(of: "_", with: " ")
            .replacingOccurrences(of: "-", with: " ")
            .split(whereSeparator: \.isWhitespace)
            .joined(separator: " ")
        guard !words.isEmpty else { return "" }
        return words.prefix(1).uppercased() + words.dropFirst()
    }

    static func kind(_ name: String) -> Kind {
        let n = normalizeName(name).lowercased()
        switch n {
        case "bash", "bashoutput", "killshell", "shell", "exec_command", "local_shell", "run_command", "run_script", "command_status", "send_command_input", "read_terminal", "terminal":
            return .command
        case "edit", "multiedit", "write", "notebookedit", "apply_patch", "edit_file", "write_file", "write_to_file", "replace_file_content", "multi_replace_file_content":
            return .edit
        case "read", "view", "read_file", "view_file", "view_file_outline", "view_code_item", "read_thread", "read_resource", "list_dir":
            return .read
        case "grep", "glob", "ls", "find", "search", "grep_search", "find_by_name", "search_files", "ripgrep", "list_resources", "search_thread", "toolsearch":
            return .search
        case "webfetch", "websearch", "web_search", "search_web", "read_url_content", "fetch_url":
            return .web
        case "task", "agent", "invoke_subagent", "subagent":
            return .agent
        default:
            return .other
        }
    }

    private static func phrase(_ kind: Kind, _ n: Int) -> String {
        let one = n == 1
        return switch kind {
        case .command: one ? String(localized: "ran 1 command") : String(localized: "ran \(n) commands")
        case .edit: one ? String(localized: "edited 1 file") : String(localized: "edited \(n) files")
        case .read: one ? String(localized: "read 1 file") : String(localized: "read \(n) files")
        case .search: one ? String(localized: "searched once") : String(localized: "searched \(n) times")
        case .web: one ? String(localized: "looked up 1 page") : String(localized: "looked up \(n) pages")
        case .agent: one ? String(localized: "ran 1 subagent") : String(localized: "ran \(n) subagents")
        case .other: one ? String(localized: "1 other step") : String(localized: "\(n) other steps")
        }
    }

    private static func otherLabel(_ others: [HerdrToolCall]) -> String? {
        guard !others.isEmpty else { return nil }
        if others.count == 1 {
            if let s = others[0].summary?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty {
                let compact = s.split(whereSeparator: \.isWhitespace).joined(separator: " ")
                return compact.count > 56 ? String(compact.prefix(56)) + "…" : compact
            }
            let nm = prettyName(others[0].name)
            return nm.isEmpty ? nil : nm
        }
        let first = prettyName(others[0].name)
        guard !first.isEmpty else { return nil }
        if others.dropFirst().allSatisfy({ prettyName($0.name) == first }) {
            return "\(first) ×\(others.count)"
        }
        return nil
    }

    /// What a run of tool calls did, in a line; a file edited twice counts once.
    static func summary(_ tools: [HerdrToolCall]) -> String {
        var counts: [Kind: Int] = [:]
        var files = Set<String>()
        var others: [HerdrToolCall] = []
        for tool in tools {
            let k = kind(tool.name)
            if k == .edit, let path = tool.string("file_path") ?? tool.string("path") ?? tool.string("TargetFile") {
                if !files.insert(path).inserted { continue }
            }
            if k == .other { others.append(tool) }
            counts[k, default: 0] += 1
        }
        let line = Kind.allCases.compactMap { k -> String? in
            guard let n = counts[k], n > 0 else { return nil }
            if k == .other, let lbl = otherLabel(others) { return lbl }
            return phrase(k, n)
        }.joined(separator: String(localized: ", "))
        guard !line.isEmpty else { return "" }
        return line.prefix(1).uppercased() + line.dropFirst()
    }

    /// Duration in whole seconds for a thinking item relative to the previous
    /// item, matching desktop `hdcThinkLive` (positive deltas under 1 hour).
    static func thoughtSeconds(item: HerdrChatItem, previousTime: Date?) -> Int? {
        guard let prev = previousTime, let cur = item.time else { return nil }
        let delta = cur.timeIntervalSince(prev)
        guard delta > 0, delta < 3600 else { return nil }
        return max(1, Int(delta.rounded()))
    }

    /// Header label for an inline thinking segment inside an expanded steps group.
    static func thoughtLabel(item: HerdrChatItem, previousTime: Date?, live: Bool) -> String {
        if live { return String(localized: "Thinking") }
        if let secs = thoughtSeconds(item: item, previousTime: previousTime) {
            return String(localized: "Thought for \(ReasoningRow.format(Double(secs)))")
        }
        return String(localized: "Thought")
    }
}

/// A run of thinking and tool calls, folded to one quiet line — showing the
/// persisted tool-model summary when settled, or a crisp deterministic
/// fallback while loading / offline. The desktop's StepsGroup.
private struct AgentStepsGroup: View {
    let items: [HerdrChatItem]
    var prevTime: Date? = nil
    var span: TimeInterval? = nil
    var held = false
    var liveThought = false
    @KeptFold("steps") private var open = false
    @State private var collapsedThoughts: Set<String> = []

    private var tools: [HerdrToolCall] { items.compactMap(\.tool) }

    var body: some View {
        #if DEBUG
        let _ = DevPerf.row(0)
        #endif
        let tools = tools
        if tools.isEmpty {
            VStack(alignment: .leading, spacing: 14) {
                ForEach(items) { AgentChatItemView(item: $0) }
            }
        } else {
            let running = tools.first { !$0.done }
            let images = tools.flatMap(\.resultImages)
            // Live: the steps stay in view while they run, the last few
            // under the count so far, and fold to the line once the turn
            // is done.
            let live = running != nil || held
            let aiSummary = live ? nil : ToolGroupSummaryStore.shared.summary(for: ToolGroupSummaries.herdrKey(for: items))
            let hasThinking = items.contains { $0.kind == .thinking }
            let headerText: String = {
                if live {
                    return tools.contains(where: \.done)
                        ? AgentStepsSummary.summary(tools.filter(\.done))
                        : String(localized: "Working…")
                }
                if let aiSummary, !aiSummary.isEmpty { return aiSummary }
                let base = AgentStepsSummary.summary(tools)
                return hasThinking ? "\(String(localized: "Thought")) · \(base)" : base
            }()
            VStack(alignment: .leading, spacing: 8) {
                Button {
                    withAnimation(Motion.snappy) { open.toggle() }
                } label: {
                    HStack(spacing: 5) {
                        if live { Spinner(size: .mini) }
                        Text(headerText)
                            .lineLimit(1)
                            .truncationMode(aiSummary != nil ? .tail : .middle)
                            // No shimmer: the spinner says a step runs, and the
                            // working bar below is the page's one shimmer.
                        // How long the run took, beside its line and never cut by it.
                        if !live, let span {
                            Text(AgentTurnFooter.duration(span))
                                .monospacedDigit()
                                .foregroundStyle(Theme.Text.tertiary)
                                .lineLimit(1)
                                .fixedSize()
                        }
                        if running == nil, tools.contains(where: \.isError) {
                            Image(systemName: "exclamationmark.circle").font(.caption)
                        }
                        Image(systemName: "chevron.right")
                            .font(.caption2.weight(.semibold))
                            .rotationEffect(.degrees(open ? 90 : 0))
                    }
                    .font(.footnote)
                    .foregroundStyle(Theme.Text.secondary)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .zIndex(1)

                if open {
                    VStack(alignment: .leading, spacing: 8) {
                        ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
                            if item.kind == .thinking {
                                let itemPrevTime = index > 0 ? items[index - 1].time : prevTime
                                let isLiveThought = liveThought && index == items.count - 1
                                let thinkOpen = !collapsedThoughts.contains(item.id)
                                InlineStepThinkingView(
                                    text: item.text ?? "",
                                    label: AgentStepsSummary.thoughtLabel(item: item, previousTime: itemPrevTime, live: isLiveThought),
                                    open: thinkOpen,
                                    onToggle: {
                                        withAnimation(Motion.snappy) {
                                            if thinkOpen {
                                                collapsedThoughts.insert(item.id)
                                            } else {
                                                collapsedThoughts.remove(item.id)
                                            }
                                        }
                                    }
                                )
                            } else {
                                AgentChatItemView(item: item)
                            }
                        }
                    }
                    .padding(.leading, 10)
                    .overlay(alignment: .leading) {
                        Capsule().fill(Theme.Text.primary.opacity(0.1)).frame(width: 2)
                    }
                    .padding(.bottom, 4)
                    .transition(.opacity)
                } else if live {
                    let tailStart = max(0, items.count - Self.liveTail)
                    VStack(alignment: .leading, spacing: 8) {
                        ForEach(Array(items.enumerated().dropFirst(tailStart)), id: \.element.id) { index, item in
                            if item.kind == .thinking, liveThought, index == items.count - 1 {
                                let itemPrevTime = index > 0 ? items[index - 1].time : prevTime
                                let thinkOpen = !collapsedThoughts.contains(item.id)
                                InlineStepThinkingView(
                                    text: item.text ?? "",
                                    label: AgentStepsSummary.thoughtLabel(item: item, previousTime: itemPrevTime, live: true),
                                    open: thinkOpen,
                                    onToggle: {
                                        withAnimation(Motion.snappy) {
                                            if thinkOpen {
                                                collapsedThoughts.insert(item.id)
                                            } else {
                                                collapsedThoughts.remove(item.id)
                                            }
                                        }
                                    }
                                )
                            } else {
                                AgentChatItemView(item: item)
                            }
                        }
                    }
                    .padding(.leading, 10)
                    .overlay(alignment: .leading) {
                        Capsule().fill(Theme.Text.primary.opacity(0.1)).frame(width: 2)
                    }
                    .padding(.bottom, 4)
                    .transition(.opacity)
                } else if !images.isEmpty {
                    ToolResultImages(urls: images.map { HerdrMedia.url(for: $0.url) })
                }
                // What the calls sent the user (`biny send file …`), open or not.
                AgentSentFiles(tools: tools)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    /// How many of the latest steps show while they run.
    private static let liveTail = 4
}

private struct InlineStepThinkingView: View {
    let text: String
    let label: String
    let open: Bool
    let onToggle: () -> Void

    var body: some View {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                Button(action: onToggle) {
                    HStack(spacing: 5) {
                        Text(label)
                        Image(systemName: "chevron.right")
                            .font(.caption2.weight(.semibold))
                            .rotationEffect(.degrees(open ? 90 : 0))
                        Spacer(minLength: 0)
                    }
                    .font(.caption)
                    .foregroundStyle(Theme.Text.secondary.opacity(0.85))
                    .padding(.vertical, 4)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                // Keep the header button above the selectable body text in
                // hit-test order: on iOS 26/27 a trailing `.textSelection(.enabled)`
                // sibling intercepts taps aimed at a compact button directly above it.
                .zIndex(1)
                if open {
                    Text(trimmed)
                        .font(.footnote)
                        .italic()
                        .foregroundStyle(Theme.Text.secondary)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

extension HerdrChatItem {
    /// A question to the person stands on its own, as in Biny's chat.
    var isStep: Bool { kind == .tool && tool?.askPart == nil }
    /// Thinking and non-question tool calls between two messages fold together
    /// into one work unit when the run contains at least one tool call.
    var isStepOrThinking: Bool { isStep || kind == .thinking }

    /// The row's images in the order it shows them, for paging in the lightbox.
    var imageURLs: [String] {
        let paths: [String]
        switch kind {
        case .user: paths = images.map(\.url) + HerdrMedia.imagePaths(in: text ?? "")
        case .assistant: paths = HerdrMedia.imagePaths(in: text ?? "")
        case .tool, .notice: paths = tool?.resultImages.map(\.url) ?? []
        case .thinking, .recap, .teammate: paths = []
        }
        return paths.map(HerdrMedia.url(for:))
    }
}

extension EnvironmentValues {
    /// Maps each assistant chat item id to the user message id that opened its turn.
    @Entry var herdrTurnUsers: [String: String] = [:]
}

private struct AssistantText: View {
    /// The chat item it shows; none (a subagent's report) has nothing to quote.
    var id: String = ""
    let text: String
    @State private var selecting = false
    @Environment(AppModel.self) private var app: AppModel?
    @Environment(\.herdrQuote) private var quote
    @Environment(\.herdrPaneID) private var paneID
    @Environment(\.herdrArrivals) private var arrivals
    @Environment(\.herdrTurnUsers) private var turnUsers
    @Environment(\.herdrRetry) private var retry
    @Environment(\.herdrRewind) private var rewind
    @Environment(\.herdrBranch) private var branch
    @Environment(\.herdrBranching) private var branching

    var body: some View {
        #if DEBUG
        let _ = DevPerf.row(1)
        #endif
        VStack(alignment: .leading, spacing: 8) {
            // A reply that just came in flows in, as Biny's own do; history
            // (and a row rebuilt later) is there at once.
            SwiftUI.Group {
                if !id.isEmpty, arrivals?.isNew(id) == true {
                    RevealMarkdown(text: text)
                } else {
                    MarkdownText(text: text)
                }
            }
            .environment(\.liveTranslatable, true) // Chat/LiveTranslate.swift
            ForEach(HerdrMedia.imagePaths(in: text), id: \.self) { RemoteImage(url: HerdrMedia.url(for: $0)) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        // Markdown only copies a whole block; the sheet picks any part.
        .contextMenu { Deferred {
            let turnUserID = id.isEmpty ? nil : turnUsers[id]
            let speakID = "hdc:\(id.isEmpty ? String(text.hashValue) : id)"
            let speaking = VoiceOut.shared.phase(of: speakID) != .idle
            let plain = HerdrQuote.plainText(text)
            if !id.isEmpty, let quote {
                if let reply = HerdrQuote.replyQuote(id: id, text: text, paneID: paneID ?? "") {
                    Button {
                        Haptics.selection()
                        quote(reply)
                    } label: { Label("Reply", systemImage: "arrowshape.turn.up.left") }
                }
                if !text.isEmpty {
                    Button { selecting = true } label: { Label("Quote…", systemImage: "text.quote") }
                }
            }
            if SpeechText.hasContent(text) {
                Button {
                    Haptics.selection()
                    VoiceOut.shared.toggle(id: speakID, text: text, source: app?.api.map { MacVoice(backend: $0.backend) })
                } label: {
                    Label(speaking ? LocalizedStringKey("Stop Reading") : LocalizedStringKey("Read Aloud"), systemImage: speaking ? "stop.fill" : "speaker.wave.2")
                }
            }
            if (retry != nil && turnUserID != nil) || (branch != nil && !id.isEmpty) || (rewind != nil && turnUserID != nil) {
                Section {
                    if let retry, let turnUserID {
                        Button("Retry", systemImage: "arrow.clockwise") {
                            Haptics.impact(.light)
                            retry(turnUserID)
                        }
                    }
                    if let branch, !id.isEmpty {
                        Button {
                            Haptics.selection()
                            branch(id, .after)
                        } label: {
                            Label(branching ? LocalizedStringKey("Branching…") : LocalizedStringKey("Branch"), systemImage: "arrow.triangle.branch")
                        }
                        .disabled(branching)
                    }
                    if let rewind, let turnUserID {
                        Button("Rewind to here", systemImage: "arrow.counterclockwise") { rewind(turnUserID) }
                    }
                }
            }
            Section {
                MessageMenu(text: text) { selecting = true }
                if !plain.isEmpty, plain != text.trimmingCharacters(in: .whitespacesAndNewlines) {
                    Button {
                        UIPasteboard.general.string = plain
                        Haptics.impact(.light)
                    } label: { Label("Copy as Plain Text", systemImage: "doc.plaintext") }
                }
            }
        } } preview: {
            MessagePreview(text: text, user: false)
        }
        .sheet(isPresented: $selecting) { SelectTextSheet(text: text, onQuote: (id.isEmpty ? nil : quote).map { quote in { s in
            // The context from the occurrence selected, in the text as the sheet showed it.
            let shown = SelectableText.styled(text).string
            if let cite = Cite(quoting: s.text, in: shown, selected: s.range, messageId: id, threadId: paneID ?? "") {
                quote(AgentQuote(cite: cite, text: s.text.trimmingCharacters(in: .whitespacesAndNewlines)))
            }
        } }) }
    }
}

private struct UserBubble: View {
    let item: HerdrChatItem
    @State private var selecting = false
    @Environment(\.herdrCites) private var cites
    @Environment(\.herdrQuote) private var quote
    @Environment(\.herdrPaneID) private var paneID
    /// Rewind to before this message (AgentRewind.swift), where the chat can be.
    @Environment(\.herdrRewind) private var rewind
    /// Edit and Retry (AgentResend.swift): the message again, changed or not.
    @Environment(\.herdrEdit) private var edit
    @Environment(\.herdrRetry) private var retry
    /// Branch into a new chat before this message.
    @Environment(\.herdrBranch) private var branch
    @Environment(\.herdrBranching) private var branching

    var body: some View {
        #if DEBUG
        let _ = DevPerf.row(2)
        #endif
        HStack {
            Spacer(minLength: 48)
            VStack(alignment: .trailing, spacing: 6) {
                let unwrapped = AgentQueuedStack.display(item.text ?? "")
                ForEach(item.images, id: \.url) { RemoteImage(url: HerdrMedia.url(for: $0.url), maxHeight: 220) }
                ForEach(HerdrMedia.imagePaths(in: unwrapped), id: \.self) { RemoteImage(url: HerdrMedia.url(for: $0), maxHeight: 220) }
                // What Biny added under a card's task folds under the bubble.
                let (said, boardContext) = BoardContext.split(unwrapped)
                if !said.isEmpty {
                    let text = said
                    // A quote on top reads as its card, the rest below it.
                    let cite = cites[item.id] ?? []
                    let rest = cite.isEmpty ? text : HerdrQuote.splitAll(text)?.rest ?? text
                    let bodyText = rest.isEmpty ? text : rest
                    LinkedText(text: rest)
                        .citeMarkable { rest }
                        .font(.message)
                        .foregroundStyle(Theme.Bubble.userText)
                        // Links in the bubble's own colour, underlined, as
                        // Messages does; the accent is lost on the bubble.
                        .tint(Theme.Bubble.userText)
                        .citeInset(cite, hasText: !rest.isEmpty)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 10)
                        .background(Theme.Bubble.user, in: RoundedRectangle(cornerRadius: Theme.Radius.bubble, style: .continuous))
                        // Hidden while the composer's words fly into it.
                        .sendFlightTarget(item.id)
                        .sendRippleLeaf()
                        .contextMenu { Deferred {
                            let plain = HerdrQuote.plainText(text)
                            if let quote, !item.id.hasPrefix("sending-") {
                                if let reply = HerdrQuote.replyQuote(id: item.id, text: bodyText, paneID: paneID ?? "") {
                                    Button {
                                        Haptics.selection()
                                        quote(reply)
                                    } label: { Label("Reply", systemImage: "arrowshape.turn.up.left") }
                                }
                                Button { selecting = true } label: { Label("Quote…", systemImage: "text.quote") }
                            }
                            // Not one still on its way: the Mac has no id for it yet.
                            if !item.id.hasPrefix("sending-") {
                                // Not one queued behind a turn: it hasn't been sent to the agent yet.
                                if !item.queued, (edit != nil || retry != nil || branch != nil) {
                                    Section {
                                        if let edit {
                                            Button("Edit", systemImage: "pencil") {
                                                Haptics.selection()
                                                edit(item.id)
                                            }
                                        }
                                        if let retry {
                                            Button("Retry", systemImage: "arrow.clockwise") {
                                                Haptics.impact(.light)
                                                retry(item.id)
                                            }
                                        }
                                        if let branch {
                                            Button {
                                                Haptics.selection()
                                                branch(item.id, .before)
                                            } label: {
                                                Label(branching ? LocalizedStringKey("Branching…") : LocalizedStringKey("Branch"), systemImage: "arrow.triangle.branch")
                                            }
                                            .disabled(branching)
                                        }
                                    }
                                }
                                if let rewind {
                                    Section {
                                        Button("Rewind to here", systemImage: "arrow.counterclockwise") { rewind(item.id) }
                                    }
                                }
                            }
                            Section {
                                MessageMenu(text: text) { selecting = true }
                                if !plain.isEmpty, plain != text.trimmingCharacters(in: .whitespacesAndNewlines) {
                                    Button {
                                        UIPasteboard.general.string = plain
                                        Haptics.impact(.light)
                                    } label: { Label("Copy as Plain Text", systemImage: "doc.plaintext") }
                                }
                            }
                        } } preview: {
                            MessagePreview(text: text, user: true)
                        }
                        .sheet(isPresented: $selecting) {
                            SelectTextSheet(text: bodyText, onQuote: (item.id.hasPrefix("sending-") ? nil : quote).map { quote in { s in
                                let shown = SelectableText.styled(bodyText).string
                                if let c = Cite(quoting: s.text, in: shown, selected: s.range, messageId: item.id, threadId: paneID ?? "") {
                                    quote(AgentQuote(cite: c, text: s.text.trimmingCharacters(in: .whitespacesAndNewlines)))
                                }
                            } })
                        }
                }
                if let boardContext { BoardContextFold(context: boardContext) }
                if item.queued {
                    Label("Sent while working", systemImage: "text.line.first.and.arrowtriangle.forward")
                        .font(.caption2)
                        .foregroundStyle(Theme.Text.tertiary)
                        .accessibilityLabel("Sent while the agent was working")
                }
            }
        }
    }
}

/// The board context Biny put under a card's task: folded to one quiet
/// line under the bubble, the whole of it a tap away.
private struct BoardContextFold: View {
    let context: String
    @KeptFold("board") private var open = false

    var body: some View {
        VStack(alignment: .trailing, spacing: 6) {
            Button {
                withAnimation(Motion.snappy) { open.toggle() }
            } label: {
                HStack(spacing: 4) {
                    Image(systemName: "rectangle.split.3x1")
                    Text("Board context")
                    Image(systemName: "chevron.down")
                        .font(.caption2.weight(.semibold))
                        .rotationEffect(.degrees(open ? 180 : 0))
                }
                .font(.caption2)
                .foregroundStyle(Theme.Text.tertiary)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .zIndex(1)
            .accessibilityValue(open ? Text("Shown") : Text("Hidden"))
            if open {
                Text(context)
                    .font(.footnote)
                    .foregroundStyle(Theme.Text.secondary)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 9)
                    .background(Theme.Text.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    .transition(.opacity.combined(with: .scale(scale: 0.96, anchor: .topTrailing)))
            }
        }
    }
}

/// Messages waiting for the agent to finish its turn, stacked above the
/// composer the way Claude Code shows them under its prompt.
struct AgentQueuedStack: View {
    let queued: [HerdrQueuedMessage]
    /// Claude Code's send-now key: what waits goes in at the agent's next
    /// step rather than after its turn (Discord: xy). nil for other agents.
    var sendNow: (() async -> Void)? = nil
    @State private var sending = false

    var body: some View {
        VStack(alignment: .trailing, spacing: 6) {
            HStack(spacing: 6) {
                Label(queued.count == 1 ? "Queued" : "\(queued.count) queued", systemImage: "clock")
                    .contentTransition(.numericText())
                if let sendNow {
                    Text(verbatim: "·").foregroundStyle(Theme.Text.tertiary)
                    Button {
                        guard !sending else { return }
                        sending = true
                        Haptics.selection()
                        Task {
                            await sendNow()
                            // A second press doesn't go out while the first
                            // is on its way; the stack goes once taken in.
                            try? await Task.sleep(for: .seconds(3))
                            sending = false
                        }
                    } label: {
                        Text("Send now")
                            .foregroundStyle(sending ? Theme.Text.tertiary : Theme.Text.primary)
                            .padding(.vertical, 6)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(sending)
                    .accessibilityIdentifier("agent.queued.sendNow")
                }
            }
            .font(.caption.weight(.medium))
            .foregroundStyle(Theme.Text.secondary)
            ForEach(queued) { q in
                Text(Self.display(q.text))
                    .font(.subheadline)
                    .foregroundStyle(Theme.Text.secondary)
                    .lineLimit(3)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .floatingChrome(RoundedRectangle(cornerRadius: 16, style: .continuous), interactive: false)
                    .transition(.asymmetric(insertion: .offset(y: 10).combined(with: .opacity), removal: .scale(scale: 0.9, anchor: .bottomTrailing).combined(with: .opacity)))
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.leading, 48)
        .padding(.horizontal, Theme.Spacing.gutter)
        .animation(Motion.snappy, value: queued)
    }

    /// Bracketed-paste prompts come back from Claude Code wrapped in
    /// `<pasted_content ...>` tags (including attributes on the closing tag);
    /// strip them for display, matching desktop's `hdcDisplayQueued` (Discord: Ian).
    nonisolated static func display(_ text: String) -> String {
        guard text.contains("pasted_content") else { return text.trimmingCharacters(in: .whitespacesAndNewlines) }
        return text.replacing(/<\/?pasted_content[^>]*>/, with: "").trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

private struct ThinkingView: View {
    let text: String
    @KeptFold("thinking") private var open = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button {
                withAnimation(Motion.snappy) { open.toggle() }
            } label: {
                HStack(spacing: 5) {
                    Text("Thinking")
                    Image(systemName: "chevron.right")
                        .font(.caption2.weight(.semibold))
                        .rotationEffect(.degrees(open ? 90 : 0))
                }
                .font(.footnote)
                .foregroundStyle(Theme.Text.secondary)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .zIndex(1)
            if open {
                Text(text)
                    .font(.footnote)
                    .italic()
                    .foregroundStyle(Theme.Text.secondary)
                    .textSelection(.enabled)
                    .padding(.leading, 10)
                    .overlay(alignment: .leading) { Rectangle().fill(Theme.Surface.separator).frame(width: 2) }
                    .contentShape(Rectangle())
                    // A tap folds it again; a long press still selects.
                    .onTapGesture { withAnimation(Motion.snappy) { open = false } }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct NoticeView: View {
    let item: HerdrChatItem
    @Environment(\.commandRuns) private var runs

    var body: some View {
        let text = (item.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if let command = SlashCommand(text) {
            let run = runs.run[item.id] ?? 1
            if run > 1 {
                CommandRerunLine(command: command, run: run, time: item.time)
            } else {
                CommandCard(command: command, time: item.time)
            }
        } else if let event = BackgroundEvent(text) {
            BackgroundEventCard(event: event, time: item.time, job: item.tool)
        } else {
            // A capsule only suits one line: a wrapped notice in one
            // turns into a lozenge with a huge radius.
            Text(text)
                .font(.caption)
                .foregroundStyle(Theme.Text.secondary)
                .lineLimit(4)
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .background(Theme.Surface.code, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .frame(maxWidth: .infinity)
        }
    }
}

/// Claude Code's word that something it left running is done:
/// `Background command "Run the tests" completed (exit code 0)`.
struct BackgroundEvent: Equatable {
    enum Source { case command, monitor, agent, workflow, task }
    enum Outcome { case done, failed, stopped, ended }

    let source: Source
    /// What the agent called it: "Run the tests".
    let title: String
    let outcome: Outcome
    /// Shown only when it says something: a non-zero exit.
    let exitCode: Int?
    /// Custom trailing status when outcome is `.ended` (e.g. `matched 5 lines`).
    let detail: String?
    /// The job is still going and the agent is waiting on it:
    /// `Agent "x" is waiting on its own background work`.
    var waiting: Bool { outcome == .ended && detail?.range(of: #"\bwaiting\b"#, options: [.regularExpression, .caseInsensitive]) != nil }

    /// The ids of the waiting notices a later notice of the same job makes
    /// stale. Claude Code writes one each time it looks in on a job that is
    /// still going, so one subagent stood in the chat as a card per look,
    /// all saying the same. Only the newest word on a job is drawn; its
    /// finish or failure is never hidden. The desktop's SupersededNotices.
    static func superseded(_ items: some BidirectionalCollection<HerdrChatItem>) -> Set<String> {
        var seen: Set<String> = []
        var out: Set<String> = []
        for item in items.reversed() where item.kind == .notice {
            guard let event = BackgroundEvent((item.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)) else { continue }
            let key = "\(event.source)\u{0}\(event.title)"
            if seen.contains(key) {
                if event.waiting { out.insert(item.id) }
            } else {
                seen.insert(key)
            }
        }
        return out
    }

    init?(_ text: String) {
        guard let m = text.firstMatch(of: /^(Background command|Monitor|Agent|Subagent|Workflow|Task|Background task)\s+"([\s\S]+)"\s+([^"]+)$/) else { return nil }
        switch m.1 {
        case "Background command": source = .command
        case "Monitor": source = .monitor
        case "Agent", "Subagent": source = .agent
        case "Workflow": source = .workflow
        default: source = .task
        }
        // Older desktops pass the summary on still XML-escaped.
        title = String(m.2)
            .replacingOccurrences(of: "&lt;", with: "<")
            .replacingOccurrences(of: "&gt;", with: ">")
            .replacingOccurrences(of: "&quot;", with: "\"")
            .replacingOccurrences(of: "&apos;", with: "'")
            .replacingOccurrences(of: "&amp;", with: "&")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let rawRest = String(m.3).trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedRest = rawRest.hasSuffix(".") ? String(rawRest.dropLast()) : rawRest
        let rest = trimmedRest.lowercased()
        let code = rest.firstMatch(of: /exit code (-?\d+)/).flatMap { Int($0.1) }
        if rest.contains("fail") || rest.contains("error") || (code ?? 0) != 0 {
            outcome = .failed
            detail = nil
        } else if rest.contains("stop") || rest.contains("kill") || rest.contains("cancel") || rest.contains("timed out") {
            outcome = .stopped
            detail = nil
        } else if rest.contains("complete") || rest.contains("finish") || rest.contains("succeed") {
            outcome = .done
            detail = nil
        } else {
            outcome = .ended
            detail = trimmedRest.isEmpty ? nil : trimmedRest
        }
        exitCode = code.flatMap { $0 == 0 ? nil : $0 }
    }

    var sourceName: LocalizedStringKey {
        switch source {
        case .command: "Background command"
        case .monitor: "Monitor"
        case .agent: "Subagent"
        case .workflow: "Workflow"
        case .task: "Background task"
        }
    }

    var symbol: String {
        switch source {
        case .command: "terminal"
        case .monitor: "waveform.path.ecg"
        case .agent: "person.2"
        case .workflow: "point.3.connected.trianglepath.dotted"
        case .task: "gearshape.2"
        }
    }
}

/// A background job's end, as a card of its own: what it was, and how it
/// went in a word and a colour, rather than the harness's sentence.
private struct BackgroundEventCard: View {
    let event: BackgroundEvent
    let time: Date?
    /// What the job ran and printed, from desktops that send it.
    let job: HerdrToolCall?
    @KeptFold("job") private var open = false

    private var isAgentDetail: Bool {
        guard let job else { return false }
        return job.string("command") == nil && (job.string("prompt") != nil || event.source == .agent)
    }

    private var hasDetail: Bool {
        guard let job else { return false }
        if isAgentDetail {
            let hasPrompt = !(job.string("prompt") ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            let hasResult = !(job.result ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            return hasPrompt || hasResult || !job.resultImages.isEmpty
        }
        return job.string("command") != nil
            || !(job.result ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            || !job.resultImages.isEmpty
    }
    /// Something to open to: the job's command and output, or a name two
    /// lines may cut short.
    private var long: Bool { hasDetail || event.title.count > 70 || event.title.contains("\n") }

    private var status: (label: String, symbol: String, tint: Color) {
        switch event.outcome {
        case .done: (String(localized: "Completed"), "checkmark.circle.fill", Theme.Status.done)
        case .failed:
            if let code = event.exitCode { (String(localized: "Failed · exit \(code)"), "xmark.circle.fill", Theme.Text.destructive) }
            else { (String(localized: "Failed"), "xmark.circle.fill", Theme.Text.destructive) }
        case .stopped: (String(localized: "Stopped"), "stop.circle.fill", Theme.Text.secondary)
        case .ended: (event.detail ?? String(localized: "Ended"), "checkmark.circle", Theme.Text.secondary)
        }
    }

    private func header(_ status: (label: String, symbol: String, tint: Color)) -> some View {
        HStack(alignment: open ? .top : .center, spacing: 12) {
            // The job's kind in a quiet tile; how it went rides on its
            // corner, as a badge does on an app icon.
            Image(systemName: event.symbol)
                .font(.system(size: 14, weight: .medium))
                .foregroundStyle(Theme.Text.secondary)
                .frame(width: 34, height: 34)
                .background(Theme.Palette.background.opacity(0.55), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .overlay(alignment: .bottomTrailing) {
                    Image(systemName: status.symbol)
                        .font(.system(size: 13, weight: .semibold))
                        .symbolRenderingMode(.palette)
                        .foregroundStyle(.white, status.tint)
                        .background(Circle().fill(Theme.Surface.card).padding(-2))
                        .offset(x: 4, y: 4)
                }
            VStack(alignment: .leading, spacing: 3) {
                Text(event.title)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(Theme.Text.primary)
                    .lineLimit(open ? nil : 2)
                    .multilineTextAlignment(.leading)
                    .frame(maxWidth: .infinity, alignment: .leading)
                HStack(spacing: 5) {
                    Text(verbatim: status.label).foregroundStyle(event.outcome == .failed ? status.tint : Theme.Text.secondary)
                    Text("·")
                    Text(event.sourceName)
                    // An icon says which a bare "4:32" is: how long the job
                    // ran (timer) or when it ended (clock).
                    if let ran {
                        Text("·")
                        Label(ran, systemImage: "timer").labelStyle(.metaIcon)
                    } else if let time {
                        Text("·")
                        Label(time.formatted(date: .omitted, time: .shortened), systemImage: "clock").labelStyle(.metaIcon)
                    }
                }
                .font(.caption)
                .foregroundStyle(Theme.Text.secondary)
                .lineLimit(1)
            }
            if long {
                Image(systemName: "chevron.down")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(Theme.Text.secondary)
                    .rotationEffect(.degrees(open ? 180 : 0))
                    .padding(.top, open ? 4 : 0)
            }
        }
    }

    /// "4m 32s": from the call that started the job to its notice.
    private var ran: String? {
        guard let start = job?.startedAt, let time, time > start else { return nil }
        let seconds = Int(time.timeIntervalSince(start).rounded())
        return Duration.seconds(seconds).formatted(.units(allowed: [.hours, .minutes, .seconds], width: .narrow, maximumUnitCount: 2))
    }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 16, style: .continuous)
        VStack(alignment: .leading, spacing: 12) {
            Button {
                guard long else { return }
                withAnimation(Motion.snappy) { open.toggle() }
            } label: {
                header(status)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if open, let job, hasDetail {
                VStack(alignment: .leading, spacing: 10) {
                    if isAgentDetail {
                        AgentJobDetail(job: job)
                    } else {
                        ToolDetail(tool: job)
                    }
                    if !job.resultImages.isEmpty {
                        ToolResultImages(urls: job.resultImages.map { HerdrMedia.url(for: $0.url) })
                    }
                }
                .transition(.opacity)
            }
        }
        .padding(.leading, 12)
        .padding(.trailing, 14)
        .padding(.vertical, 11)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.Surface.card, in: shape)
        .overlay(shape.strokeBorder(Theme.Palette.line2, lineWidth: 0.5))
        .shadow(color: Theme.shade(0.14), radius: 6, y: 3)
        // The button is never disabled when there is nothing to open: that
        // would grey the card out.
        .contextMenu {
            Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = event.title }
            if let command = job?.string("command") {
                Button("Copy Command", systemImage: "terminal") { UIPasteboard.general.string = command }
            }
            if let result = job?.result, !result.isEmpty {
                Button("Copy Output", systemImage: "text.alignleft") { UIPasteboard.general.string = result }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityHint(long ? (open ? "Shows less" : "Shows it all") : "")
    }
}

/// A slash command the user ran: `/loop every 10m check Slack`.
struct SlashCommand: Equatable {
    let text: String
    /// `/loop`.
    let name: String
    /// What follows the name, if anything.
    let args: String

    init?(_ text: String) {
        guard let m = text.firstMatch(of: /^(\/[A-Za-z][\w:.\-]*)(?:\s+([\s\S]*))?$/) else { return nil }
        self.text = text
        name = String(m.1)
        args = m.2.map { String($0).trimmingCharacters(in: .whitespacesAndNewlines) } ?? ""
    }

    var symbol: String { name == "/loop" ? "infinity" : "command" }
    var kind: String? { name == "/loop" ? String(localized: "Recurring") : nil }

    /// What a loop does each time, to run once now: its prompt without the
    /// interval (`/loop 5m /babysit` → `/babysit`). Never `/loop …` again,
    /// which would set up a second schedule beside the one already running.
    var runNow: String? {
        guard name == "/loop" else { return nil }
        let task = args.replacing(/^\d+\s*[smhd](?:\s+|$)/, with: "").trimmingCharacters(in: .whitespacesAndNewlines)
        return task.isEmpty ? nil : task
    }
}

/// How many times each slash command had run, by item id. A command that
/// comes back word for word (a /loop firing every ten minutes) is shown
/// whole the first time and as one line after that.
struct CommandRuns: Equatable {
    var run: [String: Int] = [:]

    init() {}

    init(_ items: some Sequence<HerdrChatItem>) {
        var seen: [String: Int] = [:]
        for item in items where item.kind == .notice {
            guard let text = item.text?.trimmingCharacters(in: .whitespacesAndNewlines), SlashCommand(text) != nil else { continue }
            let n = (seen[text] ?? 0) + 1
            seen[text] = n
            run[item.id] = n
        }
    }
}

private struct CommandRunsKey: EnvironmentKey {
    static let defaultValue = CommandRuns()
}

extension EnvironmentValues {
    var commandRuns: CommandRuns {
        get { self[CommandRunsKey.self] }
        set { self[CommandRunsKey.self] = newValue }
    }
}

/// The first run of a command: its name and time over the first two lines
/// of what it asked; tap for the rest.
private struct CommandCard: View {
    let command: SlashCommand
    let time: Date?
    @KeptFold private var open: Bool

    init(command: SlashCommand, time: Date?, open: Bool = false) {
        self.command = command
        self.time = time
        _open = KeptFold(wrappedValue: open, "command")
    }

    @Environment(\.herdrSendPrompt) private var sendPrompt
    @State private var sent = false

    /// The loop's task, when this card can run it now: an open /loop card in a pane's chat.
    private var runNow: String? { open && sendPrompt != nil ? command.runNow : nil }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 16, style: .continuous)
        VStack(alignment: .leading, spacing: 0) {
            header
            if let task = runNow, let sendPrompt {
                Button {
                    sendPrompt(task)
                    sent = true
                } label: {
                    Label(sent ? "Sent" : "Run now", systemImage: sent ? "checkmark" : "play.fill")
                        .font(.footnote.weight(.semibold))
                }
                .buttonStyle(.bordered)
                .buttonBorderShape(.capsule)
                .controlSize(.small)
                .tint(Theme.Text.primary)
                .disabled(sent)
                .padding(.horizontal, 14)
                .padding(.bottom, 12)
                .transition(.opacity)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.Surface.card, in: shape)
        .overlay(shape.strokeBorder(Theme.Palette.line2, lineWidth: 0.5))
        .shadow(color: Theme.shade(0.18), radius: 8, y: 4)
        .contextMenu {
            Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = command.text }
        }
    }

    private var header: some View {
        Button {
            withAnimation(Motion.snappy) { open.toggle() }
        } label: {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 8) {
                    // A bare glyph in the card's own grey: a coloured tile
                    // here read as a badge that belonged to something else.
                    Image(systemName: command.symbol)
                        .font(.system(size: 13, weight: .medium))
                        .foregroundStyle(Theme.Text.secondary)
                    Text(command.name)
                        .font(.system(.subheadline, design: .monospaced).weight(.semibold))
                        .foregroundStyle(Theme.Text.primary)
                    if let kind = command.kind {
                        Text(kind).font(.caption).foregroundStyle(Theme.Text.secondary)
                    }
                    Spacer(minLength: 4)
                    if let time {
                        Text(time.formatted(date: .omitted, time: .shortened))
                            .font(.caption)
                            .foregroundStyle(Theme.Text.secondary)
                    }
                    if !command.args.isEmpty {
                        Image(systemName: "chevron.down")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(Theme.Text.secondary)
                            .rotationEffect(.degrees(open ? 180 : 0))
                    }
                }
                if !command.args.isEmpty {
                    Text(command.args)
                        .font(.subheadline)
                        .foregroundStyle(Theme.Text.secondary)
                        .lineLimit(open ? nil : 2)
                        .multilineTextAlignment(.leading)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .padding(.horizontal, 14)
            .padding(.top, 12)
            .padding(.bottom, runNow == nil ? 13 : 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(command.args.isEmpty)
    }
}

/// A later run of the same command: one quiet line; tap it for the
/// command in full.
private struct CommandRerunLine: View {
    let command: SlashCommand
    let run: Int
    let time: Date?
    @KeptFold("rerun") private var open = false

    var body: some View {
        VStack(spacing: 8) {
            Button {
                withAnimation(Motion.snappy) { open.toggle() }
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: command.symbol).font(.caption2.weight(.semibold))
                    Text(command.name)
                        .font(.system(.caption, design: .monospaced).weight(.semibold))
                        .foregroundStyle(Theme.Text.primary.opacity(0.75))
                    Text(time.map { String(localized: "run \(run) · \($0.formatted(date: .omitted, time: .shortened))") } ?? String(localized: "run \(run)"))
                    Image(systemName: "chevron.down")
                        .font(.system(size: 8, weight: .bold))
                        .rotationEffect(.degrees(open ? 180 : 0))
                }
                .font(.caption)
                .foregroundStyle(Theme.Text.secondary)
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .combine)
            .accessibilityHint(open ? "Hides the command" : "Shows the command")
            if open {
                CommandCard(command: command, time: time, open: true)
                    .transition(.opacity.combined(with: .scale(scale: 0.97, anchor: .top)))
            }
        }
        .frame(maxWidth: .infinity)
    }
}

/// Claude Code's recap of an idle session: where things stand and what's next.
private struct RecapView: View {
    let text: String

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Label("Recap", systemImage: "clock.arrow.circlepath")
                .font(.caption.weight(.medium))
                .foregroundStyle(Theme.Text.secondary)
            MarkdownText(text: text.trimmingCharacters(in: .whitespacesAndNewlines))
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .background(Theme.Surface.code, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }
}

/// A message an agent-teams teammate sent to this session: one line until
/// tapped, as Claude Code's own view shows it.
private struct TeammateView: View {
    let item: HerdrChatItem
    @KeptFold("teammate") private var open = false

    private var text: String { (item.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines) }
    private var preview: String {
        if let s = item.summary?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty { return s }
        return text.split(separator: "\n", maxSplits: 1).first.map(String.init) ?? ""
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                withAnimation(Motion.snappy) { open.toggle() }
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: "bubble.left")
                        .font(.caption)
                        .foregroundStyle(Theme.Text.secondary)
                    Text(String(localized: "Message from @\(item.from ?? "?")"))
                        .font(.footnote.weight(.semibold))
                        .lineLimit(1)
                        .layoutPriority(1)
                    Text(open ? "" : preview)
                        .font(.footnote)
                        .foregroundStyle(Theme.Text.secondary)
                        .lineLimit(1)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Image(systemName: "chevron.right")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(Theme.Text.secondary)
                        .rotationEffect(.degrees(open ? 90 : 0))
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 9)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if open {
                MarkdownText(text: text)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 12)
                    .padding(.bottom, 10)
            }
        }
        .background(Theme.Surface.code, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }
}

/// A tool call and its result, folded to one line until tapped.
struct AgentToolCard: View {
    let tool: HerdrToolCall
    @Environment(\.herdrPaneID) private var paneID
    @Environment(\.openHerdrSubagent) private var openSubagent
    @KeptFold("tool") private var open = false
    @State private var showSubagent = false

    /// A subagent opens its own transcript rather than unfolding its prompt.
    private var subagentPane: String? { tool.name == "Agent" || tool.name == "Task" ? paneID : nil }

    var body: some View {
        #if DEBUG
        let _ = DevPerf.row(3)
        #endif
        VStack(alignment: .leading, spacing: 0) {
            Button {
                if subagentPane != nil {
                    if let openSubagent { openSubagent(tool) } else { showSubagent = true }
                } else {
                    withAnimation(Motion.snappy) { open.toggle() }
                }
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: icon)
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(Theme.Text.secondary)
                        .frame(width: 18)
                    Text(tool.name)
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Theme.Text.primary)
                    Text(tool.summary ?? "")
                        .font(.footnote)
                        .foregroundStyle(Theme.Text.secondary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    Spacer(minLength: 4)
                    status
                }
                .padding(.vertical, 5)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

            // A plain line, no card: what it opens to sits under the name,
            // its code in blocks of their own.
            if open {
                ToolDetail(tool: tool)
                    .padding(.leading, Self.indent)
                    .padding(.vertical, 4)
                    .transition(.opacity)
            }
            if !tool.resultImages.isEmpty {
                ToolResultImages(urls: tool.resultImages.map { HerdrMedia.url(for: $0.url) })
                .padding(.leading, Self.indent)
                .padding(.vertical, 4)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .sheet(isPresented: $showSubagent) {
            if let subagentPane { AgentSubagentSheet(paneID: subagentPane, tool: tool) }
        }
    }

    /// The icon's column and its gap: details line up under the name.
    private static let indent: CGFloat = 26

    @ViewBuilder private var status: some View {
        if !tool.done {
            Spinner(size: .mini)
        } else if tool.isError {
            Image(systemName: "exclamationmark.circle").foregroundStyle(Theme.Text.destructive).font(.footnote)
        } else {
            Image(systemName: "checkmark").foregroundStyle(Theme.Text.tertiary).font(.caption.weight(.semibold))
        }
    }

    private var icon: String {
        switch tool.name {
        case "Bash", "BashOutput", "eval": "terminal"
        case "Read": "doc.text"
        case "Write": "square.and.pencil"
        case "Edit", "MultiEdit", "NotebookEdit": "pencil.line"
        case "Grep", "Glob": "magnifyingglass"
        case "WebFetch", "WebSearch": "globe"
        case "Task", "Agent": "person.2"
        case "TodoWrite", "todo_write", "todowrite", "update_plan", "update_steps": "checklist"
        default: tool.name.hasPrefix("mcp__") ? "puzzlepiece.extension" : "wrench.and.screwdriver"
        }
    }
}

private struct ToolDetail: View {
    let tool: HerdrToolCall

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            switch tool.name {
            case "Bash":
                if let cmd = tool.string("command") { CodeBlockView(source: "```sh\n\(cmd)\n```") }
            case "Edit":
                EditDiff(old: tool.string("old_string") ?? "", new: tool.string("new_string") ?? "")
            case "MultiEdit":
                ForEach(Array((tool.input["edits"]?.array ?? []).enumerated()), id: \.offset) { _, e in
                    VStack(alignment: .leading, spacing: 4) {
                        if let ep = e["file_path"]?.string, !ep.isEmpty {
                            Text(ep).font(.caption.monospaced()).foregroundStyle(Theme.Text.secondary).textSelection(.enabled)
                        }
                        EditDiff(old: e["old_string"]?.string ?? "", new: e["new_string"]?.string ?? "")
                    }
                }
            case "Write":
                if let content = tool.string("content") {
                    CodeBlockView(source: "```\(((tool.string("file_path") ?? "") as NSString).pathExtension)\n\(content)\n```")
                }
            case "TodoWrite", "todo_write", "todowrite":
                TodoList(steps: AgentPlan.parse(tool.input["todos"]) ?? [])
            case "update_plan":
                TodoList(steps: AgentPlan.parse(tool.input["plan"], primaryKey: "step") ?? [])
            case "update_steps":
                TodoList(steps: AgentPlan.parse(tool.input["steps"], primaryKey: "title") ?? [])
            case "eval":
                if let code = tool.string("code"), !code.isEmpty {
                    let rawLang = tool.string("language") ?? ""
                    let lang = rawLang == "py" ? "python" : rawLang == "js" ? "javascript" : rawLang
                    CodeBlockView(source: "```\(lang)\n\(code)\n```")
                } else if !tool.input.isEmpty {
                    CodeBlockView(source: "```json\n\(JSONValue.object(tool.input).prettyText)\n```")
                }
            default:
                if !tool.input.isEmpty { CodeBlockView(source: "```json\n\(JSONValue.object(tool.input).prettyText)\n```") }
            }
            if let path = tool.string("file_path") {
                Text(path).font(.caption.monospaced()).foregroundStyle(Theme.Text.secondary).textSelection(.enabled)
            }
            let isTodoTool = tool.name == "TodoWrite" || tool.name == "todo_write" || tool.name == "todowrite" || tool.name == "update_plan" || tool.name == "update_steps"
            if let result = tool.result, !result.isEmpty, (!isTodoTool || tool.isError) {
                let text = Text(CodeURL.linked(result, color: tool.isError ? Theme.Text.destructive : Theme.Text.secondary))
                    .font(.terminalFace(size: 12))
                    .foregroundStyle(tool.isError ? Theme.Text.destructive : Theme.Text.secondary)
                    .modifier(SelectableUnlessLinked(linked: !CodeURL.words(in: result).isEmpty))
                    .frame(maxWidth: .infinity, alignment: .leading)
                // Short output takes its own height; a ScrollView alone
                // would always take the whole 260pt and leave a gap.
                ViewThatFits(in: .vertical) {
                    text.fixedSize(horizontal: false, vertical: true)
                    ScrollView(.vertical) { text }.frame(height: 260)
                }
                .frame(maxHeight: 260)
                .fixedSize(horizontal: false, vertical: true)
                .modifier(LoopbackOpensOnComputer())
            }
        }
    }
}

/// Removed lines in red, added lines in green, trimmed to what changed.
struct EditDiff: View {
    let old: String
    let new: String

    var body: some View {
        let lines = Self.diff(old: old, new: new)
        ScrollView(.horizontal, showsIndicators: false) {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                    Text(line.prefix + line.text)
                        .font(.system(.caption, design: .monospaced))
                        .foregroundStyle(line.prefix == " " ? Theme.Text.secondary : Theme.Text.primary)
                        .padding(.horizontal, 8)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(line.prefix == "-" ? Color.red.opacity(0.08) : line.prefix == "+" ? Color.green.opacity(0.09) : .clear)
                }
            }
            .padding(.vertical, 6)
        }
        .background(Theme.Surface.code, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
    }

    struct Line { var prefix: String; var text: String }

    /// A line diff with the common head and tail kept as context.
    static func diff(old: String, new: String) -> [Line] {
        let a = old.components(separatedBy: "\n")
        let b = new.components(separatedBy: "\n")
        var head = 0
        while head < a.count, head < b.count, a[head] == b[head] { head += 1 }
        var tail = 0
        while tail < a.count - head, tail < b.count - head, a[a.count - 1 - tail] == b[b.count - 1 - tail] { tail += 1 }
        var out: [Line] = []
        out += a[max(0, head - 2)..<head].map { Line(prefix: " ", text: $0) }
        out += a[head..<(a.count - tail)].map { Line(prefix: "-", text: $0) }
        out += b[head..<(b.count - tail)].map { Line(prefix: "+", text: $0) }
        out += a[(a.count - tail)..<min(a.count, a.count - tail + 2)].map { Line(prefix: " ", text: $0) }
        return out
    }
}

private struct TodoList: View {
    let steps: [AgentPlan.Step]

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(Array(steps.enumerated()), id: \.offset) { _, step in
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Image(systemName: step.status == "completed" ? "checkmark.circle.fill" : step.status == "in_progress" ? "circle.dotted.circle" : "circle")
                        .foregroundStyle(step.status == "completed" ? AgentStatus.done.color : step.status == "in_progress" ? Theme.Text.primary : Theme.Text.secondary)
                    Text(step.text)
                        .font(.footnote)
                        .strikethrough(step.status == "completed")
                        .foregroundStyle(step.status == "completed" ? Theme.Text.secondary : Theme.Text.primary)
                }
            }
        }
    }
}

/// A small leading icon on a caption line, tight to its text.
private struct MetaIconLabelStyle: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 3) {
            configuration.icon.imageScale(.small)
            configuration.title
        }
    }
}

private extension LabelStyle where Self == MetaIconLabelStyle {
    static var metaIcon: MetaIconLabelStyle { MetaIconLabelStyle() }
}

/// A subagent's card, opened: what it was asked, then its report as the
/// message it is — rendered Markdown, not JSON and a monospaced dump.
private struct AgentJobDetail: View {
    let job: HerdrToolCall

    private var metaLine: String? {
        var parts: [String] = []
        if let agent = job.string("agent")?.trimmingCharacters(in: .whitespacesAndNewlines), !agent.isEmpty {
            parts.append(agent)
        }
        if let rawModel = job.string("model")?.trimmingCharacters(in: .whitespacesAndNewlines), !rawModel.isEmpty {
            let short = rawModel.split(separator: "/").last.map(String.init) ?? rawModel
            parts.append(short)
        }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let metaLine {
                Text(metaLine)
                    .font(.caption.monospaced())
                    .foregroundStyle(Theme.Text.secondary)
                    .lineLimit(1)
            }
            if let prompt = job.string("prompt"), !prompt.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    Text("Task").font(.caption.weight(.semibold)).foregroundStyle(Theme.Text.secondary)
                    Text(prompt)
                        .font(.subheadline)
                        .foregroundStyle(Theme.Text.secondary)
                        .lineLimit(8)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.leading, 10)
                        .overlay(alignment: .leading) {
                            Capsule().fill(Theme.Text.secondary.opacity(0.35)).frame(width: 3)
                        }
                }
            }
            if let report = job.result?.trimmingCharacters(in: .whitespacesAndNewlines), !report.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    Text("Report").font(.caption.weight(.semibold)).foregroundStyle(Theme.Text.secondary)
                    AssistantText(text: report)
                }
            }
        }
        .padding(.top, 2)
    }
}

/// Where a finished turn ends: its last reply's id, all its replies'
/// text, and how long it worked. The desktop's ux58Ends.
struct AgentTurnEnd: Equatable {
    var id: String = ""
    var text: String
    var worked: TimeInterval
    var at: Date?
    /// The turn's edit tool calls, which its changes are read from.
    var edits: [HerdrToolCall] = []
    /// The sent user message id that opened this turn (for Retry on the reply).
    var userID: String? = nil

    /// Each finished turn, keyed by its last reply. A turn starts at a
    /// message the user sent (not one queued mid-turn); while the agent
    /// works, the last turn isn't finished.
    static func ends(_ items: [HerdrChatItem], working: Bool) -> [String: AgentTurnEnd] {
        var out: [String: AgentTurnEnd] = [:]
        var start: Date?
        var texts: [String] = []
        var lastID: String?
        var lastTime: Date?
        var edits: [HerdrToolCall] = []
        var turnUserID: String?
        func close() {
            if let id = lastID, !texts.isEmpty {
                let worked = start.flatMap { s in lastTime.map { $0.timeIntervalSince(s) } } ?? 0
                out[id] = AgentTurnEnd(id: id, text: texts.joined(separator: "\n\n"), worked: max(0, worked), at: lastTime, edits: edits, userID: turnUserID)
            }
            texts = []; lastID = nil; lastTime = nil; edits = []
        }
        for item in items {
            if item.kind == .user, !item.queued {
                close()
                start = item.time
                turnUserID = item.id.hasPrefix("sending-") ? nil : item.id
                continue
            }
            if let t = item.time { lastTime = t }
            if let tool = item.tool, AgentTurnChanges.counts(tool) { edits.append(tool) }
            if item.kind == .assistant, let text = item.text, !text.isEmpty {
                texts.append(text)
                lastID = item.id
            }
        }
        if !working { close() }
        return out
    }

    /// Maps every assistant item id to the non-queued, non-sending user message
    /// id that opened its turn.
    static func turnUsers(_ items: [HerdrChatItem]) -> [String: String] {
        var out: [String: String] = [:]
        var current: String?
        for item in items {
            if item.kind == .user, !item.queued {
                current = item.id.hasPrefix("sending-") ? nil : item.id
                continue
            }
            if item.kind == .assistant, let current {
                out[item.id] = current
            }
        }
        return out
    }
}

/// The quiet line under a finished turn: how long it worked, when it
/// ended, Copy / Read Aloud / Reply / Retry for the reply, and at the end
/// what it changed.
struct AgentTurnFooter: View {
    let end: AgentTurnEnd
    @State private var copied = false
    @State private var showingChanges = false
    @Environment(AppModel.self) private var app: AppModel?
    @Environment(\.herdrQuote) private var quote
    @Environment(\.herdrPaneID) private var paneID
    @Environment(\.herdrRetry) private var retry
    private let voice = VoiceOut.shared

    var body: some View {
        let speakID = "hdc:\(end.id.isEmpty ? String(end.text.hashValue) : end.id)"
        let phase = voice.phase(of: speakID)
        HStack(spacing: 8) {
            if end.worked >= 10 {
                Label {
                    Text("Worked for \(Self.duration(end.worked))")
                } icon: {
                    Image(systemName: "waveform.path.ecg")
                }
                .labelStyle(.titleAndIcon)
                .lineLimit(1)
            }
            if let at = end.at {
                Text(at, format: .dateTime.hour().minute())
                    .lineLimit(1)
            }
            HStack(spacing: 2) {
                Button {
                    UIPasteboard.general.string = end.text
                    Haptics.impact(.light)
                    copied = true
                    Task { try? await Task.sleep(for: .seconds(1.5)); copied = false }
                } label: {
                    Image(systemName: copied ? "checkmark" : "doc.on.doc")
                        .foregroundStyle(copied ? Theme.Status.done : Theme.Text.tertiary)
                        .contentTransition(.symbolEffect(.replace))
                        .frame(width: 28, height: 28)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(copied ? "Copied" : "Copy")
                if SpeechText.hasContent(end.text) {
                    Button {
                        Haptics.selection()
                        voice.toggle(id: speakID, text: end.text, source: app?.api.map { MacVoice(backend: $0.backend) })
                    } label: {
                        ZStack {
                            switch phase {
                            case .idle: Image(systemName: "speaker.wave.2")
                            case .loading: Spinner(size: .mini)
                            case .speaking: Image(systemName: "stop.fill")
                            }
                        }
                        .foregroundStyle(phase == .idle ? Theme.Text.tertiary : Theme.accent)
                        .frame(width: 28, height: 28)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(phase == .idle ? "Read Aloud" : "Stop Reading")
                }
                if let quote, HerdrQuote.hasPlainText(end.text) {
                    Button {
                        guard let reply = HerdrQuote.replyQuote(id: end.id, text: end.text, paneID: paneID ?? "") else { return }
                        Haptics.selection()
                        quote(reply)
                    } label: {
                        Image(systemName: "arrowshape.turn.up.left")
                            .foregroundStyle(Theme.Text.tertiary)
                            .frame(width: 28, height: 28)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Reply")
                }
                if let retry, let userID = end.userID {
                    Button {
                        Haptics.impact(.light)
                        retry(userID)
                    } label: {
                        Image(systemName: "arrow.clockwise")
                            .foregroundStyle(Theme.Text.tertiary)
                            .frame(width: 28, height: 28)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Retry")
                }
            }
            if !end.edits.isEmpty {
                let changes = AgentTurnChanges.of(end.edits)
                if !changes.isEmpty {
                    Spacer(minLength: 4)
                    AgentTurnChangesButton(changes: changes, showing: $showingChanges)
                }
            }
        }
        .font(.caption)
        .foregroundStyle(Theme.Text.tertiary)
        .padding(.top, -6)
        .sheet(isPresented: $showingChanges) { AgentTurnChangesSheet(changes: AgentTurnChanges.of(end.edits)) }
    }

    static func duration(_ t: TimeInterval) -> String {
        let s = Int(t.rounded())
        if s >= 3600 { return "\(s / 3600)h \(String(format: "%02d", s / 60 % 60))m" }
        if s >= 60 { return "\(s / 60)m \(String(format: "%02d", s % 60))s" }
        return "\(s)s"
    }
}

/// The agent's plan/todo list as it last wrote it across Claude Code (`TodoWrite`),
/// Codex (`update_plan`), Agy (`update_steps`), OpenCode (`todowrite`), Grok (`todo_write`),
/// and omp (`todo` -> `TodoWrite`).
struct AgentPlan: Equatable, Sendable {
    struct Step: Equatable, Sendable {
        var text: String
        var status: String
        var activeForm: String? = nil
    }

    var steps: [Step]
    var done: Int { steps.filter { $0.status == "completed" }.count }
    var current: Step? { steps.first { $0.status == "in_progress" } }
    var nextStep: Step? { current ?? steps.first { $0.status != "completed" } }
    var allDone: Bool { !steps.isEmpty && done == steps.count }
    var signature: String {
        steps.map { "\($0.status)\u{1E}\($0.text)\u{1E}\($0.activeForm ?? "")" }.joined(separator: "\u{1F}")
    }

    static func normalizeStatus(_ raw: String?) -> String {
        switch (raw ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
        case "completed", "done": return "completed"
        case "in_progress", "in-progress": return "in_progress"
        default: return "pending"
        }
    }

    static func parse(_ json: JSONValue?, primaryKey: String = "content") -> [Step]? {
        guard let arr = json?.array else { return nil }
        return arr.compactMap { raw in
            let str: (String) -> String = { key in
                (raw[key]?.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            }
            let text = [primaryKey, "content", "step", "title"].lazy.map(str).first { !$0.isEmpty } ?? ""
            guard !text.isEmpty else { return nil }
            let af = str("activeForm")
            return Step(text: text, status: normalizeStatus(raw["status"]?.string), activeForm: af.isEmpty ? nil : af)
        }
    }

    static func fromTodos(_ steps: [Step]) -> AgentPlan? {
        steps.isEmpty ? nil : AgentPlan(steps: steps)
    }

    static func extract(in items: some BidirectionalCollection<HerdrChatItem>) -> (found: Bool, steps: [Step]) {
        for item in items.reversed() {
            guard let tool = item.tool, !tool.isError else { continue }
            let parsed: [Step]?
            switch tool.name {
            case "TodoWrite", "todo_write", "todowrite":
                parsed = parse(tool.input["todos"], primaryKey: "content")
            case "update_plan":
                parsed = parse(tool.input["plan"], primaryKey: "step")
            case "update_steps":
                parsed = parse(tool.input["steps"], primaryKey: "title")
            default:
                parsed = nil
            }
            guard let steps = parsed else { continue }
            if steps.isEmpty && !tool.done { continue }
            return (true, steps)
        }
        return (false, [])
    }

    static func latest(in items: some BidirectionalCollection<HerdrChatItem>) -> AgentPlan? {
        let result = extract(in: items)
        return result.found ? fromTodos(result.steps) : nil
    }
}

/// The plan's progress beside the working bar; a tap unfolds the steps.
struct AgentPlanPill: View {
    let plan: AgentPlan
    @Binding var expanded: Bool

    var body: some View {
        Button {
            Haptics.selection()
            withAnimation(Motion.settle) { expanded.toggle() }
        } label: {
            HStack(spacing: 5) {
                Image(systemName: "checklist")
                    .font(.footnote.weight(.semibold))
                Text("\(plan.done)/\(plan.steps.count)")
                    .font(.footnote.weight(.semibold).monospacedDigit())
                    .contentTransition(.numericText())
            }
            .foregroundStyle(Theme.Text.primary)
            .padding(.horizontal, 12)
            .frame(height: 44)
            .floatingChrome(Capsule(), interactive: false)
            .contentShape(Capsule())
        }
        .buttonStyle(.pressable)
        .accessibilityLabel("Plan, \(plan.done) of \(plan.steps.count) done")
    }
}

/// Reusable bounded checklist rows for `AgentPlanCard` and `AgentTodoBar`.
private struct AgentPlanStepsList: View {
    let plan: AgentPlan
    let working: Bool
    let maxHeight: CGFloat

    private var rows: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(plan.steps.enumerated()), id: \.offset) { _, step in
                let isDone = step.status == "completed"
                let isActive = step.status == "in_progress"
                let label = (isActive && working && !(step.activeForm ?? "").isEmpty) ? (step.activeForm ?? step.text) : step.text
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    if isActive && working {
                        SpinnerMark()
                            .font(.footnote)
                    } else {
                        Image(systemName: isDone ? "checkmark.circle.fill" : isActive ? "circle.dotted.circle" : "circle")
                            .font(.footnote)
                            .foregroundStyle(isDone ? AgentStatus.done.color : isActive ? Theme.Text.primary : Theme.Text.tertiary)
                    }
                    Text(label)
                        .font(.footnote.weight(isActive ? .semibold : .regular))
                        .strikethrough(isDone)
                        .foregroundStyle(isDone ? Theme.Text.secondary : Theme.Text.primary)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 0)
                }
            }
        }
    }

    var body: some View {
        ViewThatFits(in: .vertical) {
            rows
            ScrollView(.vertical, showsIndicators: true) {
                rows
            }
            .frame(maxHeight: maxHeight)
        }
    }
}

/// The plan's steps, unfolded from its pill.
struct AgentPlanCard: View {
    let plan: AgentPlan
    var working: Bool = false

    var body: some View {
        AgentPlanStepsList(plan: plan, working: working, maxHeight: 240)
            .padding(14)
            .floatingChrome(RoundedRectangle(cornerRadius: 22, style: .continuous), interactive: false)
    }
}

/// Global collapsible todo bar pinned in the Herdr chat bottom band.
struct AgentTodoBar: View {
    let plan: AgentPlan
    let working: Bool
    @Binding var expanded: Bool
    var onDismiss: () -> Void

    private var headerText: String {
        if plan.allDone { return String(localized: "All tasks completed") }
        if expanded { return String(localized: "Tasks") }
        if working, let cur = plan.current, let af = cur.activeForm, !af.isEmpty { return af }
        return plan.nextStep?.text ?? String(localized: "Tasks")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 6) {
                Button {
                    Haptics.selection()
                    withAnimation(Motion.settle) { expanded.toggle() }
                } label: {
                    HStack(spacing: 8) {
                        if plan.allDone {
                            Image(systemName: "checkmark.circle.fill")
                                .font(.footnote.weight(.semibold))
                                .foregroundStyle(AgentStatus.done.color)
                        } else if !expanded && working && plan.current != nil {
                            ProgressView()
                                .controlSize(.mini)
                        } else {
                            Image(systemName: "checklist")
                                .font(.footnote.weight(.semibold))
                                .foregroundStyle(Theme.Text.secondary)
                        }
                        Text(headerText)
                            .font(.footnote.weight(plan.allDone ? .regular : .medium))
                            .foregroundStyle(plan.allDone ? Theme.Text.secondary : Theme.Text.primary)
                            .lineLimit(1)
                            .truncationMode(.tail)
                        Spacer(minLength: 4)
                        Text("\(plan.done)/\(plan.steps.count)")
                            .font(.caption.weight(.semibold).monospacedDigit())
                            .foregroundStyle(plan.allDone ? AgentStatus.done.color : Theme.Text.secondary)
                            .padding(.horizontal, 7)
                            .padding(.vertical, 2)
                            .background(
                                (plan.allDone ? AgentStatus.done.color.opacity(0.14) : Theme.Text.secondary.opacity(0.12)),
                                in: Capsule()
                            )
                            .contentTransition(.numericText())
                        Image(systemName: "chevron.down")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(Theme.Text.secondary)
                            .rotationEffect(.degrees(expanded ? 180 : 0))
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Tasks, \(plan.done) of \(plan.steps.count) done")

                Button(action: onDismiss) {
                    Image(systemName: "xmark")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(Theme.Text.tertiary)
                        .frame(width: 24, height: 24)
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Hide task list")
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 9)

            if expanded {
                Divider()
                    .opacity(0.5)
                AgentPlanStepsList(plan: plan, working: working, maxHeight: 220)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 10)
                    .transition(.opacity)
            }
        }
        .floatingChrome(RoundedRectangle(cornerRadius: 18, style: .continuous), interactive: false)
    }
}

/// What the agent printed instead of a reply, drawn as Biny's own chats
/// draw a failed reply.
struct AgentFailureRow: View {
    let failure: ScreenFailure
    @State private var expanded = false
    @State private var copied = false

    private var split: ErrorDisclosure.Split {
        ErrorDisclosure.split(failure.message)
    }

    private var rawCopy: String {
        let base = split.detail ?? failure.message
        if let id = failure.errorID { return "\(base)\nError ID: \(id)" }
        return base
    }

    var body: some View {
        let s = split
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: "exclamationmark.circle").foregroundStyle(Theme.Text.destructive)
            VStack(alignment: .leading, spacing: 4) {
                Text(s.headline).font(.subheadline).foregroundStyle(.secondary)
                if let id = failure.errorID {
                    Text("Error ID: \(id)").font(.caption.monospaced()).foregroundStyle(Theme.Text.tertiary)
                }
                if let detail = s.detail {
                    HStack(spacing: 12) {
                        Button {
                            withAnimation(Motion.snappy) { expanded.toggle() }
                        } label: {
                            Text(expanded ? "Hide details ▾" : "Details ▸")
                                .font(.caption.weight(.medium))
                                .foregroundStyle(Theme.Text.secondary)
                        }
                        .buttonStyle(.plain)
                        if expanded {
                            Button {
                                UIPasteboard.general.string = rawCopy
                                Haptics.impact(.light)
                                copied = true
                                Task {
                                    try? await Task.sleep(for: .seconds(1.5))
                                    copied = false
                                }
                            } label: {
                                Text(copied ? "Copied" : "Copy")
                                    .font(.caption.weight(.medium))
                                    .foregroundStyle(Theme.Text.secondary)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .padding(.top, 2)
                    if expanded {
                        Text(detail)
                            .font(.caption2.monospaced())
                            .foregroundStyle(Theme.Text.secondary)
                            .padding(8)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(Theme.Text.primary.opacity(0.04), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                            .overlay(
                                RoundedRectangle(cornerRadius: 8, style: .continuous)
                                    .strokeBorder(Theme.Text.primary.opacity(0.1), lineWidth: 0.5)
                            )
                            .transition(.opacity)
                    }
                }
            }
            .textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(12)
        .background(Theme.Surface.code, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .onChange(of: failure.message) { _, _ in expanded = false; copied = false }
        .accessibilityIdentifier("agentScreenFailure")
    }
}

/// The pictures a tool call got back (a Read of a screenshot): one takes
/// the column's width, more scroll sideways at one height.
struct ToolResultImages: View {
    let urls: [String]

    var body: some View {
        if urls.count == 1, let url = urls.first {
            RemoteImage(url: url, maxHeight: 200)
                .frame(maxWidth: .infinity, alignment: .leading)
        } else {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack {
                    ForEach(urls, id: \.self) { RemoteImage(url: $0, maxHeight: 200) }
                }
            }
        }
    }
}
