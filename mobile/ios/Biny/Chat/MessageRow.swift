import SwiftUI

/// Equatable so a re-render of the chat (every streamed delta, every
/// scroll-driven state change) skips rows whose message did not change: the
/// fields are value types whose copies compare by identity first, so the
/// check is cheap next to rebuilding a row of markdown, tool lines and menus.
struct MessageRow: View, Equatable {
    let message: ChatMessage
    let isLast: Bool
    let generating: Bool
    /// The personal look's centered time above this message.
    var stamped = false
    /// The pats on her face that came just before this message (PersonalPats).
    var pats: [Date] = []
    /// A user message's turn: the activity segments of the replies to it,
    /// which its fold-all button folds or opens (TurnFold).
    var turnFold: [TurnFold.Segment] = []
    /// A startup recovery right after another: its chip is already drawn.
    var recoveryRepeat = false
    /// A compaction in the middle of this reply, drawn where it happened;
    /// or, on the indicator, that its reply draws it (CompactionInline).
    var compaction: ChatMessage?
    var compactionInlined = false
    /// Delivery state of a steering user message (queued / delivered / dropped).
    var steerState: SteeringDeliveryState? = nil

    var body: some View {
        if message.isSilentReply(streaming: isLast && generating && !message.isPostedWhole) || message.isHiddenRepeat {
            // A reply of just "（无输出）" says nothing (a background run's
            // notice, or a turn the model answered with only that; held back
            // while it streams, so it never shows and then vanishes), and a
            // reply the Mac marked as restating the one before it says it
            // twice: show nothing.
            EmptyView()
        } else if stamped || !pats.isEmpty {
            // A pat long before the message goes above its time, one just
            // before it (the check-in it started) under it.
            let early = pats.filter { message.createdAt.timeIntervalSince($0) > 30 * 60 }
            VStack(spacing: Theme.Spacing.messageGap) {
                ForEach(early, id: \.self) { _ in PersonalPatLine() }
                if stamped { PersonalStamp(date: message.createdAt) }
                ForEach(pats.dropFirst(early.count), id: \.self) { _ in PersonalPatLine() }
                row
            }
        } else {
            row
        }
    }

    @ViewBuilder
    private var row: some View {
        if message.metadata.isCompactionSummary {
            // Model-facing context; the indicator row is the reader's view of it.
            EmptyView()
        } else if message.role == .user, message.metadata.raw["personalNudge"]?.bool == true {
            // The Mac reminding Biny to keep a promise: not something the user said.
            EmptyView()
        } else if message.isRecoveryInjected {
            // Startup recovery's envelope (RecoveryMessage.swift): a chip, never the text.
            if recoveryRepeat { EmptyView() } else { RecoveryRow() }
        } else if message.metadata.isCompactionIndicator {
            if compactionInlined { EmptyView() } else { CompactionRow(message: message) }
        } else {
            switch message.role {
            case .user: UserRow(message: message, generating: generating, turnFold: turnFold, steerState: steerState)
            // A message the Mac posts whole (a side reply sent while she is
            case .assistant: AssistantRow(message: message, streaming: isLast && generating && !message.isPostedWhole, generating: generating, compaction: compaction)
            case .system: EmptyView()
            }
        }
    }
}

extension ChatMessage {
    /// The files and pages a reply hands over (`metadata.endResources`:
    /// `biny send file` from a chat, a turn's deliverables), shown as cards
    /// under it, as on the desktop (ChatMessageEndResources.tsx).
    var endResources: [EndResource] {
        guard role == .assistant else { return [] }
        var seen = Set<String>()
        return (metadata.raw["endResources"]?.array ?? []).compactMap(EndResource.init).filter { seen.insert($0.id).inserted }
    }

    /// Draws nothing in the personal conversation, so takes no time stamp
    /// and doesn't move the clock the next stamp is read from: the Mac's
    /// reminders to her, and a reply with no words, steps or files in it.
    var isBlankInPersonalChat: Bool {
        switch role {
        case .system: return true
        case .user: return metadata.raw["personalNudge"]?.bool == true
        case .assistant:
            return parts.allSatisfy { $0.kind == .stepStart || ($0.kind == .text && $0.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty) }
                && endResources.isEmpty && metadata.voice == nil && metadata.raw["personal"] == nil && metadata.reactions.isEmpty
        }
    }

    /// Posted in one piece by the personal agent, not streamed by a turn.
    var isPostedWhole: Bool { role == .assistant && metadata.raw["personal"] != nil }

    /// A reply the Mac marked as restating the one before it
    /// (metadata.personalDuplicateOf). Mirrors `isHiddenDuplicateReply` in
    /// shared/lib/duplicateReply.ts.
    var isHiddenRepeat: Bool {
        role == .assistant && !(metadata.raw["personalDuplicateOf"]?.string ?? "").isEmpty
    }

    /// A notice the Mac posted that says only "(no output)" in some wording
    /// (older Macs posted "（无输出）" when a background run had nothing to
    /// say). Mirrors `isNoOutputNotice` in shared/lib/noOutputReply.ts.
    var isNoOutputNotice: Bool {
        guard isPostedWhole, !parts.isEmpty, parts.allSatisfy({ $0.kind == .text }) else { return false }
        return Self.isNoOutputSentinel(parts.map(\.text).joined(separator: "\n"))
    }

    /// A reply that says nothing but the no-output sentinel, finished:
    /// a posted notice, or a turn the model answered with only "（无输出）"
    /// (it does, after a system note such as a background task finishing).
    /// A tool call, a file, an image or handed-over files make it a real
    /// reply. Mirrors `isSilentReply` in shared/lib/noOutputReply.ts.
    var isSilentReply: Bool { isSilentReply(streaming: false) }

    /// `streaming`: still being written. Then it is held back while its
    /// words may still become the sentinel, so it never shows and vanishes.
    func isSilentReply(streaming: Bool) -> Bool {
        guard role == .assistant, !parts.isEmpty else { return false }
        if isNoOutputNotice { return true }
        guard parts.allSatisfy({ $0.kind == .text || $0.kind == .stepStart || $0.kind == .reasoning }), endResources.isEmpty else { return false }
        // The sentinel is a few dozen characters: a longer reply is not it,
        // and is not joined and trimmed whole on every streamed flush.
        let size = parts.reduce(0) { $1.kind == .text ? $0 + $1.text.utf8.count : $0 }
        guard size <= Self.sentinelMaxBytes else { return false }
        let text = parts.filter { $0.kind == .text }.map(\.text).joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return false }
        return streaming ? Self.couldBecomeNoOutputSentinel(text) : Self.isWholeNoOutputSentinel(text)
    }

    private static func matches(_ s: String, _ re: NSRegularExpression) -> Bool {
        re.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) != nil
    }
    private static let bareRe = try! NSRegularExpression(
        pattern: #"^[\s"'`*_“”「」『』]*"# + noOutputWords + #"[\s"'`*_“”「」『』。.]*$"#,
        options: [.caseInsensitive]
    )
    // Ending in the bracketed sentinel is the model's verdict of silence, even after narration.
    private static let tailRe = try! NSRegularExpression(
        pattern: #"[(（]\s*"# + noOutputWords + #"\s*[)）][\s"'`*_“”「」『』。.]*$"#,
        options: [.caseInsensitive]
    )
    // Nothing but the bracket, with a stray token the model let slip inside it ("(no output京)").
    private static let strayRe = try! NSRegularExpression(
        pattern: #"^[\s"'`*_“”「」『』]*[(（]\s*"# + noOutputWords + #"[^()（）\n]{0,16}[)）][\s"'`*_“”「」『』。.]*$"#,
        options: [.caseInsensitive]
    )
    private static let leadWrapRe = try! NSRegularExpression(pattern: #"^[\s"'`*_“”「」『』]*"#)
    private static let leadWsRe = try! NSRegularExpression(pattern: #"^\s+"#)
    private static let bracketRestRe = try! NSRegularExpression(pattern: #"^[^()（）\n]{0,16}(?:[)）][\s"'`*_“”「」『』。.]*)?$"#)
    private static let plainRestRe = try! NSRegularExpression(pattern: #"^[\s"'`*_“”「」『』。.]*$"#)

    static func isNoOutputSentinel(_ raw: String) -> Bool {
        let t = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty else { return false }
        return isWholeNoOutputSentinel(t) || matches(t, tailRe)
    }

    /// The sentinel and nothing else, no narration before it.
    static func isWholeNoOutputSentinel(_ raw: String) -> Bool {
        let t = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty else { return false }
        return matches(t, bareRe) || matches(t, strayRe)
    }

    /// Words streamed so far that may still end up as the whole sentinel ("（", "(no out").
    static func couldBecomeNoOutputSentinel(_ raw: String) -> Bool {
        guard !raw.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return false }
        var t = leadWrapRe.stringByReplacingMatches(in: raw, range: NSRange(raw.startIndex..., in: raw), withTemplate: "")
        let bracketed = t.hasPrefix("(") || t.hasPrefix("（")
        if bracketed {
            let after = String(t.dropFirst())
            t = leadWsRe.stringByReplacingMatches(in: after, range: NSRange(after.startIndex..., in: after), withTemplate: "")
        }
        let lower = t.lowercased()
        if lower.isEmpty { return true }
        for w in noOutputWordList {
            if w.hasPrefix(lower) { return true }
            guard lower.hasPrefix(w) else { continue }
            let rest = String(lower.dropFirst(w.count))
            if matches(rest, bracketed ? bracketRestRe : plainRestRe) { return true }
        }
        return false
    }

    /// Room for the sentinel with its wrapping and stray padding.
    private static let sentinelMaxBytes = 1024

    private static let noOutputWordList = ["no output", "nothing to report", "无输出", "無輸出", "没有输出", "沒有輸出", "无内容", "出力なし"]
    private static let noOutputWords = "(?:no output|nothing to report|无输出|無輸出|没有输出|沒有輸出|无内容|出力なし)"
}

/// Where the conversation was folded: a quiet seam across the thread,
/// the summary on tap. Mirrors the desktop's CompactionDivider.
private struct CompactionRow: View {
    let message: ChatMessage
    @State private var showSummary = false

    private var meta: MessageMetadata { message.metadata }

    private var detail: String {
        var bits: [String] = []
        if let n = meta.compactedMessageCount, n > 0 { bits.append(n == 1 ? String(localized: "1 message") : String(localized: "\(n) messages")) }
        if let o = meta.originalTokens, let c = meta.compactedTokens, o > c {
            bits.append(String(localized: "\(Self.tokens(o - c)) saved"))
        }
        return bits.joined(separator: " · ")
    }

    var body: some View {
        HStack(spacing: 10) {
            seam
            Button {
                guard meta.compactionSummary != nil else { return }
                Haptics.selection()
                showSummary = true
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "rectangle.compress.vertical")
                        .font(.caption.weight(.medium))
                    Text("Context compacted")
                        .font(.caption.weight(.semibold))
                    if !detail.isEmpty {
                        Text(detail)
                            .font(.caption)
                            .foregroundStyle(Theme.Text.tertiary)
                            .truncationMode(.tail)
                    }
                }
                .foregroundStyle(Theme.Text.secondary)
                .lineLimit(1)
                .padding(.horizontal, 12)
                .padding(.vertical, 6)
                .background(Theme.Surface.code, in: Capsule())
                .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .disabled(meta.compactionSummary == nil)
            // Its full width when the row has it, cut short when not: held
            // at its full width (fixedSize), a capsule wider than the phone
            // (Chinese, large text) widened the whole thread, and every
            // reply after it ran off the right edge (Discord: Been).
            .layoutPriority(1)
            seam
        }
        .padding(.horizontal, Theme.Spacing.gutter)
        .sheet(isPresented: $showSummary) {
            CompactionSummarySheet(summary: meta.compactionSummary ?? "", detail: detail)
        }
    }

    private var seam: some View {
        Rectangle()
            .fill(Theme.Surface.separator)
            .frame(height: 1)
            .frame(maxWidth: .infinity)
    }

    /// 3,882,723 → "3.9M tokens"; 1,657 → "1.7K tokens".
    static func tokens(_ n: Int) -> String {
        let s: String
        switch n {
        case 1_000_000...: s = String(format: "%.1fM", Double(n) / 1_000_000).replacingOccurrences(of: ".0M", with: "M")
        case 1_000...: s = String(format: "%.1fK", Double(n) / 1_000).replacingOccurrences(of: ".0K", with: "K")
        default: s = "\(n)"
        }
        return s + " tokens"
    }
}

private struct CompactionSummarySheet: View {
    let summary: String
    let detail: String
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                MarkdownText(text: summary)
                    .padding(.horizontal, Theme.Spacing.gutter)
                    .padding(.vertical, 12)
            }
            .background(Theme.Surface.background)
            .navigationTitle("Compacted context")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") { dismiss() }
                }
                if !detail.isEmpty {
                    ToolbarItem(placement: .principal) {
                        VStack(spacing: 1) {
                            Text("Compacted context").font(.headline)
                            Text(detail).font(.caption).foregroundStyle(Theme.Text.secondary)
                        }
                    }
                }
            }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }
}

enum SteeringDeliveryState: Equatable {
    case queued
    case delivered
    case dropped

    static func resolve(message: ChatMessage, hasAssistantAfter: Bool, generating: Bool) -> SteeringDeliveryState? {
        guard message.role == .user, !message.isOptimistic,
              message.metadata.raw["steering"]?.bool == true,
              message.metadata.raw["personalBusy"]?.bool != true,
              message.metadata.raw["personalDispatch"] == nil else { return nil }
        switch message.metadata.raw["steeringState"]?.string {
        case "delivered":
            return .delivered
        case "dropped":
            return (hasAssistantAfter || generating) ? .delivered : .dropped
        case "queued":
            if hasAssistantAfter { return .delivered }
            return generating ? .queued : .dropped
        default:
            return (generating && !hasAssistantAfter) ? .queued : nil
        }
    }

    static func states(in messages: [ChatMessage], generating: Bool) -> [String: SteeringDeliveryState] {
        var out: [String: SteeringDeliveryState] = [:]
        var hasAssistantAfter = false
        for m in messages.reversed() {
            if m.role == .assistant {
                hasAssistantAfter = true
                continue
            }
            if let s = resolve(message: m, hasAssistantAfter: hasAssistantAfter, generating: generating) {
                out[m.id] = s
            }
        }
        return out
    }
}

private struct SteerDeliveryBadge: View {
    let state: SteeringDeliveryState

    var body: some View {
        HStack(spacing: 4) {
            switch state {
            case .queued:
                Circle()
                    .fill(Theme.Text.tertiary)
                    .frame(width: 5, height: 5)
                Text("Received · waiting for model")
                    .font(.caption2)
                    .foregroundStyle(Theme.Text.secondary)
            case .delivered:
                Image(systemName: "checkmark")
                    .font(.system(size: 9, weight: .semibold))
                    .foregroundStyle(Theme.Text.tertiary)
                Text("Sent to model")
                    .font(.caption2)
                    .foregroundStyle(Theme.Text.tertiary)
            case .dropped:
                Image(systemName: "exclamationmark.circle")
                    .font(.system(size: 10, weight: .medium))
                    .foregroundStyle(Theme.Personal.ochre)
                Text("Stopped · not sent to model")
                    .font(.caption2)
                    .foregroundStyle(Theme.Personal.ochre)
            }
        }
        .padding(.trailing, 4)
    }
}

private struct UserRow: View {
    let message: ChatMessage
    let generating: Bool
    let turnFold: [TurnFold.Segment]
    let steerState: SteeringDeliveryState?
    @Environment(ThreadModel.self) private var thread: ThreadModel?
    @Environment(\.personalChat) private var personal
    @State private var selecting = false
    @State private var deleting = false

    private var quotable: Bool { thread != nil && !message.isOptimistic }

    private var files: [Part] { message.parts.filter { $0.kind == .file } }

    var body: some View {
        let parsed = MessageText.parse(message.plainText, skills: message.metadata.slashSelectedSkills)
        let cite = message.metadata.voice == nil && parsed.imageEdit == nil ? message.metadata.userCite : nil
        let canSwipeReply = SwipeReplyMetrics.canReply(
            hasThread: thread != nil,
            isOptimistic: message.isOptimistic,
            isStreaming: false,
            isEditing: thread?.editing != nil,
            role: message.role,
            replyText: parsed.plain
        )
        HStack(alignment: .bottom) {
            Spacer(minLength: 48)
            VStack(alignment: .trailing, spacing: 6) {
                if cite == nil, let reply = message.metadata.replyTo {
                    ReplyQuote(reply: reply)
                }
                ForEach(files.filter { ($0.mediaType ?? "").hasPrefix("image/") }) { p in
                    RemoteImage(url: p.url ?? "", maxHeight: 220)
                }
                ForEach(files.filter { !($0.mediaType ?? "").hasPrefix("image/") }) { p in
                    ChatFilePart(part: p)
                }
                if let quote = parsed.quote {
                    QuoteCard(quote: quote)
                }
                ForEach(parsed.notes) { note in
                    NoteCard(note: note)
                }
                if let edit = parsed.imageEdit {
                    ImageEditCard(edit: edit)
                }
                if !parsed.pickedElements.isEmpty {
                    PickedElementsCard(elements: parsed.pickedElements)
                }
                if let voice = message.metadata.voice {
                    // Said, not typed: the recording, its words under it.
                    VStack(alignment: .leading, spacing: 6) {
                        VoiceCapsule(voice: voice)
                        if !parsed.plain.isEmpty {
                            MentionText(segments: parsed.segments)
                                .font(.subheadline)
                                .foregroundStyle(Theme.Personal.muted)
                                .textSelection(.enabled)
                        }
                    }
                    .padding(.leading, 8)
                    .padding(.trailing, 14)
                    .padding(.vertical, 8)
                    .personalGlass(RoundedRectangle(cornerRadius: 22, style: .continuous), .light, shadow: false)
                } else if !parsed.plain.isEmpty || cite != nil, parsed.imageEdit == nil {
                    Group {
                        // A paste of tens of thousands of characters: its
                        // head, and the rest in a sheet (LongText.swift).
                        if let head = LongText.head(parsed.plain) {
                            VStack(alignment: .leading, spacing: 8) {
                                Text(verbatim: head)
                                LongTextNote(full: parsed.plain, shown: head)
                            }
                        } else {
                            // Here and not round the bubble: only the words
                            // are made again, never the glass a send flies into.
                            MentionText(segments: parsed.segments)
                                .modifier(SelectableOnceStill(waits: parsed.plain.utf8.count < SelectionWait.pages))
                        }
                    }
                        .font(.message)
                        .foregroundStyle(Theme.Personal.ink)
                        .citeInset(cite, hasText: !parsed.plain.isEmpty)
                        .padding(.horizontal, 15)
                        .padding(.vertical, 10)
                        .personalGlass(RoundedRectangle(cornerRadius: 20, style: .continuous), .light, shadow: false)
                        // Hidden while the composer's words fly into it.
                        .sendFlightTarget(message.sendKey)
                        .sendRippleLeaf(selectable: true)
                }
                if let steerState {
                    SteerDeliveryBadge(state: steerState)
                }
                ReactionChips(message: message, alignment: .trailing)
                if (message.metadata.versionCount ?? 1) > 1 {
                    VersionPager(message: message, locked: generating)
                }
                if let thread, TurnFold.shows(turnFold) {
                    TurnFoldButton(control: TurnFold.Control(anyOpen: TurnFold.anyOpen(turnFold, choices: thread.segmentFold, defaultOpen: DevFlags.expandAll)) {
                        // All at once and without a transition: a dozen rails sliding together reads as a jolt.
                        var t = Transaction()
                        t.disablesAnimations = true
                        withTransaction(t) {
                            thread.segmentFold = TurnFold.toggled(turnFold, choices: thread.segmentFold, defaultOpen: DevFlags.expandAll)
                        }
                    })
                    .padding(.vertical, -6)
                    .padding(.trailing, 2)
                }
            }
            // Only a send that didn't go is dimmed. Every sent bubble was
            // dimmed until the Mac echoed it, and brightening then was a
            // second change a moment after the first.
            .opacity(thread?.unsentId == message.id ? 0.7 : 1)
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .swipeToReply(enabled: canSwipeReply) {
            thread?.beginReply(message, text: parsed.plain)
        }
        .padding(.horizontal, Theme.Spacing.gutter)
        .contextMenu { Deferred {
            // Biny's conversation shows no time beside each message, as in a
            // messenger: a long press says when it was sent (Discord: ian).
            if personal, !message.isOptimistic { Text(ReplyTime.label(message.createdAt)) }
            if let thread, !message.isOptimistic {
                ReactionPalette(message: message, thread: thread)
                ReplyMenuItem(thread: thread, message: message, text: parsed.plain)
                if !parsed.plain.isEmpty { QuoteMenuItem { selecting = true } }
            }
            let liveGenerating = thread?.isGenerating ?? generating
            if let thread, !message.isOptimistic {
                if !liveGenerating {
                    Button {
                        Haptics.selection()
                        thread.beginEdit(message)
                    } label: { Label("Edit", systemImage: "pencil") }
                    Button {
                        Haptics.impact(.light)
                        Task { await thread.retry(afterUserMessageId: message.id) }
                    } label: { Label("Retry", systemImage: "arrow.clockwise") }
                }
                // Branch copies the conversation up to here: a turn running
                // (in Biny's own conversation, often a routine) doesn't stop
                // it, as on desktop (Discord: Taichi94).
                BranchMenuItem(thread: thread, message: message)
                Divider()
            }
            if let thread, thread.unsentId == message.id {
                // Never reached the computer: send it again, change it, or drop it.
                Button {
                    Haptics.impact(.light)
                    Task { await thread.retryLast() }
                } label: { Label("Retry", systemImage: "arrow.clockwise") }
                Button {
                    Haptics.selection()
                    thread.editUnsent()
                } label: { Label("Edit", systemImage: "pencil") }
                Divider()
            }
            MessageMenu(text: parsed.plain) { selecting = true }
            if thread != nil, !liveGenerating, !message.isOptimistic {
                DeleteMenuItem { deleting = true }
            } else if let thread, thread.unsentId == message.id {
                DeleteMenuItem { thread.discardUnsent() }
            }
        } } preview: {
            MessagePreview(text: parsed.plain, user: true)
        }
        .sheet(isPresented: $selecting) {
            SelectTextSheet(text: parsed.plain, onQuote: quotable ? { (s: QuotedSelection) -> Void in thread?.beginQuote(message, text: s.text, shown: SelectableText.styled(parsed.plain).string, at: s.range) } : nil)
        }
        .modifier(DeleteMessageConfirm(message: message, thread: thread, isPresented: $deleting))
    }
}

/// The typed text with `@[label](biny://…)` mentions set as `@label`, and
/// each ``` fence a block of its own (UserCode.parts).
private struct MentionText: View {
    let segments: [MessageText.Segment]

    enum Piece {
        case words([MessageText.Segment])
        case fence(String)
    }

    static func pieces(_ segments: [MessageText.Segment]) -> [Piece] {
        var out: [Piece] = []
        var words: [MessageText.Segment] = []
        for seg in segments {
            guard case .text(let s) = seg else { words.append(seg); continue }
            for part in UserCode.parts(s) {
                switch part {
                case .text(let t): words.append(.text(t))
                case .fence(let code):
                    if !words.isEmpty { out.append(.words(words)) }
                    words = []
                    out.append(.fence(code))
                }
            }
        }
        if !words.isEmpty { out.append(.words(words)) }
        return out
    }

    var body: some View {
        let pieces = Self.pieces(segments)
        if pieces.contains(where: { if case .fence = $0 { true } else { false } }) {
            VStack(alignment: .leading, spacing: 8) {
                ForEach(pieces.indices, id: \.self) { i in
                    switch pieces[i] {
                    case .words(let segs): MentionWords(segments: segs)
                    case .fence(let code): UserCodeBlock(code: code)
                    }
                }
            }
        } else {
            MentionWords(segments: segments)
        }
    }
}

struct MentionWords: View {
    let segments: [MessageText.Segment]

    var body: some View {
        // One flat attributed run: a reduce of `Text + Text` nests once per
        // segment, and SwiftUI resolves that nesting recursively.
        let attributed = segments.reduce(into: AttributedString()) { acc, seg in
            switch seg {
            case .text(let s): acc += MentionTextLinks.linked(s)
            case .ref(let label, _):
                var mention = AttributedString("@" + label)
                mention.inlinePresentationIntent = .stronglyEmphasized
                acc += mention
            case .skill(let name):
                // The wand (U+FFFC) and name, so cite marks line up with skillText.
                var chip = AttributedString("\u{FFFC}\u{2009}" + name)
                chip.inlinePresentationIntent = .stronglyEmphasized
                acc += chip
            }
        }
        let skillCount = segments.reduce(0) { n, seg in
            if case .skill = seg { return n + 1 }
            return n
        }
        if skillCount > 0 && skillCount <= 60 {
            skillText
                .citeMarkable { String(attributed.characters) }
        } else {
            Text(attributed)
                .citeMarkable { String(attributed.characters) }
        }
    }

    /// A `/` skill pick (`<name>` in the text) reads as the wand and its
    /// name, as desktop's skill badge. An AttributedString can't carry an
    /// image, so consecutive text/ref runs are coalesced into one attributed
    /// run between skill chips to keep SwiftUI `Text` tree depth flat.
    private var skillText: Text {
        var runs = LocalizedStringKey.StringInterpolation(literalCapacity: 0, interpolationCount: segments.count)
        var pending = AttributedString()
        func flushPending() {
            guard !pending.characters.isEmpty else { return }
            runs.appendInterpolation(Text(pending))
            pending = AttributedString()
        }
        for seg in segments {
            switch seg {
            case .text(let s):
                pending += MentionTextLinks.linked(s)
            case .ref(let label, _):
                var mention = AttributedString("@" + label)
                mention.inlinePresentationIntent = .stronglyEmphasized
                pending += mention
            case .skill(let name):
                flushPending()
                runs.appendInterpolation(Text(Image(systemName: "wand.and.rays")).fontWeight(.semibold))
                runs.appendInterpolation(Text(verbatim: "\u{2009}" + name).fontWeight(.semibold))
            }
        }
        flushPending()
        return Text(LocalizedStringKey(stringInterpolation: runs))
    }
}

enum MentionTextLinks {
    /// The text with its web links set as links (after T3Code #36966): a
    /// URL pasted into a message is tinted and opens on a tap, as in the
    /// reply. The links are WebLinks' (Markdown/WebLinks.swift).
    /// Code in it reads as code (UserCode.swift); a link is never made
    /// inside code.
    static func linked(_ s: String) -> AttributedString {
        UserCode.runs(s).reduce(into: AttributedString()) { acc, run in
            if run.code {
                var code = AttributedString(run.text)
                code.font = .code
                code.backgroundColor = Theme.Surface.inlineCode
                acc += code
            } else {
                acc += links(run.text)
            }
        }
    }

    private static func links(_ s: String) -> AttributedString {
        var out = AttributedString(s)
        guard s.contains("://") else { return out }
        for m in WebLinks.matches(in: s) {
            guard let lo = AttributedString.Index(m.range.lowerBound, within: out),
                  let hi = AttributedString.Index(m.range.upperBound, within: out) else { continue }
            out[lo..<hi].link = m.url
        }
        return out
    }
}

/// A hidden block the composer or server put in the message (a system
/// reminder, a picked element): one quiet line, the body on tap.
private struct NoteCard: View {
    let note: MessageText.Note
    @State private var open = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                Haptics.selection()
                withAnimation(Motion.snappy) { open.toggle() }
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: note.symbol).font(.caption.weight(.medium))
                    Text(note.label).font(.caption.weight(.semibold))
                    if !open {
                        Text(note.summary).font(.caption).foregroundStyle(Theme.Text.tertiary).lineLimit(1)
                    }
                    Spacer(minLength: 4)
                    Image(systemName: "chevron.right")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(Theme.Text.tertiary)
                        .rotationEffect(.degrees(open ? 90 : 0))
                }
                .foregroundStyle(Theme.Text.secondary)
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if open {
                Divider().overlay(Theme.Surface.separator)
                ScrollView {
                    Text(note.content)
                        .font(.system(.caption, design: .monospaced))
                        .foregroundStyle(Theme.Text.secondary)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(12)
                }
                .frame(maxHeight: 260)
            }
        }
        .frame(maxWidth: .infinity)
        .background(Theme.Surface.code, in: RoundedRectangle(cornerRadius: Theme.Radius.code, style: .continuous))
        .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.code, style: .continuous))
    }
}

/// The header shared by the request cards: a tinted glyph square and a title.
private struct RequestCardHeader: View {
    let symbol: String
    let title: String

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: symbol)
                .font(.caption.weight(.semibold))
                .foregroundStyle(Theme.accent)
                .frame(width: 24, height: 24)
                .background(Theme.accent.opacity(0.12), in: RoundedRectangle(cornerRadius: 7, style: .continuous))
            Text(title)
                .font(.subheadline.weight(.medium))
                .foregroundStyle(Theme.Text.primary)
            Spacer(minLength: 0)
        }
    }
}

/// Numbered marks drawn on an image (or a diagram) and what to change at
/// each: the marks' own colours, so they read against the picture above.
private struct ImageEditCard: View {
    let edit: MessageText.ImageEdit

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            RequestCardHeader(symbol: "paintbrush.pointed", title: edit.isDiagram ? String(localized: "Edit diagram") : String(localized: "Edit image"))
            VStack(alignment: .leading, spacing: 7) {
                ForEach(edit.regions) { r in
                    HStack(alignment: .firstTextBaseline, spacing: 9) {
                        let c = Color(hex: r.colorHex) ?? Theme.accent
                        Text("\(r.index)")
                            .font(.caption2.weight(.bold))
                            .foregroundStyle(c.isLight ? Color.black.opacity(0.85) : .white)
                            .frame(width: 20, height: 20)
                            .background(c, in: Circle())
                            .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + 5 }
                        Text(r.label.isEmpty ? String(localized: "Edit this area") : r.label)
                            .font(.subheadline)
                            .foregroundStyle(Theme.Text.primary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
            if let note = edit.note {
                Divider().overlay(Theme.Surface.separator)
                Text(note)
                    .font(.caption)
                    .foregroundStyle(Theme.Text.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.Surface.code, in: RoundedRectangle(cornerRadius: Theme.Radius.code, style: .continuous))
        .textSelection(.enabled)
    }
}

/// Elements picked in the preview, each with the change asked of it.
private struct PickedElementsCard: View {
    let elements: [MessageText.PickedElement]

    var body: some View {
        let multi = elements.count > 1
        VStack(alignment: .leading, spacing: 10) {
            RequestCardHeader(symbol: "square.dashed", title: multi ? String(localized: "\(elements.count) element edits") : String(localized: "Element edit"))
            VStack(alignment: .leading, spacing: 8) {
                ForEach(elements) { el in
                    HStack(alignment: .top, spacing: 9) {
                        if multi {
                            Text("\(el.id + 1)")
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(Theme.accent)
                                .frame(width: 20, height: 20)
                                .background(Theme.accent.opacity(0.12), in: Circle())
                        }
                        if let sh = el.thumbnail, !sh.isEmpty {
                            RemoteImage(url: sh, maxHeight: 44)
                                .frame(width: 64, height: 44)
                                .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
                        }
                        VStack(alignment: .leading, spacing: 4) {
                            HStack(spacing: 6) {
                                Text(el.label)
                                    .font(.system(.caption, design: .monospaced).weight(.medium))
                                    .foregroundStyle(Theme.Text.primary)
                                    .padding(.horizontal, 5)
                                    .padding(.vertical, 2)
                                    .background(Theme.Palette.border.opacity(0.5), in: RoundedRectangle(cornerRadius: 5, style: .continuous))
                                    .lineLimit(1)
                                if let src = el.source {
                                    Text(src).font(.system(.caption2, design: .monospaced)).foregroundStyle(Theme.Text.tertiary).lineLimit(1)
                                }
                                if let b = el.box {
                                    Text(b).font(.system(.caption2, design: .monospaced)).foregroundStyle(Theme.Text.tertiary)
                                }
                            }
                            if let n = el.change, !n.isEmpty {
                                Text(n)
                                    .font(.subheadline)
                                    .foregroundStyle(Theme.Text.primary)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        }
                    }
                }
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.Surface.code, in: RoundedRectangle(cornerRadius: Theme.Radius.code, style: .continuous))
        .textSelection(.enabled)
    }
}

extension Color {
    /// `#rrggbb` (or `#rgb`); nil for anything else.
    init?(hex: String) {
        var h = hex.trimmingCharacters(in: .whitespaces)
        if h.hasPrefix("#") { h.removeFirst() }
        if h.count == 3 { h = h.map { "\($0)\($0)" }.joined() }
        guard h.count == 6, let v = UInt32(h, radix: 16) else { return nil }
        self.init(red: Double((v >> 16) & 0xff) / 255, green: Double((v >> 8) & 0xff) / 255, blue: Double(v & 0xff) / 255)
    }

    /// Whether black text reads better on it than white.
    var isLight: Bool {
        let c = UIColor(self)
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        c.getRed(&r, green: &g, blue: &b, alpha: &a)
        return 0.299 * r + 0.587 * g + 0.114 * b > 0.63
    }
}

/// Lines quoted from a file, sent ahead of the question about them.
private struct QuoteCard: View {
    let quote: MessageText.Quote

    private var lines: String {
        quote.startLine == quote.endLine ? "L\(quote.startLine)" : "L\(quote.startLine)-\(quote.endLine)"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 6) {
                Image(systemName: "text.quote").font(.caption.weight(.medium))
                Text((quote.filePath as NSString).lastPathComponent)
                    .font(.caption.weight(.semibold))
                    .lineLimit(1)
                    .truncationMode(.middle)
                Spacer(minLength: 4)
                Text(lines).font(.caption2.monospacedDigit()).foregroundStyle(Theme.Text.tertiary)
            }
            .foregroundStyle(Theme.Text.secondary)
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            Divider().overlay(Theme.Surface.separator)
            Text(quote.content)
                .font(.system(.caption, design: .monospaced))
                .foregroundStyle(Theme.Text.primary)
                .lineLimit(12)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(12)
        }
        .frame(maxWidth: .infinity)
        .background(Theme.Surface.code, in: RoundedRectangle(cornerRadius: Theme.Radius.code, style: .continuous))
    }
}

/// A document the user sent along: icon, name, and what kind of thing it is.
/// Also a file an agent sent (AgentSentFiles.swift), the icon a spinner
/// while it comes over.
struct FileChip: View {
    let name: String
    let mediaType: String
    var loading = false
    /// The line under the name; the file's kind when there's none.
    var detail: String? = nil
    var symbol: String? = nil

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: symbol ?? FileKind.of(name: name, isDirectory: false).symbol)
                .font(.body)
                .foregroundStyle(Theme.accent)
                .opacity(loading ? 0 : 1)
                .overlay { if loading { Spinner(size: .small) } }
            VStack(alignment: .leading, spacing: 1) {
                Text(name).font(.subheadline.weight(.medium)).lineLimit(1).truncationMode(.middle)
                Text(detail ?? Self.kindLabel(name: name, mediaType: mediaType)).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .frame(maxWidth: 240, alignment: .leading)
        .background(Theme.Surface.code, in: RoundedRectangle(cornerRadius: Theme.Radius.chip, style: .continuous))
    }

    static func kindLabel(name: String, mediaType: String) -> String {
        let ext = (name as NSString).pathExtension.uppercased()
        if !ext.isEmpty { return ext }
        return mediaType.split(separator: "/").last.map(String.init)?.uppercased() ?? String(localized: "File")
    }
}

/// ‹ 1/2 › under a message that has sibling versions (retries and edits).
// Stays in the layout while a turn is running (merely locked): removing it
// and putting it back would move everything around it just as the reply
// finishes, which reads as the conversation jumping under the composer.
struct VersionPager: View {
    let message: ChatMessage
    var locked = false
    @Environment(ThreadModel.self) private var thread: ThreadModel?
    @State private var busy = false

    private var index: Int { (message.metadata.versionIndex ?? 0) + 1 }
    private var count: Int { message.metadata.versionCount ?? 1 }

    var body: some View {
        HStack(spacing: 2) {
            arrow("chevron.left", enabled: index > 1, direction: "prev")
            Text("\(index)/\(count)")
                .font(.caption.monospacedDigit())
                .foregroundStyle(.secondary)
                .contentTransition(.numericText())
            arrow("chevron.right", enabled: index < count, direction: "next")
        }
        .animation(Motion.snappy, value: index)
        .opacity(locked ? 0.45 : 1)
        .animation(Motion.snappy, value: locked)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Version \(index) of \(count)")
    }

    private func arrow(_ symbol: String, enabled: Bool, direction: String) -> some View {
        Button {
            guard let thread, !busy, !locked else { return }
            Haptics.selection()
            busy = true
            Task { await thread.switchVersion(message.id, direction: direction); busy = false }
        } label: {
            Image(systemName: symbol)
                .font(.caption2.weight(.bold))
                .foregroundStyle(enabled ? Theme.Text.secondary : Theme.Text.tertiary)
                .frame(width: 28, height: 28)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!enabled || busy || locked)
    }
}

private struct AssistantRow: View {
    let message: ChatMessage
    let streaming: Bool
    let generating: Bool
    var compaction: ChatMessage?
    @Environment(ThreadModel.self) private var thread: ThreadModel?
    @State private var selecting = false
    /// The bubble a long press in the messenger look began on: Select
    /// Text, Copy and the lifted preview are its words, not every bubble
    /// of the turn (Discord: tangcuyu). Nil: the whole message.
    @State private var selectText: String?
    @State private var deleting = false
    /// Each activity segment's fold by the reader, by group id, where no
    /// thread holds it (TurnFold: the thread keeps it, so the user
    /// message's button folds them all).
    @State private var segmentFold: [String: Bool] = [:]

    /// Not the reply still being written: its id and text are not final.
    private var quotable: Bool { thread != nil && !streaming && !message.isOptimistic }

    /// Only the work so far (tool calls, thinking): no words, picture or
    /// widget. Its long press has no emoji, reply or copy (there is
    /// nothing to react to or copy), and lifts a line saying what it did
    /// instead of an empty bubble.
    private var workOnly: Bool {
        MessageText.stripToolPlaceholderLines(message.plainText).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && !message.parts.contains { $0.kind == .file || $0.widgetHTML != nil }
            && !Christmas.marked(message)
    }

    private var workSummary: String {
        let n = message.parts.filter { $0.kind == .tool }.count
        if n == 0 { return String(localized: "Thought") }
        return n == 1 ? String(localized: "1 tool used") : String(localized: "\(n) tools used")
    }

    private var notice: PersonalNotice? { PersonalNotice(message.metadata.raw["personal"]) }
    private var botAuthor: BotAuthorMeta? { BotAuthorMeta(message.metadata.raw["botAuthor"]) }
    @Environment(\.personalChat) private var personal
    @Environment(\.longReplyRows) private var continued
    @Environment(AppModel.self) private var app: AppModel?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    /// The sessions this message stands for (a dispatched job, a routed
    /// message's work thread). Read once the message is whole, like the
    /// herdr and routine cards.
    private var sessionRefs: [PersonalSessionRef] {
        streaming ? [] : PersonalSessionRef.find(notice: notice, parts: message.parts, ownThread: message.threadId)
    }

    /// Stripped visible reply text used when swiping or replying to the whole
    /// assistant message (routine replies, voice notes, non-personal turns).
    private var strippedReplyText: String {
        let raw = notice == nil ? message.plainText : PersonalNoticeBar.stripRunLink(message.plainText)
        return MessageText.stripToolPlaceholderLines(raw)
    }

    private var canSwipeRow: Bool {
        SwipeReplyMetrics.canReply(
            hasThread: thread != nil,
            isOptimistic: message.isOptimistic,
            isStreaming: streaming,
            isEditing: thread?.editing != nil,
            role: message.role,
            replyText: strippedReplyText
        )
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let botAuthor {
                BotAuthorHeader(author: botAuthor, mood: streaming ? .thinking
                    : thread?.lastError != nil && thread?.messages.last?.id == message.id ? .error : .idle)
            }
            let groups = groupedParts()
            if let notice, notice.isRoutineReply, !streaming {
                PersonalRoutineReply(notice: notice, text: message.plainText, at: message.createdAt)
                    .swipeToReply(enabled: canSwipeRow) {
                        thread?.beginReply(message, text: strippedReplyText)
                    }
            } else if personal {
                personalBody(groups)
                if let compaction { CompactionRow(message: compaction) }
            } else {
                VStack(alignment: .leading, spacing: 10) {
                    workLogBody(groups)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .swipeToReply(enabled: canSwipeRow) {
                    thread?.beginReply(message, text: strippedReplyText)
                }
            }
            // When she replied, under the reply, as the desktop shows it at
            // the end of the message's toolbar. A routine's reply carries
            // its own time. Not in the personal conversation: there, as in a
            // messenger, one centered stamp opens each run of messages
            // (PersonalStamp), and a time under every reply stacked up when
            // she sent several in a row. A long reply the list goes on with
            // in rows of its own ends under the last of them (LongReplyRow).
            if continued == nil {
                if streaming {
                    ReactionChips(message: message, alignment: .leading)
                } else {
                    LongReplyEnd(message: message, personal: personal)
                }
            }
        }
        .animation(VoiceCapsule.arrival, value: message.metadata.voice?.url)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, Theme.Spacing.gutter)
        // While this row is on screen, the runs it points at stay live.
        .task(id: sessionRefs.map(\.id)) {
            let refs = sessionRefs
            guard !refs.isEmpty, let store = app?.personalRuns else { return }
            store.appeared(runIds: refs.compactMap(\.runId), api: app?.api)
            try? await Task.sleep(for: .seconds(86_400 * 365))
            store.disappeared()
        }
        .contextMenu {
            Deferred { menu(text: nil) }
        } preview: {
            MessagePreview(text: workOnly ? workSummary : message.plainText, user: false)
        }
        .sheet(isPresented: $selecting) {
            let text = selectText ?? message.plainText
            SelectTextSheet(text: text, onQuote: quotable ? { (s: QuotedSelection) -> Void in thread?.beginQuote(message, text: s.text, shown: SelectableText.styled(text).string, at: s.range) } : nil)
        }
        .modifier(DeleteMessageConfirm(message: message, thread: thread, isPresented: $deleting))
    }

    /// The long-press menu: of the whole message (text nil), or of one of
    /// her bubbles in the messenger look, whose words Copy and Select Text
    /// then take.
    @ViewBuilder
    private func menu(text: String?) -> some View {
        let workOnly = workOnly
        if personal, quotable { Text(ReplyTime.label(message.createdAt)) }
        if let thread, !streaming, !workOnly {
            ReactionPalette(message: message, thread: thread)
        }
        if let thread, quotable, !workOnly {
            ReplyMenuItem(thread: thread, message: message, text: text ?? strippedReplyText)
            if !message.plainText.isEmpty { QuoteMenuItem { selectText = text; selecting = true } }
        }
        let liveGenerating = thread?.isGenerating ?? generating
        if let thread, !liveGenerating || quotable {
            if !liveGenerating {
                Button {
                    Haptics.impact(.light)
                    Task { await thread.retry(assistantMessageId: message.id) }
                } label: { Label("Retry", systemImage: "arrow.clockwise") }
            }
            // Not the reply being written: Branch, whatever is running.
            if quotable { BranchMenuItem(thread: thread, message: message) }
            if !workOnly { Divider() }
        }
        if !workOnly {
            MessageMenu(text: text ?? message.plainText) { selectText = text; selecting = true }
        }
        if quotable, !liveGenerating {
            if let thread, app?.settings.offers(.dedupeReplies) == true {
                Button {
                    Haptics.impact(.light)
                    Task { await thread.dedupeReplies(messageId: message.id) }
                } label: {
                    Label("Remove Duplicate Replies", systemImage: "sparkles.rectangle.stack")
                }
            }
            DeleteMenuItem { deleting = true }
        }
    }

    /// The messenger look: she texts, she doesn't show her work. Thinking
    /// and tool calls never appear; a message appears whole once she has
    /// finished it (the text before a tool call is finished when the call
    /// starts), and until the turn ends a typing bubble says she's on it.
    @ViewBuilder
    private func personalBody(_ groups: [Group]) -> some View {
        let shown = Self.withoutRepeats(Self.sent(groups, streaming: streaming))
        let answer = answerStart(groups)
        // A routine she made this turn ends the reply as a card, the last
        // bubble stretched to the same width so the two line up.
        let made = streaming ? nil : RoutineMade.find(in: message.parts)
        // So does a chat she handed coding work to in herdr.
        let chats = streaming ? [] : HerdrChatMade.find(in: message.parts)
        let lastText = made == nil && chats.isEmpty ? nil : shown.last { if case .text = $0 { return true }; return false }?.id
        // Her speaker, by the last bubble of a finished reply.
        let speakerGroup = streaming || !SpeechText.hasContent(message.plainText) ? nil
            : shown.last { switch $0 { case .text, .completion: return true; default: return false } }?.id
        // Her reply as a voice message: the capsule above her words.
        if let voice = message.metadata.voice {
            VoiceCapsule(voice: voice)
                .padding(.leading, -7)
                .modifier(PersonalBubble())
                .frame(maxWidth: .infinity, alignment: .leading)
                .swipeToReply(enabled: canSwipeRow) {
                    thread?.beginReply(message, text: strippedReplyText)
                }
                .transition(VoiceCapsule.arrivalTransition(reduceMotion: reduceMotion))
        }
        // With several bubbles, each lifts on its own long press, with its
        // own words to copy or select.
        let bubbles = shown.filter { switch $0 { case .text, .completion: return true; default: return false } }.count
        SwiftUI.Group {
            ForEach(shown, id: \.id) { g in
                SwiftUI.Group {
                    switch g {
                    case .text, .completion:
                        let words = bubbleText(g)
                        let canSwipeBubble = SwipeReplyMetrics.canReply(
                            hasThread: thread != nil,
                            isOptimistic: message.isOptimistic,
                            isStreaming: streaming,
                            isEditing: thread?.editing != nil,
                            role: message.role,
                            replyText: words
                        )
                        let bubble = groupView(g, isLast: false).modifier(PersonalBubble(
                            fill: g.id == lastText,
                            accessory: g.id == speakerGroup ? AnyView(SpeakButton(id: message.id, text: message.plainText)) : nil))
                        if bubbles > 1, !workOnly, let words {
                            bubble
                                .contextMenu { Deferred { menu(text: words) } } preview: { MessagePreview(text: words, user: false) }
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .swipeToReply(enabled: canSwipeBubble) {
                                    thread?.beginReply(message, text: words)
                                }
                        } else {
                            bubble
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .swipeToReply(enabled: canSwipeBubble) {
                                    if let words { thread?.beginReply(message, text: words) }
                                }
                        }
                    default: groupView(g, isLast: false)
                    }
                }
                .background(alignment: .top) {
                    if g.id == answer { AnswerMarker(messageId: message.id) }
                }
                .transition(.asymmetric(insertion: .scale(scale: 0.94, anchor: .bottomLeading).combined(with: .opacity), removal: .identity))
            }
        }
        .animation(Motion.snappy, value: shown.map(\.id))
        .animation(Motion.snappy, value: streaming)
        if let made {
            PersonalRoutineCard(made: made)
        }
        ForEach(chats) { chat in
            PersonalHerdrCard(made: chat)
        }
        sessionChips
        if let notice, notice.hasBar, !streaming {
            PersonalNoticeBar(notice: notice)
        }
        if (message.metadata.versionCount ?? 1) > 1 {
            VersionPager(message: message, locked: generating).padding(.leading, -8)
        }
    }

    /// The words one of her bubbles shows, as groupView draws them.
    private func bubbleText(_ g: Group) -> String? {
        switch g {
        case .text(let p):
            let text = MessageText.replyWords(notice == nil ? p.text : PersonalNoticeBar.stripRunLink(p.text))
            return text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : text
        case .completion(let p):
            guard let text = p.completionResult.map({ Christmas.words($0) }), !text.isEmpty else { return nil }
            return text
        default: return nil
        }
    }

    /// What she has sent so far. Her words once finished; what she shows or
    /// asks (images, widgets, a question); a step only when it waits on the
    /// user's OK. The last group of a streaming turn is still being written.
    static func sent(_ groups: [Group], streaming: Bool) -> [Group] {
        var out: [Group] = []
        for (i, g) in groups.enumerated() {
            let writing = streaming && i == groups.count - 1
            switch g {
            case .reasoning:
                continue
            case .tools(let ps), .activity(let ps):
                if ps.contains(where: { $0.state == "approval-requested" }) { out.append(g) }
            case .text, .completion, .widget:
                if !writing { out.append(g) }
            case .image, .file, .question:
                out.append(g)
            }
        }
        return out
    }

    /// Her bubbles without the ones that only say again what an earlier
    /// bubble of the same message said. A reply that writes, calls a tool,
    /// then restates its first paragraph ("还没做…" → tool → "我查了，确实还没
    /// 做…") showed two bubbles saying the same thing. A later bubble keeps
    /// its new paragraphs; one with nothing new is dropped.
    static func withoutRepeats(_ groups: [Group]) -> [Group] {
        var said: [String] = []
        var out: [Group] = []
        for g in groups {
            guard case .text(var p) = g else { out.append(g); continue }
            // Inside a code fence a blank line is not a paragraph break: compare it whole.
            let paragraphs = p.text.contains("```") ? [p.text] : DuplicateReply.paragraphs(p.text)
            let fresh = paragraphs.filter { para in !said.contains { DuplicateReply.isNearDuplicate($0, para) } }
            said.append(contentsOf: paragraphs)
            if fresh.isEmpty { continue }
            if fresh.count < paragraphs.count {
                p.text = fresh.joined(separator: "\n\n")
                out.append(.text(p))
            } else {
                out.append(g)
            }
        }
        return out
    }

    /// One quiet chip per session behind the message; nothing when none.
    @ViewBuilder
    private var sessionChips: some View {
        let refs = sessionRefs
        if !refs.isEmpty { SessionChipList(refs: refs) }
    }

    @ViewBuilder
    private func workLogBody(_ groups: [Group]) -> some View {
            if let voice = message.metadata.voice {
                VoiceCapsule(voice: voice, tint: .primary, onTint: Color(uiColor: .systemBackground))
                    .transition(VoiceCapsule.arrivalTransition(reduceMotion: reduceMotion))
            }
            let cut = compaction == nil ? nil : CompactionInline.cut(message)
            let groups = Self.foldedActivity(cut == nil ? groups : Self.groupedParts(message.parts, cut: cut), cut: cut)
            let answer = answerStart(groups)
            // The compaction's seam opens the first group of the kept tail.
            let seamAt = cut.flatMap { c in groups.first { $0.start >= c }?.id }
            ForEach(groups, id: \.id) { group in
                if group.id == seamAt, let compaction { CompactionRow(message: compaction) }
                // A marker, not an `.id` on the row: the row keeps its
                // identity when a later tool call moves the answer on.
                groupView(group, isLast: group.id == groups.last?.id)
                    .background(alignment: .top) {
                        if group.id == answer { AnswerMarker(messageId: message.id) }
                    }
            }
            if cut != nil, seamAt == nil, let compaction { CompactionRow(message: compaction) }
            // Thinking until something shows: a turn's first parts are often
            // ones that draw nothing (a step start, a text part with no words
            // yet), and gating on no parts at all left a blank between the
            // orb and a reply that then landed whole (Discord: fan).
            if streaming, groups.isEmpty, thread?.retryStatus == nil, thread?.compaction != .running {
                ThinkingIndicator()
            }
            // A chat Biny handed work to in herdr (or showed) ends the turn
            // as its card, here as in the personal conversation and on the
            // desktop: the line in the tool output is all that says which
            // chat "this one" is (Discord: 阿肥).
            if !streaming {
                ForEach(HerdrChatMade.find(in: message.parts)) { chat in
                    PersonalHerdrCard(made: chat)
                }
            }
            sessionChips
            if let notice, notice.hasBar, !streaming {
                PersonalNoticeBar(notice: notice)
            }
            if (message.metadata.versionCount ?? 1) > 1 {
                VersionPager(message: message, locked: generating).padding(.leading, -8)
            }
    }

    private func foldBinding(_ id: String) -> Binding<Bool?> {
        if let thread {
            let key = TurnFold.key(message.id, id)
            return Binding(get: { thread.segmentFold[key] }, set: { thread.segmentFold[key] = $0 })
        }
        return Binding(get: { segmentFold[id] }, set: { segmentFold[id] = $0 })
    }

    /// A text part's words, with the Christmas stocking where its marker is
    /// (Christmas.swift).
    @ViewBuilder
    private func stocking<V: View>(_ text: String, @ViewBuilder words: (String) -> V) -> some View {
        if let place = Christmas.place(text) {
            let said = Christmas.words(text)
            VStack(alignment: .leading, spacing: 8) {
                if place == .above { ChristmasStocking() }
                if !said.isEmpty { words(said) }
                if place == .below { ChristmasStocking() }
            }
        } else {
            words(Christmas.words(text))
        }
    }

    @ViewBuilder
    private func groupView(_ group: Group, isLast: Bool, fold: TurnFold.Control? = nil) -> some View {
        switch group {
        case .text(let p):
            // A personal-agent notice links its run with a mention; the bar
            // below the text opens it instead.
            let text = notice == nil ? p.text : PersonalNoticeBar.stripRunLink(p.text)
            // What streams in flows in (RevealMarkdown); a reply already
            // there when the row is built shows at once.
            stocking(text) { words in
                RevealMarkdown(text: MessageText.stripToolPlaceholderLines(words), streaming: streaming && p.state == "streaming", fromStart: false)
                    .environment(\.liveTranslatable, true) // LiveTranslate.swift
            }
        case .reasoning(let parts):
            let stamped = parts.compactMap(\.reasoningDuration)
            // Some providers (DeepSeek through OpenAI-compatible proxies) close
            // and reopen a reasoning part per chunk, so between chunks the
            // last part reads "done" and the label flipped Thinking…/Thought.
            // While the reply streams, the reasoning group nothing has followed
            // yet is the one still thinking.
            ReasoningRow(parts: parts,
                         streaming: streaming && isLast,
                         duration: stamped.isEmpty ? message.metadata.reasoningDuration : stamped.reduce(0, +))
        case .tools(let parts):
            VStack(alignment: .leading, spacing: 8) {
                ToolGroupRow(parts: parts.map { $0.withThread(message.threadId) })
                ApprovalCards(parts: parts)
            }
        case .activity(let parts):
            VStack(alignment: .leading, spacing: 8) {
                ActivitySegment(parts: parts.map { $0.withThread(message.threadId) },
                                live: streaming && isLast,
                                holdOpen: streaming,
                                messageDuration: message.metadata.reasoningDuration,
                                userOpen: foldBinding(group.id),
                                foldedWhileLive: botAuthor != nil)
                ApprovalCards(parts: parts)
            }
        case .widget(let p, let html):
            WidgetView(part: p, html: html)
        case .completion(let p):
            stocking(p.completionResult ?? "") { words in
                MarkdownText(text: words, streaming: streaming && p.state == "input-streaming")
                    .environment(\.liveTranslatable, true)
            }
        case .question(let p):
            QuestionCard(part: p.withThread(message.threadId))
        case .image(let p):
            RemoteImage(url: p.url ?? "")
        case .file(let p):
            ChatFilePart(part: p)
        }
    }

    /// Where the reply itself begins: the first text after the last
    /// thinking or tool row. A tapped notification lands here, so the
    /// reader starts at the answer, not at the work that led to it.
    private func answerStart(_ groups: [Group]) -> String? {
        let lastWork = groups.lastIndex { g in
            switch g { case .reasoning, .tools, .activity: return true; default: return false }
        }
        let from = lastWork.map { $0 + 1 } ?? 0
        return groups[from...].first { g in
            switch g { case .text, .completion: return true; default: return false }
        }?.id
    }

    enum Group: Identifiable {
        case text(Part), reasoning([Part]), tools([Part]), activity([Part]), image(Part), file(Part), question(Part), completion(Part), widget(Part, String)
        var id: String {
            switch self {
            case .widget(let p, _): return "w\(p.toolCallId ?? String(p.index))"
            case .text(let p), .image(let p), .file(let p), .completion(let p): return "p\(p.index)"
            case .question(let p): return "q\(p.toolCallId ?? String(p.index))"
            case .reasoning(let ps): return "r\(ps.first?.index ?? 0)"
            case .tools(let ps): return "t\(ps.first?.index ?? 0)"
            case .activity(let ps): return "a\(ps.first?.index ?? 0)"
            }
        }
        /// The index of its first part.
        var start: Int {
            switch self {
            case .text(let p), .image(let p), .file(let p), .question(let p), .completion(let p), .widget(let p, _): return p.index
            case .reasoning(let ps), .tools(let ps), .activity(let ps): return ps.first?.index ?? 0
            }
        }
    }

    /// The work log's grouping, as the desktop's groupPartsForRendering: a
    /// run of thinking and plain tool calls is one activity segment, however
    /// they interleave. Text, images, questions, widgets and completions end
    /// the run.
    /// `cut`: a mid-turn compaction kept the reply from that part; no
    /// segment runs across it.
    static func foldedActivity(_ groups: [Group], cut: Int? = nil) -> [Group] {
        var out: [Group] = []
        for g in groups {
            let parts: [Part]
            switch g {
            case .reasoning(let ps), .tools(let ps): parts = ps
            default: out.append(g); continue
            }
            if case .activity(let prev) = out.last, !crosses(prev.first?.index, parts.first?.index, cut) {
                out[out.count - 1] = .activity(prev + parts)
            } else {
                out.append(.activity(parts))
            }
        }
        return out
    }

    /// Adjacent reasoning parts fold into one row; adjacent tools into one stack.
    private func groupedParts() -> [Group] { Self.groupedParts(message.parts) }

    /// The words a finished reply ends with, as its row shows them, when
    /// they are too long for one row (LongText.rows): the chat list shows
    /// the first row in the reply's own and the rest after it, as replies
    /// of their own (Discord: Been). Nil for anything else, or when more
    /// than words (a card, a picture) comes after them.
    static func longTail(_ message: ChatMessage, personal: Bool) -> String? {
        guard message.role == .assistant, message.plainText.utf8.count > LongText.cap else { return nil }
        let notice = PersonalNotice(message.metadata.raw["personal"])
        if notice?.isRoutineReply ?? false { return nil }
        if RoutineMade.find(in: message.parts) != nil || !HerdrChatMade.find(in: message.parts).isEmpty { return nil }
        var groups = groupedParts(message.parts)
        if personal { groups = withoutRepeats(sent(groups, streaming: false)) }
        let text: String
        switch groups.last {
        case .text(let p):
            text = MessageText.replyWords(notice == nil ? p.text : PersonalNoticeBar.stripRunLink(p.text))
        case .completion(let p):
            text = Christmas.words(p.completionResult ?? "")
        default:
            return nil
        }
        return LongText.rows(text) == nil ? nil : text
    }

    private static func crosses(_ a: Int?, _ b: Int?, _ cut: Int?) -> Bool {
        guard let cut, let a, let b else { return false }
        return a < cut && b >= cut
    }

    static func groupedParts(_ parts: [Part], cut: Int? = nil) -> [Group] {
        var out: [Group] = []
        for p in parts {
            let joins = !crosses(out.last?.start, p.index, cut)
            switch p.kind {
            case .text where !p.text.isEmpty:
                out.append(.text(p))
            case .reasoning:
                if joins, case .reasoning(var ps) = out.last { ps.append(p); out[out.count - 1] = .reasoning(ps) } else { out.append(.reasoning([p])) }
            case .tool where p.isQuestion:
                out.append(.question(p))
            case .tool where p.widgetHTML != nil:
                out.append(.widget(p, p.widgetHTML!))
            case .tool where p.isCompletion:
                // AttemptCompletion carries the turn's final answer (Gemini
                // delivers it this way): it is the reply, not a tool row.
                if p.completionResult != nil { out.append(.completion(p)) }
            case .tool:
                if joins, case .tools(var ps) = out.last { ps.append(p); out[out.count - 1] = .tools(ps) } else { out.append(.tools([p])) }
            case .file where (p.mediaType ?? "").hasPrefix("image/"):
                out.append(.image(p))
            case .file:
                // A video or document it sent (`biny send video|file`):
                // dropped here before, so it never showed at all.
                out.append(.file(p))
            default:
                break
            }
        }
        return out
    }
}

extension MessageRow {
    /// AssistantRow.longTail, for the chat list.
    static func longTail(_ message: ChatMessage, personal: Bool) -> String? {
        AssistantRow.longTail(message, personal: personal)
    }

    static func activitySegments(of message: ChatMessage) -> [[Part]] {
        let cut = CompactionInline.cut(message)
        return AssistantRow.foldedActivity(AssistantRow.groupedParts(message.parts, cut: cut), cut: cut).compactMap { g in
            if case .activity(let parts) = g { return parts }
            return nil
        }
    }
}

/// "Reply" in a message's long-press menu: the composer quotes it.
struct ReplyMenuItem: View {
    let thread: ThreadModel
    let message: ChatMessage
    let text: String
    var body: some View {
        Button {
            Haptics.selection()
            thread.beginReply(message, text: text)
        } label: { Label("Reply", systemImage: "arrowshape.turn.up.left") }
    }
}

/// "Quote…": pick a passage of the message to reply with (the Select Text
/// sheet, whose Quote action fills the composer's reply).
struct QuoteMenuItem: View {
    let open: () -> Void
    var body: some View {
        Button(action: open) { Label("Quote…", systemImage: "text.quote") }
    }
}

/// "Delete" at the bottom of a message's long-press menu, as on the Mac.
private struct DeleteMenuItem: View {
    let ask: () -> Void
    var body: some View {
        Divider()
        Button(role: .destructive, action: ask) { Label("Delete", systemImage: "trash") }
    }
}

/// Asks before deleting (it can't be undone, and it leaves the Mac's copy
/// gone too), then says so if the Mac refused.
private struct DeleteMessageConfirm: ViewModifier {
    let message: ChatMessage
    let thread: ThreadModel?
    @Binding var isPresented: Bool
    @State private var failure: String?

    func body(content: Content) -> some View {
        content
            .confirmationDialog("Delete this message?", isPresented: $isPresented, titleVisibility: .visible) {
                Button("Delete", role: .destructive) {
                    Haptics.impact(.medium)
                    Task { failure = await thread?.delete(message) }
                }
            } message: {
                Text("It's removed from this chat on your computer too. This can't be undone.")
            }
            .alert("Couldn't delete the message", isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(failure ?? "")
            }
    }
}

/// The message a reply answers, above the reply's bubble (two lines at
/// most). Tapping it scrolls to the original and flashes it; once the
/// original is gone from the list (compacted, another branch) it is just a
/// quote.
private struct ReplyQuote: View {
    let reply: ReplyTo
    @Environment(ThreadModel.self) private var thread: ThreadModel?

    var body: some View {
        let listed = thread?.isListed(reply.messageId) ?? false
        Button {
            Haptics.selection()
            thread?.jump(to: reply.messageId)
        } label: {
            HStack(spacing: 8) {
                Capsule().fill(Theme.accent).frame(width: 3)
                VStack(alignment: .leading, spacing: 1) {
                    // Your own words need no name over them: the bar marks
                    // the quote (Discord: Wakkana).
                    if reply.role != .user {
                        Text("Biny").font(.caption.weight(.semibold)).foregroundStyle(Theme.accent)
                    }
                    Text(reply.excerpt.isEmpty ? String(localized: "Attachment") : reply.excerpt)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                        .multilineTextAlignment(.leading)
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            .padding(.vertical, 6)
            .padding(.leading, 8)
            .padding(.trailing, 12)
            .background(Theme.Surface.code, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .opacity(listed ? 1 : 0.75)
        }
        .buttonStyle(.plain)
        .disabled(!listed)
        .accessibilityLabel("Reply to \(reply.role == .user ? String(localized: "your message") : "Biny"): \(reply.excerpt)")
        .accessibilityHint(listed ? "Shows the original message" : "")
    }
}

/// Branch: a new chat holding the conversation up to this message.
struct BranchMenuItem: View {
    let thread: ThreadModel
    let message: ChatMessage
    var body: some View {
        if !message.isOptimistic {
            Button {
                Task { await thread.branch(at: message.id) }
            } label: { Label(thread.branching ? LocalizedStringKey("Branching…") : LocalizedStringKey("Branch"), systemImage: "arrow.triangle.branch") }
            .disabled(thread.branching)
        }
    }
}

struct MessageMenu: View {
    let text: String
    var onSelect: (() -> Void)?
    var body: some View {
        LinkMenuItems(text: text)
        Button {
            UIPasteboard.general.string = text
            Haptics.impact(.light)
        } label: { Label("Copy", systemImage: "doc.on.doc") }
        if let onSelect, !text.isEmpty {
            Button(action: onSelect) { Label("Select Text", systemImage: "character.cursor.ibeam") }
        }
        ShareLink(item: text) { Label("Share", systemImage: "square.and.arrow.up") }
        // Chat/LiveTranslate.swift: every agent reply, not just this one.
        if LiveTranslator.shared.available {
            Picker(selection: Bindable(LiveTranslator.shared).mode) {
                ForEach(LiveMode.allCases, id: \.self) { Text($0.label).tag($0) }
            } label: {
                Label("Live translation", systemImage: "character.bubble")
            }
            .pickerStyle(.menu)
        }
    }
}

/// What a long press lifts: the message at reading size, cut off with a
/// fade when it runs long. Lifting the row itself shrank a long answer
/// (tool calls and all) into an unreadable thumbnail.
struct MessagePreview: View {
    let text: String
    let user: Bool
    @State private var height: CGFloat?

    private static let maxHeight: CGFloat = 380

    private var fill: Color { user ? Theme.Bubble.user : Theme.Surface.background }
    private var tall: Bool { (height ?? 0) > Self.maxHeight }

    var body: some View {
        let width = min(AppWindow.size.width - 32, 560)
        content(width: width)
            .fixedSize(horizontal: false, vertical: true)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
            .frame(height: height.map { min($0, Self.maxHeight) }, alignment: .top)
            .clipped()
            .overlay(alignment: .bottom) {
                // Only a message past the cap fades out, saying there is more.
                if tall {
                    LinearGradient(colors: [fill.opacity(0), fill], startPoint: .top, endPoint: .bottom)
                        .frame(height: 56)
                }
            }
            .background(fill)
    }

    @ViewBuilder
    private func content(width: CGFloat) -> some View {
        if user {
            // A short message keeps its bubble width; a long one wraps.
            let fits = (text as NSString).boundingRect(
                with: CGSize(width: width - 28, height: .greatestFiniteMagnitude),
                options: [.usesLineFragmentOrigin, .usesFontLeading],
                attributes: [.font: UIFont.binyBody],
                context: nil).width
            Text(text)
                .font(.message)
                .foregroundStyle(Theme.Bubble.userText)
                .padding(.horizontal, 14)
                .padding(.vertical, 9)
                .frame(width: min(width, ceil(fits) + 28 + 1), alignment: .leading)
        } else {
            MarkdownText(text: MessageText.stripToolPlaceholderLines(text))
                .padding(16)
                .frame(width: width, alignment: .leading)
        }
    }
}

/// The message as plain selectable text: drag the handles to copy any part,
/// or quote it: the composer replies to the message with just that passage.
struct SelectTextSheet: View {
    let text: String
    /// Reply to the message quoting the selected passage; nil where the
    /// message can't be replied to (still streaming, not saved yet).
    var onQuote: ((QuotedSelection) -> Void)?
    @Environment(\.dismiss) private var dismiss
    @State private var selection = QuotedSelection()

    var body: some View {
        NavigationStack {
            SelectableText(text: text, selection: $selection, onQuote: onQuote.map { q in { q($0); dismiss() } })
                .background(Theme.Surface.background)
                .navigationTitle("Select Text")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Done") { dismiss() }
                    }
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Copy All") {
                            UIPasteboard.general.string = text
                            Haptics.impact(.light)
                            dismiss()
                        }
                    }
                    if let onQuote {
                        ToolbarItem(placement: .bottomBar) {
                            Button {
                                Haptics.selection()
                                onQuote(selection)
                                dismiss()
                            } label: {
                                // A Label collapses to its icon in a bottom bar.
                                HStack(spacing: 6) {
                                    Image(systemName: "text.quote")
                                    Text(selection.text.isEmpty ? "Select a passage to quote" : "Quote Selection")
                                }
                                .padding(.horizontal, 8)
                            }
                            .disabled(selection.text.isEmpty)
                        }
                    }
                }
        }
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
    }
}

/// What the reader selected to quote, and where (UTF-16, in the sheet's
/// text, `SelectableText.styled(text).string`): a passage that shows more
/// than once is quoted from the place it was picked.
struct QuotedSelection: Equatable {
    var text = ""
    var range: NSRange?
}

struct SelectableText: UIViewRepresentable {
    let text: String
    @Binding var selection: QuotedSelection
    var onQuote: ((QuotedSelection) -> Void)?

    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.isEditable = false
        view.isSelectable = true
        view.backgroundColor = .clear
        view.font = .binyBody
        view.adjustsFontForContentSizeCategory = true
        view.textColor = .label
        // Distinct blue selection highlight instead of inheriting the app's
        // low-contrast monochrome AccentColor.
        view.tintColor = .systemBlue
        view.textContainerInset = UIEdgeInsets(top: 12, left: 16, bottom: 32, right: 16)
        view.textContainer.lineFragmentPadding = 0
        view.alwaysBounceVertical = true
        view.dataDetectorTypes = [.link]
        view.delegate = context.coordinator
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        context.coordinator.parent = self
        guard context.coordinator.shown != text else { return }
        context.coordinator.shown = text
        view.attributedText = Self.styled(text)
    }

    func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

    final class Coordinator: NSObject, UITextViewDelegate {
        var parent: SelectableText
        var shown: String?
        init(parent: SelectableText) { self.parent = parent }

        private static func selected(in view: UITextView) -> QuotedSelection {
            guard let range = view.selectedTextRange, !range.isEmpty else { return QuotedSelection() }
            let text = (view.text(in: range) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            return QuotedSelection(text: text, range: text.isEmpty ? nil : view.selectedRange)
        }

        func textViewDidChangeSelection(_ view: UITextView) {
            let s = Self.selected(in: view)
            if s != parent.selection { parent.selection = s }
        }

        /// "Quote" first in the menu over a selection, next to Copy.
        func textView(_ view: UITextView, editMenuForTextIn range: NSRange, suggestedActions: [UIMenuElement]) -> UIMenu? {
            guard let onQuote = parent.onQuote, range.length > 0 else { return nil }
            let quote = UIAction(title: "Quote", image: UIImage(systemName: "text.quote")) { [weak view] _ in
                guard let view else { return }
                let s = Self.selected(in: view)
                guard !s.text.isEmpty else { return }
                Haptics.selection()
                onQuote(s)
            }
            return UIMenu(children: [quote] + suggestedActions)
        }
    }

    /// Markdown read as text: headings bold, emphasis and code set in their
    /// faces, the markup characters gone. What is copied is what is seen.
    static func styled(_ markdown: String) -> NSAttributedString {
        let body = UIFont.binyBody
        let mono = UIFont.monospacedSystemFont(ofSize: body.pointSize * 0.92, weight: .regular)
        let para = NSMutableParagraphStyle()
        para.lineSpacing = 3
        para.paragraphSpacing = 10
        let base: [NSAttributedString.Key: Any] = [.font: body, .foregroundColor: UIColor.label, .paragraphStyle: para]
        let out = NSMutableAttributedString()
        var inFence = false
        let lines = markdown.components(separatedBy: "\n")
        for raw in lines {
            let trimmed = raw.trimmingCharacters(in: .whitespaces)
            if trimmed.hasPrefix("```") { inFence.toggle(); continue }
            // Paragraph spacing already parts the blocks; a blank line on top doubles it.
            if trimmed.isEmpty, !inFence { continue }
            var line: NSAttributedString
            if inFence {
                line = NSAttributedString(string: raw, attributes: base.merging([.font: mono]) { $1 })
            } else if let m = trimmed.firstMatch(of: /^(#{1,6})\s+(.*)$/) {
                let size = body.pointSize + CGFloat(max(0, 4 - m.1.count)) * 2
                line = inline(String(m.2), font: .systemFont(ofSize: size, weight: .semibold), mono: mono, base: base)
            } else {
                line = inline(raw, font: body, mono: mono, base: base)
            }
            if out.length > 0 { out.append(NSAttributedString(string: "\n", attributes: base)) }
            out.append(line)
        }
        return out
    }

    /// A lone tilde escaped, outside code spans: Foundation's parser reads
    /// `~a~` as strikethrough, which nothing here draws, so the tildes of
    /// "as ~/a, then (~/b)" just vanished (after T3Code #35859).
    nonisolated static func keepLoneTildes(_ text: String) -> String {
        guard text.contains("~") else { return text }
        let cs = Array(text)
        var out = ""
        out.reserveCapacity(cs.count + 4)
        var tick = 0 // the open code span's backtick run, 0 outside one
        var i = 0
        while i < cs.count {
            let c = cs[i]
            if c == "`" {
                var n = 0
                while i < cs.count, cs[i] == "`" { n += 1; i += 1 }
                if tick == 0 { tick = n } else if tick == n { tick = 0 }
                out += String(repeating: "`", count: n)
                continue
            }
            if c == "\\", i + 1 < cs.count {
                out.append(c); out.append(cs[i + 1]); i += 2
                continue
            }
            if c == "~", tick == 0, (i == 0 || cs[i - 1] != "~"), (i + 1 == cs.count || cs[i + 1] != "~") {
                out += "\\~"
            } else {
                out.append(c)
            }
            i += 1
        }
        return out
    }

    private static func inline(_ text: String, font: UIFont, mono: UIFont, base: [NSAttributedString.Key: Any]) -> NSAttributedString {
        let opts = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        guard let parsed = try? AttributedString(markdown: keepLoneTildes(text), options: opts) else {
            return NSAttributedString(string: text, attributes: base.merging([.font: font]) { $1 })
        }
        let out = NSMutableAttributedString()
        for run in parsed.runs {
            var f = font
            let intent = run.inlinePresentationIntent ?? []
            if intent.contains(.code) {
                f = mono
            } else {
                var traits = f.fontDescriptor.symbolicTraits
                if intent.contains(.stronglyEmphasized) { traits.insert(.traitBold) }
                if intent.contains(.emphasized) { traits.insert(.traitItalic) }
                if let d = f.fontDescriptor.withSymbolicTraits(traits) { f = UIFont(descriptor: d, size: f.pointSize) }
            }
            var attrs = base.merging([.font: f]) { $1 }
            if let link = run.link { attrs[.link] = link }
            out.append(NSAttributedString(string: String(parsed[run.range].characters), attributes: attrs))
        }
        return out
    }
}

// MARK: - Reasoning

struct ReasoningRow: View {
    let parts: [Part]
    let streaming: Bool
    let duration: Double?
    @State private var expanded = DevFlags.expandAll

    private var label: String {
        if streaming { return String(localized: "Thinking…") }
        if let d = duration, d > 0 { return String(localized: "Thought for \(Self.format(d))") }
        return String(localized: "Thought")
    }

    /// Mirrors the desktop `joinReasoningParts`: summary parts are whole
    /// paragraphs and keep a blank line between them, but some OpenAI-compatible
    /// proxies open a new reasoning part per streamed token, so a short
    /// single-line fragment on either side of a seam is glued back verbatim.
    static func joined(_ texts: [String]) -> String {
        let fragmentMax = 32
        func isFragment(_ t: String) -> Bool { t.count <= fragmentMax && !t.contains("\n") }
        func opensParagraph(_ t: String) -> Bool { t.drop(while: \.isWhitespace).hasPrefix("**") || t.drop(while: \.isWhitespace).hasPrefix("#") }
        var out = ""
        var prev: String?
        for text in texts where !text.isEmpty {
            if let p = prev {
                if out.hasSuffix("\n") || text.hasPrefix("\n") || (!opensParagraph(text) && (isFragment(p) || isFragment(text))) {
                    out += text
                } else {
                    out += "\n\n" + text
                }
            } else {
                out = text
            }
            prev = text
        }
        return out
    }

    static func format(_ seconds: Double) -> String {
        seconds < 60 ? String(localized: "\(Int(seconds.rounded()))s") : String(localized: "\(Int(seconds / 60))m \(Int(seconds.truncatingRemainder(dividingBy: 60)))s")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button {
                withAnimation(.snappy(duration: 0.22)) { expanded.toggle() }
                Haptics.selection()
            } label: {
                HStack(spacing: 6) {
                    Text(label)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(Theme.Text.secondary)
                        .shimmer(active: streaming)
                    Image(systemName: "chevron.right")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(.tertiary)
                        .rotationEffect(.degrees(expanded ? 90 : 0))
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .zIndex(1)
            if expanded {
                // Flows in at an even pace, as in the activity rail.
                Reveal(text: Self.joined(parts.map(\.text)), streaming: streaming, fromStart: false) { shown, _, tail in
                    Text(shown)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .modifier(StreamTail(tail: tail))
                }
                .padding(.leading, 12)
                .overlay(alignment: .leading) { Rectangle().fill(Theme.Surface.separator).frame(width: 2) }
                .textSelection(.enabled)
            }
        }
    }
}

// MARK: - Tools

struct ToolGroupRow: View {
    let parts: [Part]
    @State private var selected: Part?
    @State private var autoOpened = false
    @Environment(WorkspaceModel.self) private var workspace: WorkspaceModel?
    @Environment(ThreadModel.self) private var thread: ThreadModel?

    /// A finished Write/Edit whose file the panel knows about opens its
    /// diff there instead of the raw tool sheet.
    private func changesRoute(for p: Part) -> WorkspaceRoute? {
        guard ["Write", "Edit", "MultiEdit"].contains(p.toolName ?? ""), p.state == "output-available",
              let path = p.input["file_path"]?.string ?? p.input["path"]?.string,
              let workspace, workspace.hasWrites(for: path) else { return nil }
        return .changes(path)
    }

    private func open(_ p: Part) {
        Haptics.selection()
        if let route = changesRoute(for: p), let workspace {
            workspace.openRequest = route
        } else {
            selected = p
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(parts) { p in
                Button { open(p) } label: { ToolLine(part: p) }
                    .buttonStyle(.pressableRow)
                if p.id != parts.last?.id { Divider().padding(.leading, 30) }
            }
        }
        .background(Theme.Surface.code, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .sheet(item: $selected) { p in
            // A delegated agent opens on its own work, not the Task call's JSON.
            if SubagentCall.isSubagent(p), let threadId = p.threadIdHint ?? thread?.threadId {
                SubagentSheet(part: p, threadId: threadId)
            } else {
                ToolDetailSheet(part: p)
            }
        }
        .task {
            #if DEBUG
            if DevFlags.openFirstTool, !autoOpened, let first = parts.first { autoOpened = true; selected = first }
            #endif
        }
    }
}

/// The one-line reading of a tool call, mirroring the desktop terse row
/// (rowForToolPart in activity-segment.tsx): a verb, the thing it acted
/// on, and for edits the added/removed line counts. "Ran List the
/// workspace" and "Used skill academy-guide" instead of "Bash ls -la" and
/// a bare "Skill".
struct ToolRowLabel: Equatable {
    var verb: String
    var object: String
    /// The object is code-ish (a command, path, pattern, url): set in mono.
    var mono: Bool = false
    var plus: Int?
    var minus: Int?

    private static let toolNameSepRe = try! NSRegularExpression(pattern: "[_-]+")

    static func lines(_ s: String?) -> Int? {
        guard let s, !s.isEmpty else { return nil }
        var count = 1
        var prev: UInt8 = 0
        for b in s.utf8 {
            if b == 0x0A && prev != 0x0D { count += 1 }
            prev = b
        }
        return count
    }

    /// Up to three trailing path segments, like the desktop shortenPath.
    static func shortenPath(_ raw: String) -> String {
        let segs = raw.split(separator: "/", omittingEmptySubsequences: true).map(String.init)
        if segs.count <= 3 { return segs.joined(separator: "/") }
        return segs.suffix(3).joined(separator: "/")
    }

    /// Nothing has happened yet while a call waits for the user's OK, so it
    /// must not read "Wrote".
    static func from(_ part: Part) -> ToolRowLabel {
        let label = reading(part)
        guard part.state == "approval-requested" else { return label }
        return ToolRowLabel(verb: String(localized: "Waiting to run"), object: label.object, mono: label.mono)
    }

    private static func reading(_ part: Part) -> ToolRowLabel {
        let name = part.toolName ?? "tool"
        // ACP providers nest the real arguments under `args`.
        let input = part.input["args"]?.object != nil ? part.input["args"]! : part.input
        func str(_ k: String) -> String? {
            guard let v = input[k]?.string?.trimmingCharacters(in: .whitespacesAndNewlines), !v.isEmpty else { return nil }
            return v
        }
        func path(_ keys: String...) -> String {
            for k in keys { if let v = str(k) { return shortenPath(v) } }
            return ""
        }
        switch name {
        case "Read":
            return ToolRowLabel(verb: String(localized: "Read"), object: path("file_path", "path"), mono: true)
        case "Glob":
            return ToolRowLabel(verb: String(localized: "Globbed"), object: str("pattern") ?? "", mono: true)
        case "Grep":
            return ToolRowLabel(verb: String(localized: "Searched"), object: str("pattern") ?? "", mono: true)
        case "WebSearch":
            return ToolRowLabel(verb: String(localized: "Searched web"), object: str("query") ?? "")
        case "WebFetch":
            return ToolRowLabel(verb: String(localized: "Fetched"), object: str("url") ?? "", mono: true)
        case "Edit":
            return ToolRowLabel(verb: String(localized: "Edited"), object: path("file_path", "path"), mono: true,
                                plus: lines(str("new_string")), minus: lines(str("old_string")))
        case "MultiEdit":
            var plus = 0, minus = 0
            for e in input["edits"]?.array ?? [] {
                plus += lines(e["new_string"]?.string) ?? 0
                minus += lines(e["old_string"]?.string) ?? 0
            }
            return ToolRowLabel(verb: String(localized: "Edited"), object: path("file_path", "path"), mono: true,
                                plus: plus > 0 ? plus : nil, minus: minus > 0 ? minus : nil)
        case "Write":
            return ToolRowLabel(verb: String(localized: "Wrote"), object: path("file_path", "path"), mono: true, plus: lines(str("content")))
        case "NotebookEdit":
            return ToolRowLabel(verb: String(localized: "Edited"), object: path("file_path", "notebook_path"), mono: true)
        case "Bash":
            if let d = str("description") { return ToolRowLabel(verb: String(localized: "Ran"), object: d) }
            return ToolRowLabel(verb: String(localized: "Ran"), object: String((str("command") ?? "").prefix(80)), mono: true)
        case "run_script":
            return ToolRowLabel(verb: String(localized: "Ran"), object: str("description") ?? String(localized: "code script"))
        case "BashOutput":
            return ToolRowLabel(verb: String(localized: "Checked"), object: String(localized: "shell output"))
        case "TaskOutput":
            let id = str("task_id") ?? str("taskId") ?? ""
            return ToolRowLabel(verb: String(localized: "Checked"), object: id.isEmpty ? String(localized: "task") : String(localized: "task \(String(id.prefix(9)))"), mono: !id.isEmpty)
        case "KillShell":
            return ToolRowLabel(verb: String(localized: "Killed"), object: "shell")
        case "Skill":
            return ToolRowLabel(verb: String(localized: "Used skill"), object: str("skill") ?? str("name") ?? "")
        case "TodoWrite":
            return ToolRowLabel(verb: String(localized: "Updated"), object: String(localized: "todos"))
        case "Task", "Agent":
            return ToolRowLabel(verb: String(localized: "Delegated"), object: str("description") ?? str("prompt") ?? "")
        default:
            // Unknown tools read as their name, plus the first short string
            // argument as the object — the desktop's generic fallback.
            let verb = Self.toolNameSepRe.stringByReplacingMatches(in: name, range: NSRange(name.startIndex..., in: name), withTemplate: " ")
            var object = ""
            if let o = input.object {
                for k in o.keys.sorted() {
                    if let v = o[k]?.string, !v.isEmpty, v.count < 200 { object = v; break }
                }
            }
            return ToolRowLabel(verb: verb, object: object)
        }
    }
}

struct ToolLine: View {
    let part: Part

    private var icon: String {
        switch part.toolName ?? "" {
        case "Bash", "run_script", "BashOutput", "KillShell": return "terminal"
        case "Read": return "doc.text"
        case "Write", "Edit", "MultiEdit", "NotebookEdit": return "pencil"
        case "Grep", "Glob", "WebSearch": return "magnifyingglass"
        case "WebFetch": return "globe"
        case "Task", "Agent", "TaskOutput": return "person.2"
        case "TodoWrite": return "checklist"
        case "Skill": return "book.closed"
        default: return "wrench"
        }
    }

    private var status: (String, Color)? {
        switch part.state {
        case "output-error": return ("xmark.circle.fill", Theme.Text.destructive)
        case "output-available": return ("checkmark.circle.fill", .secondary)
        case "approval-requested": return ("hand.raised.fill", Theme.Status.waiting)
        default: return nil
        }
    }

    var body: some View {
        let label = ToolRowLabel.from(part)
        HStack(spacing: 8) {
            Image(systemName: icon)
                .font(.footnote)
                .foregroundStyle(.secondary)
                .frame(width: 18)
            Text(label.verb)
                .font(.subheadline.weight(.medium))
                .lineLimit(1)
                .layoutPriority(1)
            if !label.object.isEmpty {
                Text(label.object)
                    .font(label.mono ? .subheadline.monospaced() : .subheadline)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .truncationMode(label.mono ? .middle : .tail)
            }
            if label.plus != nil || label.minus != nil {
                HStack(spacing: 4) {
                    if let p = label.plus { Text("+\(p)").foregroundStyle(Theme.accent) }
                    if let m = label.minus { Text("-\(m)").foregroundStyle(Theme.Text.destructive) }
                }
                .font(.caption.monospacedDigit())
                .layoutPriority(1)
            }
            Spacer(minLength: 4)
            if let s = status {
                Image(systemName: s.0).font(.footnote).foregroundStyle(s.1)
            } else {
                Spinner(size: .mini)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
        .contentShape(Rectangle())
    }
}

struct ToolDetailSheet: View {
    let part: Part
    @Environment(\.dismiss) private var dismiss

    /// Shell-style outputs ({stdout, stderr, exitCode}) read as a terminal
    /// transcript; anything else falls back to JSON.
    private struct ShellResult {
        var stdout: String
        var stderr: String
        var exitCode: Int?
        var durationMs: Double?
        var timedOut: Bool
        /// BashOutput reads a background shell that may still be going, or
        /// that a signal ended (electron/tools/bashOutput.ts).
        var running = false
        var signal: String?
    }

    /// A BashOutput read's run time, from its start and finish stamps.
    private static func shellDurationMs(_ o: [String: JSONValue]) -> Double? {
        guard let s = o["startedAt"]?.string, let f = o["finishedAt"]?.string else { return nil }
        let parse = { (t: String) in
            (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(t)) ?? (try? Date.ISO8601FormatStyle().parse(t))
        }
        guard let start = parse(s), let end = parse(f) else { return nil }
        return end.timeIntervalSince(start) * 1000
    }

    private var shell: ShellResult? {
        if let so = part.streamingOutput, part.output.isNull {
            return ShellResult(stdout: so.stdout, stderr: so.stderr, exitCode: nil, durationMs: nil, timedOut: false)
        }
        guard let o = part.output.object, o["stdout"] != nil || o["stderr"] != nil else { return nil }
        return ShellResult(stdout: o["stdout"]?.string ?? "",
                           stderr: o["stderr"]?.string ?? "",
                           exitCode: o["exitCode"]?.int,
                           durationMs: o["durationMs"]?.double ?? Self.shellDurationMs(o),
                           timedOut: o["timedOut"]?.bool ?? false,
                           running: o["running"]?.bool ?? false,
                           signal: o["signal"]?.string)
    }

    private var outputText: String {
        if let s = part.output.string { return s }
        if part.output.isNull { return "" }
        // A tool that returns a document (WebFetch's `markdown`) reads as that
        // document. Pretty JSON put it on one escaped line tens of thousands of
        // characters wide, which drew nothing (Discord report: an empty Output).
        if let o = part.output.object {
            for key in ["markdown", "content", "text", "output", "result"] {
                if let v = o[key]?.string, !v.isEmpty { return v }
            }
        }
        return part.output.prettyText
    }

    /// The one input that matters gets the code box; the rest are a quiet key/value list.
    /// ACP providers nest the real arguments under `args`.
    private var input: JSONValue { part.input["args"]?.object != nil ? part.input["args"]! : part.input }

    private var primaryInput: (key: String, value: String)? {
        for key in ["command", "code", "content", "new_string", "query", "pattern", "prompt", "url", "file_path", "path"] {
            if let v = input[key]?.string, !v.isEmpty { return (key, v) }
        }
        return nil
    }

    /// One change an Edit, MultiEdit or Write call makes, drawn as the
    /// desktop's EditToolDiff: a line diff numbered from the line it starts
    /// at, rather than the raw old/new strings (Discord: tangcuyu).
    struct EditChange: Identifiable {
        let id: Int
        let old: String
        let new: String
        let start: Int
    }

    /// A Write past this many lines stays the plain Content box: thousands
    /// of added rows built at once would stall the sheet.
    private static let writeDiffMaxLines = 3000

    static func editChanges(tool: String?, input: JSONValue, output: JSONValue) -> [EditChange]? {
        switch tool {
        case "Write":
            guard let c = input["content"]?.string,
                  c.utf8.reduce(0, { $0 + ($1 == 10 ? 1 : 0) }) < writeDiffMaxLines else { return nil }
            return [EditChange(id: 0, old: "", new: c, start: 1)]
        case "Edit":
            guard let o = input["old_string"]?.string, let n = input["new_string"]?.string else { return nil }
            // The result names the line the replacement starts at
            // (electron/tools/edit.ts), as the desktop numbers it.
            return [EditChange(id: 0, old: o, new: n, start: max(1, output["start_line"]?.int ?? 1))]
        case "MultiEdit":
            let out = (input["edits"]?.array ?? []).enumerated().compactMap { i, e -> EditChange? in
                guard let o = e["old_string"]?.string, let n = e["new_string"]?.string else { return nil }
                return EditChange(id: i, old: o, new: n, start: 1)
            }
            return out.isEmpty ? nil : out
        default:
            return nil
        }
    }

    private var changes: [EditChange]? { Self.editChanges(tool: part.toolName, input: input, output: part.output) }

    private var secondaryInputs: [(String, String)] {
        // A background shell's id and wait time say nothing to a reader.
        guard let o = input.object, part.toolName != "BashOutput" else { return [] }
        let headline = ToolRowLabel.from(part).object
        let diffed = changes != nil
        return o.keys.sorted().compactMap { k in
            if k == primaryInput?.key { return nil }
            // The diff above already shows them.
            if diffed, ["old_string", "new_string", "content", "edits"].contains(k) { return nil }
            // Already shown as the sheet's headline (Bash description, skill name…).
            if let v = o[k]?.string, v.trimmingCharacters(in: .whitespacesAndNewlines) == headline { return nil }
            let v = o[k]!
            let text = v.string ?? (v.isNull ? "" : v.prettyText)
            return text.isEmpty ? nil : (k, text)
        }
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    // The row's reading ("Show working tree status…") leads the
                    // sheet unless it is literally the primary input shown below.
                    let label = ToolRowLabel.from(part)
                    if !label.object.isEmpty, label.object != primaryInput?.value.trimmingCharacters(in: .whitespacesAndNewlines) {
                        Text(label.object)
                            .font(label.mono ? .body.monospaced() : .body.weight(.medium))
                            .textSelection(.enabled)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    statusLine
                    if let e = part.errorText {
                        Text(e).font(.callout).foregroundStyle(Theme.Text.destructive)
                    }
                    if let changes {
                        VStack(alignment: .leading, spacing: 6) {
                            Text(part.toolName == "Write" ? String(localized: "Content") : String(localized: "Changes"))
                                .font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                            let path = input["file_path"]?.string ?? input["path"]?.string ?? ""
                            ForEach(changes) { ch in
                                DiffView(rows: LineDiff.rows(LineDiff.diff(ch.old, ch.new)), path: path, old: ch.old, new: ch.new, firstLine: ch.start)
                            }
                        }
                    } else if let p = primaryInput {
                        codeSection(p.key.replacingOccurrences(of: "_", with: " ").capitalized, p.value)
                    } else if !input.isNull, input.object == nil {
                        codeSection(String(localized: "Input"), input.string ?? input.prettyText)
                    }
                    let extras = secondaryInputs
                    if !extras.isEmpty {
                        VStack(alignment: .leading, spacing: 6) {
                            ForEach(extras, id: \.0) { k, v in
                                HStack(alignment: .firstTextBaseline, spacing: 8) {
                                    Text(k).font(.caption.weight(.semibold)).foregroundStyle(.secondary).frame(width: 96, alignment: .leading)
                                    Text(v).font(.callout).textSelection(.enabled)
                                }
                            }
                        }
                    }
                    if let sh = shell {
                        if !sh.stdout.isEmpty { codeSection(String(localized: "Output"), sh.stdout) }
                        if !sh.stderr.isEmpty { codeSection(String(localized: "Errors"), sh.stderr, tint: Theme.Text.destructive) }
                        if sh.stdout.isEmpty, sh.stderr.isEmpty, part.state == "output-available" {
                            Text("No output").font(.callout).foregroundStyle(.tertiary)
                        }
                    } else {
                        codeSection(String(localized: "Output"), outputText)
                    }
                }
                .padding(Theme.Spacing.gutter)
            }
            .navigationTitle(ToolRowLabel.from(part).verb)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }

    @ViewBuilder
    private var statusLine: some View {
        let sh = shell
        HStack(spacing: 6) {
            switch part.state {
            case "output-error":
                Image(systemName: "xmark.circle.fill").foregroundStyle(Theme.Text.destructive)
                Text("Failed")
            case "output-available":
                if let sh, sh.running {
                    Image(systemName: "clock").foregroundStyle(.secondary)
                    Text("Running")
                } else if let sh, sh.timedOut || (sh.exitCode ?? 0) != 0 || sh.signal != nil {
                    Image(systemName: "exclamationmark.circle.fill").foregroundStyle(Theme.Status.waiting)
                    if sh.timedOut {
                        Text("Timed out")
                    } else if let code = sh.exitCode, code != 0 {
                        Text("Exit \(code)")
                    } else {
                        Text("Killed by \(sh.signal ?? "")")
                    }
                } else {
                    Image(systemName: "checkmark.circle.fill").foregroundStyle(Theme.accent)
                    Text("Done")
                }
            case "approval-requested":
                Image(systemName: "hand.raised.fill").foregroundStyle(Theme.Status.waiting)
                Text("Waiting for approval")
            default:
                Spinner(size: .small)
                Text("Running")
            }
            if let ms = sh?.durationMs {
                Text("·").foregroundStyle(.tertiary)
                Text(ms < 1000 ? "\(Int(ms)) ms" : String(format: "%.1f s", ms / 1000))
            }
        }
        .font(.subheadline)
        .foregroundStyle(.secondary)
    }

    private struct CodeRow: Identifiable {
        let id: Int
        let text: String
    }

    /// One row per line, long lines continued on further rows. A single `Text`
    /// holding a long output grew past what Core Animation will draw and the
    /// box came up empty (same failure as `SourceView`).
    private static func codeRows(_ text: String) -> [CodeRow] {
        let wrap = 160
        let body = text.count > 40_000 ? String(text.prefix(40_000)) + "\n…" : text
        var rows: [CodeRow] = []
        for line in body.split(separator: "\n", omittingEmptySubsequences: false) {
            var rest = Substring(line)
            repeat {
                let piece = rest.prefix(wrap)
                rows.append(CodeRow(id: rows.count, text: piece.isEmpty ? " " : String(piece)))
                rest = rest.dropFirst(piece.count)
            } while !rest.isEmpty
        }
        return rows
    }

    @ViewBuilder
    private func codeSection(_ title: String, _ text: String, tint: Color? = nil) -> some View {
        if !text.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                Text(title).font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                ScrollView(.horizontal, showsIndicators: false) {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        ForEach(Self.codeRows(text)) { row in
                            Text(CodeURL.linked(row.text, color: tint ?? Theme.Text.primary)).fixedSize(horizontal: true, vertical: false)
                        }
                    }
                    .font(.code)
                    .foregroundStyle(tint ?? .primary)
                    .textSelection(.enabled)
                    .padding(12)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Theme.Surface.code, in: RoundedRectangle(cornerRadius: Theme.Radius.code, style: .continuous))
            }
        }
    }
}

/// The chips under a message, in a view of their own: they read the run
/// store, which changes with every background-run update from the Mac.
/// Read in the row's body, each update re-rendered every message with a
/// chip (markdown and all).
private struct SessionChipList: View {
    let refs: [PersonalSessionRef]
    @Environment(AppModel.self) private var app: AppModel?

    var body: some View {
        // A report that names just its run waits for the run list to say
        // which thread; once it has answered, a run with nothing to open
        // gets no chip at all: a routed message Biny only told you about has
        // no session behind it (Discord: tangcuyu).
        let shown = app.map { app in refs.filter { PersonalSessionChipState.of($0, in: app).shows } } ?? []
        if !shown.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(shown) { PersonalSessionChip(ref: $0) }
            }
            // The 36pt hit area already spaces it; pull it up to its bubble.
            .padding(.top, -10)
            .padding(.bottom, -6)
        }
    }
}

extension TurnFold {
    /// Each user message's turn: the activity segments of every reply up to
    /// the next user message, keyed as the replies key their folds. The
    /// turn still streaming has its button too (Discord: lxcontract): its
    /// segments show open until the reader folds them.
    static func turns(_ messages: [ChatMessage], generating: Bool) -> [String: [Segment]] {
        var out: [String: [Segment]] = [:]
        var user: String?
        var segs: [Segment] = []
        func flush() {
            if let user, !segs.isEmpty { out[user] = segs }
        }
        for (i, m) in messages.enumerated() {
            switch m.role {
            case .user:
                flush()
                (user, segs) = (m.id, [])
            case .assistant:
                guard user != nil else { continue }
                // A room bot's thinking stays folded while it streams too (ActivitySegment.foldedWhileLive).
                let live = generating && i == messages.count - 1 && !m.isPostedWhole && BotAuthorMeta(m.metadata.raw["botAuthor"]) == nil
                for g in AssistantRow.foldedActivity(AssistantRow.groupedParts(m.parts)) {
                    guard case .activity(let ps) = g else { continue }
                    segs.append(Segment(id: key(m.id, g.id), waitsOnApproval: ps.contains { $0.state == "approval-requested" }, units: ps.count, openByDefault: live))
                }
            case .system:
                continue
            }
        }
        flush()
        return out
    }
}

/// Where a reply's answer starts: the target of the landing on an unread
/// reply (ChatView.landOnAnswer), which also reads back where it last laid
/// out, to tell a landing that put it on screen from one that left the
/// page blank.
struct AnswerMarker: View {
    let messageId: String

    var body: some View {
        Color.clear.frame(height: 1)
            .id(ChatView.answerAnchor(messageId))
            .onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).minY } action: { y in
                AnswerProbe.globalMinY[messageId] = y
                if let top = AnswerProbe.scrollTop {
                    AnswerProbe.minY[messageId] = y - top
                }
            }
    }
}

/// The answer markers' last laid-out tops in global and reading-area coordinates.
@MainActor
enum AnswerProbe {
    static var minY: [String: CGFloat] = [:]
    static var globalMinY: [String: CGFloat] = [:]
    /// Top of the active chat's reading area in window coordinates.
    static var scrollTop: CGFloat?
}
