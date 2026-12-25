// A bot room and a bot's own chat read like a messenger, not like an agent's
// work log: plain bubbles (the bots' on the left, yours on the right), a
// centered time where the talk picks up again, and none of the chat's work —
// no reasoning fold, no tool cards, no step lists, no activity rows.

import SwiftUI

/// Which messenger look a bot thread draws in.
enum BotIMKind: Equatable, Sendable {
    /// A bot room (a group): the other side's face and name lead each group.
    case room
    /// A bot's 1:1 chat: no face, no name.
    case dm
}

/// How a bot thread's transcript is laid out: who wrote each bubble, which
/// bubbles group together, where a time goes. Kept pure so the rules can be
/// tested on their own (BotIMStreamTests); the view only draws the result.
enum BotIMLayout {
    enum Side: Equatable, Sendable {
        /// Your own message, on the right.
        case mine
        /// A bot's message, on the left.
        case theirs
    }

    /// One message's place in the transcript.
    struct Row: Equatable, Sendable {
        let messageId: String
        let kind: BotIMKind
        let side: Side
        /// The bot that wrote it: nil on your own messages, and on a bot's
        /// message the Mac sent without an author.
        var author: BotAuthorMeta?
        /// The first bubble of its group, which carries the face and name.
        var groupHead: Bool
        /// The last bubble of its group, whose tail corner is the tight one.
        var groupTail: Bool
        /// Space above the bubble: 4 inside a group, 16 between groups.
        var gap: CGFloat
        /// "15:49" when the talk picks up after a pause or on a new day.
        var stamp: String?
    }

    /// Bubbles of one group sit closer than bubbles of different groups.
    static let inGroupGap: CGFloat = 4
    static let betweenGroupsGap: CGFloat = 16
    /// A pause this long — or a new day — opens a new time stamp.
    static let stampGap: TimeInterval = 5 * 60
    /// Messages from one sender this close together are one group.
    static let groupWindow: TimeInterval = 2 * 60

    /// The rows a bot thread draws, in order. Messages with nothing to say
    /// (a turn of only thinking and tool calls, folded context, a silent
    /// reply) are left out, so they neither split a group nor hold a time.
    static func rows(for messages: [ChatMessage], kind: BotIMKind) -> [Row] {
        var out: [Row] = []
        var prev: (message: ChatMessage, sender: String)?
        for m in messages where draws(m) {
            let side: Side = m.role == .user ? .mine : .theirs
            let author: BotAuthorMeta? = side == .mine ? nil : BotAuthorMeta(m.metadata.raw["botAuthor"])
            // Who is talking: you, or the bot that wrote this turn. Two bots
            // in a room are two senders, so their bubbles never group.
            let sender: String
            if side == .mine {
                sender = "you"
            } else if let author {
                sender = "bot:" + (author.botId.isEmpty ? author.name : author.botId)
            } else {
                sender = "bot:"
            }
            var stamp: String?
            var gap = betweenGroupsGap
            if let prev {
                let delta = m.createdAt.timeIntervalSince(prev.message.createdAt)
                let broke = delta > stampGap || !Calendar.current.isDate(prev.message.createdAt, inSameDayAs: m.createdAt)
                if broke {
                    stamp = label(m.createdAt)
                } else if abs(delta) <= groupWindow, prev.sender == sender {
                    gap = inGroupGap
                }
            } else {
                stamp = label(m.createdAt)
            }
            // A bubble that continues a group takes the tight corner off the
            // one above it: only the group's last bubble is its tail.
            if gap == inGroupGap, var last = out.last {
                last.groupTail = false
                out[out.count - 1] = last
            }
            out.append(Row(messageId: m.id, kind: kind, side: side, author: author,
                           groupHead: gap != inGroupGap, groupTail: true, gap: gap, stamp: stamp))
            prev = (m, sender)
        }
        return out
    }

    /// A message this transcript draws: not the model's own context (a
    /// compaction fold), not a machine notice, not a silent reply, and with
    /// something in it — words, a picture or a file. A turn of only breaking
    /// work and tool calls has none.
    static func draws(_ m: ChatMessage) -> Bool {
        guard m.role != .system else { return false }
        if m.metadata.isCompactionSummary || m.metadata.isCompactionIndicator { return false }
        if m.isHiddenRepeat || m.isSilentReply { return false }
        if m.role == .user, m.metadata.raw["personalNudge"]?.bool == true { return false }
        // Startup recovery's envelope (RecoveryMessage.swift) is the model's,
        // not something the user said: the "[System: The app was restarted…"
        // text drew as the user's own bubble in a bot DM (yetone, 12-22).
        if m.isRecoveryInjected { return false }
        // A reply that only ran `biny herdr new|send|card` still draws, as
        // the chat's card (yetone, 12-22).
        return m.imHasContent || !m.imHerdrChats.isEmpty
    }

    /// A room's face and the gap after it.
    static let face: CGFloat = 24
    static let faceGap: CGFloat = 8
    /// What stays clear beside a bot's bubble, and beside your own: the main
    /// conversation's (PersonalBubble, UserRow).
    static let clearTheirs: CGFloat = 40
    static let clearMine: CGFloat = 48

    /// A bubble's widest in a column this wide: as wide as the main
    /// conversation's, less the face in a room. It was 72% of the column, so
    /// on a phone a short reply took a line more than the same words in the
    /// main conversation (X: @zzzjjyxx). Nil before the column is measured.
    static func maxBubble(column: CGFloat, side: Side, face hasFace: Bool) -> CGFloat? {
        guard column > 0 else { return nil }
        let clear = side == .mine ? clearMine : clearTheirs + (hasFace ? face + faceGap : 0)
        return max(0, column - clear)
    }

    /// The clock a pause is marked with, in the reader's own format.
    static func label(_ date: Date) -> String {
        date.formatted(date: .omitted, time: .shortened)
    }

    /// A bubble's corners: 14 all round, but the group's last bubble tightens
    /// its tail to 4 — on the left under the other side's bubble in a room,
    /// and on the right beside your own. A bot's 1:1 has no faces to say
    /// which side a bubble is on, so its others tighten the right corner.
    struct Corners: Equatable, Sendable {
        var topLeading: CGFloat = 14
        var bottomLeading: CGFloat = 14
        var bottomTrailing: CGFloat = 14
        var topTrailing: CGFloat = 14
    }

    static func corners(side: Side, kind: BotIMKind, groupTail: Bool) -> Corners {
        var c = Corners()
        let tight: CGFloat = 4
        guard groupTail else { return c }
        switch (side, kind) {
        case (.theirs, .room): c.bottomLeading = tight
        default: c.bottomTrailing = tight
        }
        return c
    }

    /// Whether a bot's words are written in Markdown — a table, code, a
    /// link, bold, strikethrough, a heading, a list, a quote or an HTML tag
    /// — and so draw as the chat draws a reply rather than as typed. Before,
    /// a bot DM's report showed its `**`, its `| a | b |` table rows, its
    /// `- ` lines and the stray `</p>` a model closed it with, all as text
    /// (X: @MindfulReturn). The desktop's rule (bots_im.go botIMMarkdownRe).
    static func readsAsMarkdown(_ text: String) -> Bool {
        let range = NSRange(text.startIndex..., in: text)
        return markdownCue.firstMatch(in: text, range: range) != nil
    }

    private static let markdownCue = try! NSRegularExpression(
        pattern: #"^\s*\|.*\|\s*$|`|\]\(|\*\*|__|~~|</?[A-Za-z][A-Za-z0-9-]*(?:\s[^<>]*)?/?>|^\s{0,3}(?:#{1,6}\s|[-*+]\s|\d+[.)]\s|>)"#,
        options: [.anchorsMatchLines])

    /// The bubble's words: mentions inline in the highlight colour, no chips
    /// and no block of their own.
    static func attributed(_ segments: [MessageText.Segment], highlight: Color) -> AttributedString {
        var out = AttributedString()
        for seg in segments {
            switch seg {
            case .text(let s):
                out += AttributedString(s)
            case .ref(let label, _):
                var run = AttributedString("@" + label)
                run.foregroundColor = highlight
                run.backgroundColor = highlight.opacity(0.14)
                run.inlinePresentationIntent = .stronglyEmphasized
                out += run
            case .skill(let name):
                var run = AttributedString(name)
                run.foregroundColor = highlight
                out += run
            }
        }
        return out
    }
}

extension ChatMessage {
    /// What a bubble in a bot room or a bot DM says: the visible words with
    /// the composer's machine blocks peeled off, and a model's literal
    /// `*[Tool: bash]*` narration dropped. Reasoning and tool calls never
    /// reach these threads.
    var imText: String {
        let raw = MessageText.stripToolPlaceholderLines(plainText)
        return MessageText.parse(raw, skills: metadata.slashSelectedSkills).plain.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Something to show in a messenger: words, a picture or a file.
    var imHasContent: Bool {
        // A voice note, or a reply read aloud, is a bubble even with no words
        // (Discord: October).
        !imText.isEmpty || parts.contains { $0.kind == .file } || metadata.voice != nil || Christmas.marked(self)
    }

    /// The herdr chats a bot's reply handed work to or pointed at: the line
    /// `biny herdr new|send|card` prints is in a tool output, which these
    /// threads never draw, so the card under the bubble is all that says
    /// which chat "this one" is — as in the chat list (yetone, 12-22: the
    /// main conversation, now Biny's DM, lost them).
    var imHerdrChats: [HerdrChatMade] {
        role == .assistant ? HerdrChatMade.find(in: parts) : []
    }
}

/// One bubble of a bot thread's transcript.
struct BotIMRow: View {
    let info: BotIMLayout.Row
    let message: ChatMessage
    @Environment(ThreadModel.self) private var thread: ThreadModel?
    @Environment(AppModel.self) private var app: AppModel?
    /// The Select Text sheet, from the long-press menu's Select Text or Quote….
    @State private var selecting = false

    /// The transcript's width, which a bubble's widest comes from. Measured in
    /// a background so it never takes part in the cell's own sizing.
    @State private var column: CGFloat = 0

    /// Bubble text: 14pt on a 1.5 line height (SF sets 14pt at about 16.7,
    /// so four points of extra leading makes 1.5).
    private static let fontSize: CGFloat = 14
    private static let lineSpacing: CGFloat = 4
    private static let padH: CGFloat = 12
    private static let padV: CGFloat = 8

    /// A room's bubble with a face, or the room for one, beside it.
    private var hasFace: Bool { info.kind == .room && info.author != nil }

    /// A bubble's widest, and how wide a picture inside it may be.
    private var maxBubble: CGFloat? {
        BotIMLayout.maxBubble(column: column - 2 * Theme.Spacing.gutter, side: info.side, face: hasFace)
    }
    private var maxContent: CGFloat? {
        maxBubble.map { max(80, $0 - 2 * Self.padH) }
    }

    private var images: [Part] { message.parts.filter { $0.kind == .file && ($0.mediaType ?? "").hasPrefix("image/") } }
    private var files: [Part] { message.parts.filter { $0.kind == .file && !($0.mediaType ?? "").hasPrefix("image/") } }
    /// The bubble's words, parsed once per look: mentions inline, machine
    /// blocks peeled off.
    private var parsed: MessageText.Parsed {
        MessageText.parse(MessageText.stripToolPlaceholderLines(message.plainText), skills: message.metadata.slashSelectedSkills)
    }

    /// The reader's own bubble is the chat's user bubble (Theme.Bubble), not
    /// the accent: in dark mode that is a near-white, and a long message
    /// glared beside the stream's dark bubbles (yetone, 2026-12-22).
    private var ink: Color { info.side == .mine ? Theme.Bubble.userText : Theme.Text.primary }
    private var fill: Color { info.side == .mine ? Theme.Bubble.user : Theme.Surface.card }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let stamp = info.stamp {
                Text(stamp)
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(Theme.Text.tertiary)
                    .frame(maxWidth: .infinity)
                    .padding(.top, 16)
                    .padding(.bottom, 8)
                    .accessibilityAddTraits(.isHeader)
            }
            HStack(alignment: .top, spacing: 0) {
                if info.side == .theirs {
                    avatarColumn
                    bubbleColumn
                    Spacer(minLength: 0)
                } else {
                    Spacer(minLength: 0)
                    bubbleColumn
                }
            }
            .padding(.top, info.stamp == nil ? info.gap : 0)
        }
        // A swipe to the left replies to the bubble, as in the chat.
        .swipeToReply(enabled: actionable && thread?.editing == nil) {
            thread?.beginReply(message, text: message.imText)
        }
        .padding(.horizontal, Theme.Spacing.gutter)
        .frame(maxWidth: .infinity)
        .background {
            GeometryReader { proxy in
                let width = proxy.size.width
                Color.clear
                    .onAppear { column = width }
                    .onChange(of: width) { _, w in column = w }
            }
        }
        .sheet(isPresented: $selecting) {
            let text = message.imText
            SelectTextSheet(text: text, onQuote: actionable ? { (s: QuotedSelection) -> Void in
                thread?.beginQuote(message, text: s.text, shown: SelectableText.styled(text).string, at: s.range)
            } : nil)
        }
    }

    /// A bubble that can be answered: in a thread, and already on the Mac.
    private var actionable: Bool { thread != nil && !message.isOptimistic }

    /// The bubble's long press: when it was sent, the emoji row, Reply and
    /// Quote…, then Copy, Select Text and Share. Before, it held Copy alone.
    @ViewBuilder
    private var menu: some View {
        if !message.isOptimistic { Text(ReplyTime.label(message.createdAt)) }
        if let thread, actionable {
            ReactionPalette(message: message, thread: thread)
            ReplyMenuItem(thread: thread, message: message, text: message.imText)
            if !message.imText.isEmpty { QuoteMenuItem { selecting = true } }
            Divider()
        }
        MessageMenu(text: message.imText) { selecting = true }
    }

    /// Who wrote the message a reply quotes: nobody named for your own
    /// words (the bar marks the quote), else the bot that wrote it — its
    /// author, or the bot whose 1:1 this is.
    private func quoteName(_ reply: ReplyTo) -> String? {
        guard reply.role != .user else { return nil }
        if let original = thread?.messages.first(where: { $0.id == reply.messageId }),
           let author = BotAuthorMeta(original.metadata.raw["botAuthor"]), !author.name.isEmpty {
            return author.name
        }
        if let id = thread?.threadId, let bot = app?.bots.bots.first(where: { $0.dmThreadId == id }) {
            return bot.name
        }
        return "Biny"
    }

    /// The room's face beside the group's first bubble, and a gap the width
    /// of it beside the rest, so the group's bubbles line up.
    @ViewBuilder
    private var avatarColumn: some View {
        if hasFace {
            SwiftUI.Group {
                if info.groupHead, let author = info.author {
                    BotAvatarCircle(avatar: author.avatar, fallback: author.slug.isEmpty ? author.name : author.slug,
                                    colorHex: author.color, size: BotIMLayout.face)
                } else {
                    Color.clear.frame(width: BotIMLayout.face, height: 1)
                }
            }
            .padding(.trailing, BotIMLayout.faceGap)
        }
    }

    @ViewBuilder
    private var bubbleColumn: some View {
        VStack(alignment: info.side == .mine ? .trailing : .leading, spacing: 3) {
            if info.kind == .room, info.groupHead, let author = info.author, !author.name.isEmpty {
                Text(author.name)
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(Theme.Text.secondary)
                    .lineLimit(1)
            }
            if message.imHasContent {
                bubble
                    .contentShape(.contextMenuPreview, shape)
                    .contextMenu { menu }
            }
            // The herdr chats the reply handed work to, at the bubble's
            // width (the card keeps 40pt clear at its trailing edge).
            ForEach(message.imHerdrChats) { chat in
                PersonalHerdrCard(made: chat)
                    .frame(width: maxBubble.map { $0 + 40 })
                    .padding(.top, 3)
            }
            // The emoji put on it, under the bubble; a tap takes one off.
            ReactionChips(message: message, alignment: info.side == .mine ? .trailing : .leading)
                .fixedSize()
                .padding(.top, 2)
        }
    }

    private var bubble: some View {
        // Words start at the left in either bubble, under a reply's quote too.
        VStack(alignment: .leading, spacing: 6) {
            if let reply = message.metadata.replyTo {
                BotIMQuote(reply: reply, mine: info.side == .mine, name: quoteName(reply))
                    .frame(maxWidth: maxContent, alignment: .leading)
            }
            if let voice = message.metadata.voice {
                VoiceCapsule(voice: voice,
                             tint: info.side == .mine ? ink : .primary,
                             onTint: info.side == .mine ? fill : Color(uiColor: .systemBackground))
            }
            ForEach(images) { part in
                RemoteImage(url: part.url ?? "", maxHeight: 260)
                    .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                    .frame(maxWidth: maxContent, alignment: info.side == .mine ? .trailing : .leading)
            }
            ForEach(files) { part in
                ChatFilePart(part: part)
                    .frame(maxWidth: maxContent, alignment: info.side == .mine ? .trailing : .leading)
            }
            // A greeting at Christmas hangs a stocking (Christmas.swift).
            if Christmas.marked(message) { ChristmasStocking() }
            if info.side == .theirs, BotIMLayout.readsAsMarkdown(message.imText) {
                // A bot's reply in Markdown reads as the chat reads it: bold,
                // tables and lists drawn, its HTML dropped, at the bubble's
                // 14pt (.xSmall is the 14pt body, TextSize.swift).
                MarkdownText(text: message.imText)
                    .environment(\.dynamicTypeSize, .xSmall)
                    .frame(maxWidth: maxContent, alignment: .leading)
            } else if !parsed.plain.isEmpty {
                Text(BotIMLayout.attributed(parsed.segments, highlight: Theme.accent))
                    .font(.system(size: Self.fontSize))
                    .foregroundStyle(ink)
                    .lineSpacing(Self.lineSpacing)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                    // The chat's water passes here too, as through its Markdown.
                    .sendRippleLeaf()
            }
        }
        .padding(.horizontal, Self.padH)
        .padding(.vertical, Self.padV)
        .background(fill, in: shape)
        .frame(maxWidth: maxBubble, alignment: info.side == .mine ? .trailing : .leading)
    }

    private var shape: UnevenRoundedRectangle {
        let c = BotIMLayout.corners(side: info.side, kind: info.kind, groupTail: info.groupTail)
        return UnevenRoundedRectangle(topLeadingRadius: c.topLeading, bottomLeadingRadius: c.bottomLeading,
                                      bottomTrailingRadius: c.bottomTrailing, topTrailingRadius: c.topTrailing,
                                      style: .continuous)
    }
}

/// The message a reply answers, at the top of the reply's bubble: a bar,
/// who wrote it and two lines of it. A tap scrolls to the original and
/// flashes it; once it is gone from the list it is just a quote.
private struct BotIMQuote: View {
    let reply: ReplyTo
    let mine: Bool
    let name: String?
    @Environment(ThreadModel.self) private var thread: ThreadModel?

    var body: some View {
        let listed = thread?.isListed(reply.messageId) ?? false
        let ink = Theme.accent
        Button {
            Haptics.selection()
            thread?.jump(to: reply.messageId)
        } label: {
            HStack(spacing: 8) {
                Capsule().fill(ink.opacity(0.7)).frame(width: 3)
                VStack(alignment: .leading, spacing: 1) {
                    if let name {
                        Text(name).font(.caption.weight(.semibold)).foregroundStyle(ink).lineLimit(1)
                    }
                    Text(reply.excerpt.isEmpty ? String(localized: "Attachment") : reply.excerpt)
                        .font(.caption)
                        .foregroundStyle(Theme.Text.secondary)
                        .lineLimit(2)
                        .multilineTextAlignment(.leading)
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            .padding(.vertical, 5)
            .padding(.leading, 6)
            .padding(.trailing, 10)
            .background(Theme.Text.primary.opacity(0.06),
                        in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            .opacity(listed ? 1 : 0.75)
        }
        .buttonStyle(.plain)
        .disabled(!listed)
        .accessibilityLabel("Reply to \(name ?? String(localized: "your message")): \(reply.excerpt)")
        .accessibilityHint(listed ? "Shows the original message" : "")
    }
}

/// A bot is answering: three dots in a bubble on the left, as a messenger
/// shows it. The capsule over the composer already says who and how long.
struct BotIMTypingBubble: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        HStack(spacing: 4) {
            ForEach(0..<3, id: \.self) { i in
                // Each a beat behind the one before it.
                BreathingDot(color: Theme.Text.secondary.opacity(reduceMotion ? 0.3 : 1), size: 6, breathing: !reduceMotion,
                             low: 0.3, period: 0.6, phase: 0.6 - Double(i) * 0.15)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .background(Theme.Surface.card, in: Capsule())
        .padding(.horizontal, Theme.Spacing.gutter)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Thinking")
    }
}
