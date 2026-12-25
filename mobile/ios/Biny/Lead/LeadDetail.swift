// A thread opened in the lead's sheet (docs/lead.md, The thread's ask): how
// it is getting on, what it waits on the person for, answered right here,
// its pull request and the last thing it said. Its chat is one tap away.

import Observation
import SwiftUI

/// The open thread, read while its page is on screen, and the answer sent.
@MainActor
@Observable
final class LeadDetailModel {
    /// Why the page has nothing to show and goes.
    enum End: Equatable {
        /// A Biny from before this: its chat opens instead.
        case unsupported
        /// The thread left the lead.
        case gone
    }

    private(set) var detail: LeadDetail?
    private(set) var end: End?
    /// The option being sent, 0 for Submit.
    private(set) var sending: Int?
    /// Why the last answer didn't go.
    private(set) var failure: String?
    @ObservationIgnored private let nap = PollNap()
    @ObservationIgnored private var sentAt = Date.distantPast

    /// Polls `child` as the links are, until cancelled.
    func run(_ model: LeadModel, child: String) async {
        guard let backend = model.backend else { return }
        let api = LeadAPI(backend: backend)
        var backoff = PollBackoff(base: 2, cap: 8)
        while !Task.isCancelled {
            let asked = Date.now
            var wait: Double
            do {
                let d = try await api.detail(lead: model.leadRef, child: child)
                if Task.isCancelled { return }
                // Read before an answer went: the thread as it was.
                let stale = sending != nil || asked < sentAt
                let changed = !stale && d != detail
                if changed {
                    detail = d
                    model.take(d.child)
                }
                wait = backoff.next(changed: changed)
            } catch let e as APIError where e.status == 404 {
                if Task.isCancelled { return }
                end = e.message == "Route not found" ? .unsupported : .gone
                return
            } catch {
                if Task.isCancelled { return }
                wait = 6
            }
            if await nap.sleep(wait) { backoff.reset() }
        }
    }

    /// Sends the person's answers to what `child` asks; whether they went.
    func answer(_ ask: LeadAsk, _ answers: [LeadAskAnswer], option: Int, of child: String, model: LeadModel) async -> Bool {
        guard sending == nil, let backend = model.backend else { return false }
        sending = option
        failure = nil
        defer {
            sending = nil
            nap.kick()
            model.refresh()
        }
        do {
            let row = try await LeadAPI(backend: backend).answer(lead: model.leadRef, child: child, ask: ask.id, answers: answers)
            sentAt = .now
            detail?.child = row
            model.answered(ask, row)
            return true
        } catch let e as APIError where e.status == 409 {
            failure = String(localized: "lead.askChanged", defaultValue: "The question has changed. Nothing was sent.")
        } catch {
            let why = error.localizedDescription
            failure = String(localized: "Not sent: \(why)")
        }
        return false
    }
}

/// The answer being made: what is picked and written, per question.
struct LeadAskDraft: Equatable {
    private(set) var picks: [Set<Int>]
    var texts: [String]

    /// Starts with what is ticked on the agent's screen.
    init(_ ask: LeadAsk) {
        picks = ask.questions.map { q in
            q.multi ? Set(q.options.indices.filter { q.options[$0].checked }.map { $0 + 1 }) : []
        }
        texts = ask.questions.map { _ in "" }
    }

    func text(_ i: Int) -> String {
        texts.indices.contains(i) ? texts[i].trimmingCharacters(in: .whitespacesAndNewlines) : ""
    }

    func picked(_ n: Int, in i: Int) -> Bool { picks.indices.contains(i) && picks[i].contains(n) }

    /// Option `n` (from 1) tapped.
    mutating func pick(_ n: Int, in i: Int, multi: Bool) {
        guard picks.indices.contains(i) else { return }
        if multi {
            if picks[i].remove(n) == nil { picks[i].insert(n) }
        } else {
            picks[i] = [n]
            texts[i] = ""
        }
    }

    /// Words written; where one answer is wanted, they are it.
    mutating func write(_ text: String, in i: Int, multi: Bool) {
        guard texts.indices.contains(i), texts[i] != text else { return }
        texts[i] = text
        if !multi { picks[i] = [] }
    }

    func isAnswered(_ i: Int, _ ask: LeadAsk) -> Bool {
        guard picks.indices.contains(i), ask.questions.indices.contains(i) else { return false }
        // Nothing ticked is an answer too, where the screen has boxes.
        return !picks[i].isEmpty || !text(i).isEmpty || (ask.questions[i].multi && ask.source == .screen)
    }

    /// Every question's answer; nil while one has none.
    func answers(_ ask: LeadAsk) -> [LeadAskAnswer]? {
        guard ask.questions.indices.allSatisfy({ isAnswered($0, ask) }) else { return nil }
        return ask.questions.indices.map { LeadAskAnswer(selected: picks[$0].sorted(), text: text($0)) }
    }
}

extension LeadAsk.Option {
    /// Its words, in the person's language where they are Biny's own (an
    /// approval's); "(Recommended)" is told apart.
    var title: String {
        switch kind {
        case .allowOnce where label == "Allow": String(localized: "Allow")
        case .allowAlways: String(localized: "Allow in Chat")
        case .deny where label == "Deny": String(localized: "Deny")
        default: recommended ? String(label.dropLast(Self.mark.count)).trimmingCharacters(in: .whitespaces) : label
        }
    }

    var recommended: Bool { label.lowercased().hasSuffix(Self.mark) && label.count > Self.mark.count }

    private static let mark = "(recommended)"
}

// MARK: - Page

struct LeadDetailPage: View {
    let model: LeadModel
    let ref: String
    /// Goes to its chat.
    let open: (LeadChild) -> Void
    /// Back to the list.
    let close: () -> Void
    @State private var page = LeadDetailModel()
    @Environment(\.openURL) private var openURL

    /// The list's row and the page's agree: each answer to either is put in
    /// the list (`LeadModel.take`).
    private var child: LeadChild? { model.links?.children.first { $0.ref == ref } ?? page.detail?.child }

    var body: some View {
        let child = child
        let ask = child.flatMap(model.ask)
        ScrollView(.vertical) {
            VStack(alignment: .leading, spacing: 16) {
                if let child {
                    HStack(spacing: 8) {
                        LeadAgentMark(agent: child.agent, size: 14)
                        LeadMeta(child: child)
                        Spacer(minLength: 0)
                        LeadDot(state: child.stands, size: 6)
                    }
                    if let failure = page.failure {
                        Label(failure, systemImage: "exclamationmark.triangle.fill")
                            .font(.caption)
                            .foregroundStyle(Theme.Text.destructive)
                            .transition(.opacity)
                    }
                    if let ask {
                        LeadAskCard(ask: ask, sending: page.sending) { send($0, option: $1, to: ask) }
                            .id(ask.id)
                            .transition(.opacity)
                    }
                    if let pr = child.pr ?? page.detail?.pr {
                        LeadPRRow(pr: pr, failed: child.ciFailed) { openURL(pr.url) }
                    }
                    if let says = page.detail?.says ?? child.lastReply {
                        MarkdownText(text: says)
                    }
                    // It waits, and what for can't be told from here: its
                    // chat can.
                    if child.state == .needsYou, child.ask == nil, page.detail != nil {
                        Button { open(child) } label: {
                            Text(String(localized: "Open"))
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(Theme.Text.primary)
                                .frame(maxWidth: .infinity)
                                .frame(height: 40)
                                .background(Theme.Text.primary.opacity(0.08), in: Capsule())
                                .contentShape(Capsule())
                        }
                        .buttonStyle(.pressable)
                    }
                }
            }
            .padding(.horizontal, 20)
            .padding(.top, 8)
            .padding(.bottom, 28)
            .frame(maxWidth: .infinity, alignment: .leading)
            .animation(Lead.enter, value: ask?.id)
            .animation(Lead.enter, value: page.failure)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(Theme.Surface.background)
        .safeAreaInset(edge: .bottom, alignment: .trailing, spacing: 0) {
            if HideKeyboardButton.shows {
                HideKeyboardButton(identifier: "leadHideKeyboard")
                    .padding(.trailing, 16)
                    .padding(.bottom, 8)
            }
        }
        .animation(Motion.snappy, value: HideKeyboardButton.shows)
        .navigationTitle(Lead.untitled(child?.title ?? ""))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if let child {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(String(localized: "Open")) {
                        Haptics.selection()
                        open(child)
                    }
                    .accessibilityIdentifier("leadOpenThread")
                }
            }
        }
        .task(id: ref) { await page.run(model, child: ref) }
        .onChange(of: page.end) { _, end in
            switch end {
            case .unsupported:
                model.detailUnsupported()
                close()
                if let child { open(child) }
            case .gone:
                close()
                model.refresh()
            case nil: break
            }
        }
    }

    private func send(_ answers: [LeadAskAnswer], option: Int, to ask: LeadAsk) {
        hideKeyboard()
        Haptics.impact(.rigid)
        Task {
            let sent = await page.answer(ask, answers, option: option, of: ref, model: model)
            Haptics.notify(sent ? .success : .error)
        }
    }
}

/// `Claude Code · Mac mini · Needs you · 3m`, the state standing out when
/// the thread waits on the person.
struct LeadMeta: View {
    let child: LeadChild

    var body: some View {
        TimelineView(.periodic(from: .now, by: 30)) { tl in
            Text(words(tl.date))
                .font(.caption)
                .lineLimit(1)
        }
    }

    private func words(_ now: Date) -> AttributedString {
        var s = AttributedString(Lead.meta(child, now: now))
        s.foregroundColor = Theme.Text.secondary
        if child.stands == .needsYou, let r = s.range(of: Lead.stateLabel(.needsYou)) {
            s[r].foregroundColor = Theme.accent
        }
        return s
    }
}

/// The pull request of the thread's branch; a tap opens it. `failed`: its
/// CI is why the thread waits.
private struct LeadPRRow: View {
    let pr: HerdrPR
    let failed: Bool
    let open: () -> Void

    var body: some View {
        Button {
            Haptics.selection()
            open()
        } label: {
            HStack(spacing: 8) {
                Image(systemName: "arrow.triangle.pull")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(PRBadge.tint(pr))
                PRBadge(pr: pr)
                Text(pr.title)
                    .font(.subheadline)
                    .foregroundStyle(Theme.Text.primary)
                    .lineLimit(1)
                Spacer(minLength: 0)
                if failed {
                    Text(Lead.ciFailed)
                        .font(.caption.weight(.medium))
                        .foregroundStyle(Theme.Text.destructive)
                        .fixedSize()
                }
            }
            .padding(.horizontal, 12)
            .frame(minHeight: 44)
            .background(Theme.Text.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .contentShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        }
        .buttonStyle(.pressable)
        .accessibilityIdentifier("leadPR")
    }
}

// MARK: - The ask

/// What the thread asks, answered here: an approval by its buttons, a
/// question or the choice on an agent's screen by its options. One question
/// with one answer goes at a tap.
struct LeadAskCard: View {
    let ask: LeadAsk
    /// The option on its way, 0 for Submit.
    let sending: Int?
    let send: ([LeadAskAnswer], Int) -> Void
    @State private var draft: LeadAskDraft
    @FocusState private var focused: Int?

    init(ask: LeadAsk, sending: Int?, send: @escaping ([LeadAskAnswer], Int) -> Void) {
        self.ask = ask
        self.sending = sending
        self.send = send
        _draft = State(initialValue: LeadAskDraft(ask))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if !ask.title.isEmpty {
                HStack(spacing: 6) {
                    if ask.source == .approval {
                        Image(systemName: "hand.raised.fill").foregroundStyle(ask.danger ? Theme.Text.destructive : Theme.Status.waiting)
                        // The server words it in English; a known one reads
                        // in the app's language.
                        Text(LocalizedStringKey(ask.title))
                    } else {
                        Text(ask.title)
                    }
                }
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Theme.Text.primary)
            }
            if !ask.detail.isEmpty {
                Text(ask.detail)
                    .font(.footnote)
                    .foregroundStyle(Theme.Text.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if !ask.code.isEmpty { PromptCommandView(command: ask.code) }
            if ask.source == .approval {
                approval
            } else {
                ForEach(ask.questions.indices, id: \.self) { question($0) }
                // Words written for the one question need sending too.
                if !ask.atOnce || !draft.text(0).isEmpty { submit }
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.Surface.code, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(Theme.accent.opacity(0.35), lineWidth: 1))
        .animation(Motion.snappy, value: draft)
        .disabled(sending != nil)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("leadAsk")
    }

    private func question(_ i: Int) -> some View {
        let q = ask.questions[i]
        let own = q.options.firstIndex { $0.kind == .text }
        return VStack(alignment: .leading, spacing: 6) {
            if !q.text.isEmpty {
                Text(q.text)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(Theme.Text.primary)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.bottom, 2)
            }
            ForEach(q.options.indices, id: \.self) { j in
                if j != own { option(q.options[j], j + 1, in: i) }
            }
            if q.custom || own != nil { ownWords(i, number: (own ?? q.options.count) + 1) }
        }
    }

    private func option(_ o: LeadAsk.Option, _ n: Int, in i: Int) -> some View {
        let multi = ask.questions[i].multi
        let picked = draft.picked(n, in: i)
        return Button {
            Haptics.selection()
            focused = nil
            draft.pick(n, in: i, multi: multi)
            if ask.atOnce, let a = draft.answers(ask) { send(a, n) }
        } label: {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                if multi {
                    Image(systemName: picked ? "checkmark.square.fill" : "square")
                        .foregroundStyle(picked ? Theme.Text.primary : Theme.Text.tertiary)
                        .contentTransition(.symbolEffect(.replace))
                } else {
                    Text(verbatim: "\(n)").monospacedDigit().foregroundStyle(Theme.Text.secondary)
                }
                VStack(alignment: .leading, spacing: 3) {
                    Text(o.title).foregroundStyle(Theme.Text.primary)
                    if !o.detail.isEmpty {
                        Text(o.detail).font(.caption).foregroundStyle(Theme.Text.secondary)
                    }
                    if o.recommended {
                        Text("Recommended").font(.caption2).foregroundStyle(Theme.Text.tertiary)
                    }
                }
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                if ask.atOnce, sending == n { Spinner(size: .mini) }
            }
            .font(.subheadline)
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(picked && !multi ? Theme.accent.opacity(0.16) : Theme.Text.primary.opacity(0.06), in: Self.row)
            .contentShape(Self.row)
        }
        .buttonStyle(.pressable)
        .accessibilityAddTraits(picked ? .isSelected : [])
    }

    private static let row = RoundedRectangle(cornerRadius: 14, style: .continuous)

    /// The answer in the person's own words, numbered after the options.
    private func ownWords(_ i: Int, number: Int) -> some View {
        let q = ask.questions[i]
        let words = Binding(get: { draft.texts.indices.contains(i) ? draft.texts[i] : "" },
                            set: { draft.write($0, in: i, multi: q.multi) })
        // By the top, not the baseline: an empty vertical field reports a
        // lower one, and its words sat a line under their number.
        return HStack(alignment: .top, spacing: 10) {
            if q.multi {
                Image(systemName: "pencil.line").foregroundStyle(Theme.Text.tertiary)
            } else {
                Text(verbatim: "\(number)").monospacedDigit().foregroundStyle(Theme.Text.secondary)
            }
            Group {
                if q.secret {
                    SecureField("Type something", text: words)
                } else {
                    TextField("Type something", text: words, axis: .vertical).lineLimit(1...6)
                }
            }
            .foregroundStyle(Theme.Text.primary)
            .focused($focused, equals: i)
            .answersOnReturn(secret: q.secret) { returned(from: i) }
            .accessibilityIdentifier("leadAskOwn")
        }
        .font(.subheadline)
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .background(draft.text(i).isEmpty ? Theme.Text.primary.opacity(0.06) : Theme.accent.opacity(0.16), in: Self.row)
        .contentShape(Self.row)
        .onTapGesture { focused = i }
    }

    /// Return on a hardware keyboard: the answers go once there is one for
    /// each question, else on to the next to answer.
    private func returned(from i: Int) {
        if !draft.text(i).isEmpty, let a = draft.answers(ask) {
            focused = nil
            send(a, 0)
        } else if draft.isAnswered(i, ask), let next = ask.questions.indices.first(where: { !draft.isAnswered($0, ask) }) {
            focused = ask.questions[next].custom ? next : nil
        } else {
            TextComposition.keepEditing()
        }
    }

    private var submit: some View {
        let answers = draft.answers(ask)
        return Button {
            if let answers { send(answers, 0) }
        } label: {
            HStack(spacing: 6) {
                if sending == 0 { Spinner(size: .mini, tint: Theme.Surface.background) }
                Text("Submit")
            }
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(Theme.Surface.background)
            .frame(maxWidth: .infinity)
            .frame(height: 40)
            .background(Theme.Text.primary.opacity(answers == nil ? 0.3 : 1), in: Capsule())
            .contentShape(Capsule())
        }
        .buttonStyle(.pressable)
        .disabled(answers == nil)
        .transition(.opacity)
        .accessibilityIdentifier("leadAskSubmit")
    }

    /// Deny, the grant for the chat, Allow: as on the chat's own card.
    private var approval: some View {
        let options = ask.questions[0].options
        return HStack(spacing: 8) {
            ForEach([LeadAsk.Option.Kind.deny, .allowAlways, .allowOnce], id: \.self) { kind in
                if let j = options.firstIndex(where: { $0.kind == kind }) {
                    let filled = kind == .allowOnce
                    Button { send([LeadAskAnswer(selected: [j + 1])], j + 1) } label: {
                        Text(options[j].title)
                            .lineLimit(1)
                            .minimumScaleFactor(0.85)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(filled ? Theme.Surface.background : Theme.Text.primary)
                            .opacity(sending == j + 1 ? 0 : 1)
                            .overlay { if sending == j + 1 { Spinner(size: .mini, tint: filled ? Theme.Surface.background : nil) } }
                            .frame(maxWidth: .infinity)
                            .frame(height: 38)
                            .background(Theme.Text.primary.opacity(filled ? 1 : 0.08), in: Capsule())
                            .contentShape(Capsule())
                    }
                    .buttonStyle(.pressable)
                }
            }
        }
    }
}
