// The conversation. Assistant text is flat and full-width; user messages
// are accent bubbles. The list is bottom-anchored and follows streaming
// only while the reader is already at the bottom.

import GameController
import SwiftUI
import UIKit

/// How many times a page's body was worked out (tests).
@MainActor
enum BodyStats {
    static var chatPage = 0
    static var threadsPage = 0
    static var personalHome = 0
    static var agentPane = 0
    static var agentsHome = 0
    /// herdr's list built live, built off screen, and the times its kept
    /// copy went stale (PM-393).
    static var agentsListLive = 0
    static var agentsListIdle = 0
    static var agentsListChanged = 0
}

struct ChatView: View {
    @Bindable var model: ThreadModel
    @AppEnvironment private var app
    /// Within `bottomSlack` of the end of the conversation.
    @State private var atBottom = true
    /// Whether streaming keeps the reader pinned to the bottom. Off the
    /// moment a finger pulls toward older content — before the offset even
    /// moves — and on again once the reader is back at the bottom (or sends,
    /// or taps the arrow). The old rule "follow while the bottom sentinel is
    /// on screen" lost that fight: the sentinel is a lazy child, so it stayed
    /// "appeared" for a screen's worth of scrolling, and every stream tick
    /// dragged the reader back down (Been: can't scroll up while Biny types).
    @State private var follow = true
    @State private var dragging = false
    /// Imperative bridge into the UIKit `UICollectionView` backing this chat.
    @State private var listController = ChatCollectionController()
    /// A finger on the message rail (TurnRail).
    @State private var railHeld = false
    @State private var railGrip = TurnRailGrip()
    /// The rail of the reader's own messages at the right edge: where each
    /// sits, and the one being read.
    @State private var railReading = TurnRailReading()
    @State private var railMarksCache = TurnRailMarksCache()
    @State private var railRevealTask: Task<Void, Never>?
    /// The row a reply's quote jumped to, lit up for a moment.
    @State private var flashedRow: String?
    /// Impact-frame landing token per jumped-to row (quote, turn rail, search).
    @State private var impactRow: String?
    @State private var impactToken: Int = 0
    /// Information scent: new non-user messages arrived while scrolled away
    /// from the bottom.
    @State private var unseenBelow: Int = 0
    /// The row a cite jumped to, and its passage marked in it for a moment.
    @State private var markedRow: String?
    @State private var citeMark: CiteMark?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// Keeps the model registered for the page's whole life, not just while
    /// it is visible (see `AppModel.holdThreadModel`).
    @State private var lease = ThreadModelLease()
    @State private var showModelPicker = false
    @State private var rename = RenameDraft()
    @State private var showWorkspace = false
    @State private var showSubagents = false
    /// The threads this chat leads, the lead leading it, its handoffs.
    @State private var lead = LeadModel()
    @State private var leadShown = false
    /// The legion operation this chat commands or fights in, and its battle sheet.
    @State private var legion = LegionModel()
    @State private var legionShown = false
    @State private var handOffShown = false
    @State private var scheduleShown = false
    @State private var workspaceTab: WorkspaceSheet.Tab = DevFlags.workspaceTab
    /// The floating Mac-screen thumbnail was closed for this turn.
    @State private var screenPIPDismissed = false
    /// The Mac's screen filling the phone (the page that may turn with it).
    @State private var showScreenFull = false
    /// The agent opened a page in the Mac's sidebar browser this turn: keep
    /// its thumbnail floating so the user can look at what it did, through
    /// the end of the turn, until they close it or the next turn starts.
    @State private var browserPIPArmed = false
    /// The floating browser thumbnail was closed for this turn.
    @State private var browserPIPDismissed = false
    @State private var lightbox = Lightbox()
    /// Width of the chat pane, fed to the principal toolbar item: the
    /// navigation bar proposes an unbounded width to `.principal`, so a
    /// long title otherwise runs under the back / folder buttons.
    @State private var paneWidth: CGFloat = ChatView.likelyPaneWidth
    /// A page's side insets (an iPhone Duo's rail, a phone held sideways).
    struct SideInsets: Equatable { var leading: CGFloat = 0; var trailing: CGFloat = 0 }
    /// The wave the last send set off, from the composer's top (SendRipple).
    @State private var ripple = SendRipple()
    /// The wake a finger leaves as it slides over the conversation.
    @State private var touchRipples = TouchRipples()
    @State private var composerFrame: CGRect = .zero
    /// DEBUG stand-in for the software keyboard (DevFlags.fakeKeyboard).
    @State private var devKeyboard: CGFloat = 0
    /// A docked keyboard holds up the foot of the window (KeyboardDocked),
    /// the same answer the sidebar's search beside the chat gets.
    @State private var keyboardDocked = false
    /// The chat stands beside a folded Duo's rail, whose tabs' foot the
    /// composer ends level with (BottomLine).
    @State private var rail = OrientationLock.isDuo && RailProbe.windowHasRail
    /// Whether this visit already asked `ReadMarks` about an unread reply.
    @State private var landingChecked = false
    @StillWater private var stillWater
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.personalChat) private var personalChat
    @Environment(\.horizontalSizeClass) private var sizeClass
    @Environment(\.chatHeaderInPage) private var chatHeaderInPage
    @Environment(\.openOnComputer) private var openOnComputer
    @Environment(\.herdrComputer) private var herdrComputer
    @Environment(\.citeJumper) private var citeJumper
    @Environment(\.holdSettledActivity) private var holdSettledActivity
    /// Over Biny's home on a phone the chat's header is the page's own, as
    /// the list's is (ThreadsView.headerInPage): in the bar, iOS 26 moves
    /// the items in a layer of their own, and on a back swipe the back
    /// button, title and circles followed the page half a beat behind
    /// (Discord: Been, "对话页的顶栏也慢半拍").
    private var headerInPage: Bool { chatHeaderInPage && !personalChat }
    /// A bot room or a bot's own chat draws as a messenger (BotIMStream):
    /// plain bubbles, no work log. Every other chat keeps the agent look.
    private var botIM: BotIMKind? { personalChat ? nil : app.bots.imKind(for: model.threadId) }
    /// Beside the back button on a phone: a dot and how many other chats
    /// finished a reply since they were last read (New Replies), so work
    /// done elsewhere shows from inside a chat (Discord: Been). Tapping it
    /// goes back to the list, where they wait on top; with only one, it
    /// opens that chat at its answer instead (Discord: Been).
    ///
    /// Worked out over every chat, so through `otherReplies`: the page is
    /// worked out again only when the chats waiting change, not on every
    /// other chat's update while one waits (postmortem/380).
    private var otherUnseenReplyIDs: [String] {
        guard sizeClass == .compact && !OrientationLock.isDuo else { return [] }
        let app = app, threadId = model.threadId
        return otherReplies(threadId) {
            var seen = Set<String>()
            return (app.needsYouThreads.map(\.id) + app.shownUnseenReplies.map(\.id)).filter {
                $0 != threadId && seen.insert($0).inserted
            }
        }
    }
    @State private var otherReplies = ObservedSelector<String, [String]>()
    private var otherUnseenReplies: Int { otherUnseenReplyIDs.count }
    /// The title capsule is a leading bar item on a phone (see the toolbar).
    private var titleOnLeading: Bool { sizeClass == .compact }
    @ViewBuilder private var placedTitle: some View {
        if titleOnLeading {
            titleButton.fixedSize(horizontal: true, vertical: false)
                .modifier(CentredInBar(paneWidth: paneWidth))
        } else { titleButton }
    }
    @ViewBuilder private var backReplies: some View {
        let ids = otherUnseenReplyIDs
        if !ids.isEmpty { NewRepliesButton(app: app, ids: ids) }
    }

    private var titleButton: some View {
        // The title alone in its glass capsule, running right to left when
        // it doesn't fit; the model and its effort live in the composer's
        // tools row, as on the desktop (Discord: Alex). Held, the chat's menu.
        TitleCapsule(title: ChatThread.displayTitle(model.title),
                     maxWidth: headerInPage ? inPageTitleRoom
                        : Self.titleRoom(paneWidth: paneWidth, trailing: trailingButtons)
                        - (titleOnLeading && otherUnseenReplies > 0 ? Self.repliesWidth * 2 : 0),
                     marquee: true) {
            EmptyView()
        }
        // Hold for the chat itself.
        .contextMenu { chatMenu(model: true) }
    }

    /// The chat's own actions: held on the title, and in the composer's More.
    @ViewBuilder private func chatMenu(model showsModel: Bool) -> some View {
        // 个人助手的对话只能在电脑上改名。
        if !personalChat {
            Button { rename.begin(model.threadId, title: model.title) } label: { Label("Rename", systemImage: "pencil") }
                .disabled(!app.status.isOnline || model.thread == nil)
        }
        if showsModel {
            Button { showModelPicker = true } label: { Label("Change Model", systemImage: "cpu") }
        }
        if app.settings.offers(.dedupeReplies) {
            Button {
                Haptics.impact(.light)
                Task { await model.dedupeReplies() }
            } label: {
                Label("Remove Duplicate Replies", systemImage: "sparkles.rectangle.stack")
            }
            .disabled(!app.status.isOnline || model.thread == nil || model.isGenerating || model.dedupeNotice == .running)
        }
        if !personalChat {
            // Before the first message, as the Mac composer's project chip.
            if model.tail.count == 0 {
                Picker(selection: projectChoice) {
                    ForEach(projectChoices) { ws in
                        Label(ws.displayName, systemImage: "folder").tag(Optional(ws.id))
                    }
                    Label("No project", systemImage: "tray").tag(String?.none)
                } label: { Label("Project", systemImage: "folder") }
                .pickerStyle(.menu)
                .disabled(!app.status.isOnline)
            }
            if app.settings.shows(.scheduledSend) {
                Button { scheduleShown = true } label: { Label("Schedule a Send…", systemImage: "clock") }
                    .disabled(!app.status.isOnline || model.thread == nil)
            }
            Divider()
            Toggle(isOn: leadMode) {
                Label(String(localized: "lead.mode", defaultValue: "Lead mode"), systemImage: "point.3.connected.trianglepath.dotted")
            }
            .disabled(!app.status.isOnline)
            Button { handOffShown = true } label: {
                Label(String(localized: "lead.handoff.menu", defaultValue: "Hand Off…"), systemImage: "arrowshape.turn.up.right")
            }
            .disabled(!app.status.isOnline || leadContext == nil)
        }
    }

    /// chatMenu(model: false) as the composer's More rows: a UIKit menu
    /// there, which hangs clear of its button (X: @iamforu_). Keep the two
    /// in step.
    private func composerMoreItems() -> [AttachMenuItem] {
        let online = app.status.isOnline
        var items: [AttachMenuItem] = []
        if !personalChat {
            items.append(AttachMenuItem(title: String(localized: "Rename"), image: "pencil", disabled: !online || model.thread == nil) {
                rename.begin(model.threadId, title: model.title)
            })
        }
        if app.settings.offers(.dedupeReplies) {
            items.append(AttachMenuItem(title: String(localized: "Remove Duplicate Replies"), image: "sparkles.rectangle.stack",
                                        disabled: !online || model.thread == nil || model.isGenerating || model.dedupeNotice == .running) {
                Haptics.impact(.light)
                Task { await model.dedupeReplies() }
            })
        }
        if model.tail.count == 0 {
            let current = projectChoice.wrappedValue
            let choices = projectChoices.map { ws in
                AttachMenuItem(title: ws.displayName, image: "folder", checked: current == ws.id) { projectChoice.wrappedValue = ws.id }
            } + [AttachMenuItem(title: String(localized: "No project"), image: "tray", checked: current == nil) { projectChoice.wrappedValue = nil }]
            items.append(AttachMenuItem(title: String(localized: "Project"), image: "folder",
                                        subtitle: projectChoices.first { $0.id == current }?.displayName,
                                        disabled: !online, children: choices))
        }
        if app.settings.shows(.scheduledSend) {
            items.append(AttachMenuItem(title: String(localized: "Schedule a Send…"), image: "clock", disabled: !online || model.thread == nil) {
                scheduleShown = true
            })
        }
        items.append(AttachMenuItem(title: String(localized: "lead.mode", defaultValue: "Lead mode"), image: "point.3.connected.trianglepath.dotted",
                                    disabled: !online, startsGroup: true, checked: isLead) { leadMode.wrappedValue = !isLead })
        items.append(AttachMenuItem(title: String(localized: "lead.handoff.menu", defaultValue: "Hand Off…"), image: "arrowshape.turn.up.right",
                                    disabled: !online || leadContext == nil) { handOffShown = true })
        return items
    }

    private var projectChoices: [Workspace] {
        ThreadGrouping.ordered(app.projectWorkspaces, order: app.projectOrder, id: \.id, name: \.displayName)
    }
    private var projectChoice: Binding<String?> {
        Binding(get: {
            let id = model.workspaceId
            return app.projectWorkspaces.contains { $0.id == id } ? id : nil
        }, set: { id in
            Haptics.selection()
            Task { await app.setThreadProject(model.threadId, to: id) }
        })
    }

    /// The chat to the lead endpoints; none for a draft or Biny's own.
    private var leadContext: LeadContext? { personalChat ? nil : LeadContext.biny(model.threadId) }

    /// A lead chat: Lead mode on, or a new lead not yet sent.
    /// The server's word once it has answered; till then the draft's.
    private var isLead: Bool { !personalChat && (lead.links.map { $0.lead?.active == true } ?? model.startsLead) }
    /// Who the speaking capsule names: in a room, every member thinking now
    /// (they think at once); in a bot DM, its bot.
    private var botSpeakers: [BotAuthorMeta] {
        if app.bots.room(for: model.threadId) != nil { return app.bots.thinkingBots(in: model.threadId) }
        return app.bots.speakingBot(for: model.threadId).map { [$0] } ?? []
    }

    private var leadMode: Binding<Bool> {
        Binding(get: { isLead }, set: { on in
            Haptics.selection()
            model.startsLead = on && leadContext == nil
            if leadContext != nil {
                Task { await lead.setLeadMode(on) }
            }
        })
    }

    /// The header drawn in the page (`headerInPage`): back, the New
    /// Replies count, the title capsule, then the subagents' and the
    /// workspace's circles. The round glass of the list's header.
    private var pageHeader: some View {
        HStack(spacing: 8) {
            HeaderBack()
            backReplies
            // Never fixed-size: the row's own width bounds the capsule. Sized
            // at its ideal it took `inPageTitleRoom`, which before the pane
            // was measured is a flat 240pt — with two trailing circles wider
            // than a phone. The bar then widened the whole page, centred,
            // the pane measured that wider width and kept the room: the
            // composer and capsules ran off both edges for good (Discord: QC).
            titleButton.layoutPriority(1)
            Spacer(minLength: 0)
            if model.hasSubagentCalls {
                HeaderCircle(label: "Subagents", action: { showSubagents = true }) { Image(systemName: "person.2") }
            }
            if showsWorkspaceButton {
                HeaderCircle(label: "Workspace", action: { showWorkspace = true }) {
                    Image(systemName: "folder")
                        .overlay(alignment: .topTrailing) {
                            if model.workspace.hasChanges {
                                Circle().fill(Theme.accent).frame(width: 6, height: 6).offset(x: 3, y: -2)
                            }
                        }
                }
            }
        }
        .padding(.horizontal, Theme.Spacing.gutter)
        .padding(.top, 2)
        .padding(.bottom, 8)
    }

    /// The capsule's room in `pageHeader`: the row less its gutters, the
    /// back circle, the count beside it and each trailing circle, each
    /// with its gap.
    private var inPageTitleRoom: CGFloat {
        guard paneWidth > 0 else { return 240 }
        let circle: CGFloat = 44 + 8
        let used = Theme.Spacing.gutter * 2 + circle + 8 + CGFloat(trailingButtons) * circle
            + (otherUnseenReplies > 0 ? Self.repliesWidth : 0)
        return max(120, paneWidth - used)
    }

    /// The circle buttons on the bar's trailing side: the workspace's, and
    /// the subagents' once the chat has delegated.
    private var trailingButtons: Int { (showsWorkspaceButton ? 1 : 0) + (model.hasSubagentCalls ? 1 : 0) }

    /// The width this page will most likely have. One that starts out with it
    /// isn't run again once it is measured (PM-409).
    static var likelyPaneWidth: CGFloat { RailProbe.likelyWidth(last: lastPaneWidth) }
    static var lastPaneWidth: CGFloat?

    /// How wide the title capsule may be. It sits centred, so it gets twice
    /// the room left on the busier side: the back button on one, the
    /// trailing glass on the other — `trailingSide` with one circle in it,
    /// `trailingCircle` more for each one after (measured on an iPhone 17
    /// Pro Max: two circles' glass is 118pt, 20pt in from the edge). A room
    /// that counted one circle ran the capsule under the second once the
    /// chat had subagents (Been, iPhone 17 Pro Max: "然后就会叠在一起了").
    static func titleRoom(paneWidth: CGFloat, trailing: Int) -> CGFloat {
        guard paneWidth > 0 else { return 240 }
        let side = trailingSide + CGFloat(max(0, trailing - 1)) * trailingCircle
        return max(120, paneWidth - side * 2)
    }
    /// Kept for the back button, or for one trailing circle and the gap.
    static let trailingSide: CGFloat = 88
    /// Each trailing circle after the first, in the shared glass.
    static let trailingCircle: CGFloat = 60
    /// The New Replies dot and count beside the back button, with its gap.
    static let repliesWidth: CGFloat = 48

    /// A message sent here gets its reply read out (Read Biny's replies
    /// aloud), once the turn is over and her last words have landed (VoiceOut).
    private func readSpokenReply() {
        guard VoiceOut.shared.isAwaitingReply(thread: model.threadId) else { return }
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(400))
            guard !model.isGenerating else { return }
            VoiceOut.shared.turnEnded(thread: model.threadId, messages: model.messages,
                                      source: app.api.map { MacVoice(backend: $0.backend) })
        }
    }

    /// The rows the stack holds, with a few before them for the walks that
    /// read a row against the one before it (a stamp after a half-hour gap,
    /// a repeated recovery note). `body` runs on every streamed token, and
    /// its walks used to cover the whole conversation held: a personal chat
    /// left open for days holds thousands of agent turns, each regrouping
    /// its tool calls, and typing and scrolling lagged further every day
    /// (X: @123xtv03k). Rows above the stack aren't drawn, so nothing they
    /// say is needed.
    static func walked(_ messages: [ChatMessage], from start: Int) -> [ChatMessage] {
        Array(messages[max(0, min(start, messages.count) - walkContext)...])
    }
    static let walkContext = 8

    /// The personal look's "你拍了拍 Biny" lines, by the message each goes above.
    private func patsPlaced(_ walked: [ChatMessage]) -> PersonalPats.Placed {
        guard personalChat else { return .none }
        return PersonalPats.placed(walked, pats: PersonalPats.shared.dates(model.threadId))
    }

    /// How close to the end still counts as "at the bottom" (points).
    private static let bottomSlack: CGFloat = 48

    private var workspaceId: String? { model.thread?.artifactWorkspace }
    /// Always: the panel's Browser and Screen tabs need no project.
    private var showsWorkspaceButton: Bool { true }

    /// The agent is on the Mac's desktop right now: its newest tool call in
    /// this turn drives the computer (the computer-use tools, or the CLI).
    private var agentOnScreen: Bool {
        model.isGenerating && model.tail.onScreen
    }

    /// Float the Mac's screen over the chat while the agent works the desktop.
    private var showsScreenPIP: Bool {
        if DevFlags.screenPIP { return true }
        return agentOnScreen && !screenPIPDismissed && !showWorkspace
    }

    /// The agent is in the Mac's sidebar browser right now: its newest tool
    /// call in this turn opens or drives a page there (the Browser tools,
    /// or `biny iab` from the CLI). Chrome Relay (`biny browser`) is the
    /// user's own Chrome and never shows here.
    private var agentInBrowser: Bool {
        model.isGenerating && model.tail.inBrowser
    }

    /// Float the sidebar browser over the chat once the agent has opened a
    /// page there — and keep it after the turn, so the result can be reviewed.
    private var showsBrowserPIP: Bool {
        if DevFlags.browserPIP { return true }
        return browserPIPArmed && !browserPIPDismissed && !showWorkspace && !showsScreenPIP
    }

    /// Maximum messages in a single held exchange before releasing bottom hold.
    static let maxTailRows = 12
    /// Whether a send holds the new exchange at the top of the reading
    /// area. Not in the personal conversation: it reads like a messenger,
    /// where the newest message sits on the composer.
    static func holdsSentExchange(personal: Bool) -> Bool { !personal }

    /// The list's row key of message `id`: what a scroll to it targets
    /// (rows are keyed by send, RowKeys).
    private func rowKey(_ id: String) -> String { RowKeys.key(of: id, in: model.messages) }

    /// The marker `AssistantRow` puts where a reply's answer begins (the
    /// first text after its last thinking or tool row).
    static func answerAnchor(_ messageId: String) -> String { "answer-\(messageId)" }

    /// Re-runs the landing once the page has a loaded conversation.
    /// And once each fetch lands: a notification's landing waits for one
    /// requested after the tap.
    private var landingKey: String {
        "\(app.landOnAnswerThreadId == model.threadId)-\(model.loaded)-\(model.tail.count == 0)-\(model.freshAt?.timeIntervalSince1970 ?? 0)"
    }

    /// Whether an answer marker last laid out inside the reading area.
    static func answerOnScreen(_ y: CGFloat?, viewport: CGFloat) -> Bool {
        guard let y, viewport > 0 else { return viewport <= 0 }
        return y > -40 && y < viewport
    }

    /// Where `bottomBand` puts the composer: in a `safeAreaBar` on iOS
    /// 26.1+, which only takes touches inside its own frame.
    private static var composerInBar: Bool {
        if #available(iOS 26.1, *) { return true }
        return false
    }

    /// Space under the composer's field. Over the home indicator it rests
    /// on the safe area itself, as Messages' field does, rather than 8pt
    /// above it; on the keyboard, or a screen with no indicator, it keeps
    /// its 8pt. Beside a sidebar (regular width) it ends on the sidebar's
    /// search field's line instead (BottomLine), sunk into the band as
    /// that field is: an iPad's bar ends 16pt off the screen's edge in
    /// both columns. Beside a Duo's rail that line is the foot of the
    /// rail's tabs. Always from the window's inset, never a measured one.
    ///
    /// Whether the keyboard is up comes from the window's keyboard guide
    /// (KeyboardDocked), as the sidebar's search beside it asks: with a
    /// third-party keyboard on an iPad the two once disagreed and stood
    /// 12pt apart. Never from the chat's measured inset: that fed back
    /// (on iOS 27.0, as the keyboard went down the inset passed 50, the
    /// gap went 8 → 0, the band got 8pt shorter, the keyboard's overlap
    /// 8pt longer, the inset back over 50 — and with Back or Send holding
    /// the keyboard part way down, SwiftUI laid the page out for ever;
    /// Discord: Ian). The guide's window knows nothing of the page.
    private var composerBottomGap: CGFloat {
        let keyboard = DevFlags.keyboardInset > 0 || devKeyboard > 0 || keyboardDocked
        let home = Self.windowBottomInset
        let rest = BottomLine.applies(sizeClass, rail: rail) ? BottomLine.gap(homeInset: home, keyboard: false) : 0
        return !keyboard && home > 0 && home < 50 ? rest : 8
    }

    /// The key window's bottom safe area: the home indicator, never the keyboard.
    private static var windowBottomInset: CGFloat { BottomLine.homeInset }

    /// Back to the end of the conversation, floating just above the composer.
    /// In a bar (iOS 26.1+) it floats over the page instead: offset above
    /// the bar it drew but never got the tap, which went to the rows under
    /// it. Before 26.1 it rides on the band, whose fade would otherwise be
    /// drawn over it.
    @ViewBuilder
    private func toEndButton(inBand: Bool) -> some View {
        if inBand != Self.composerInBar {
            HStack(spacing: 8) {
                if model.composerMicShown, let mic = model.composerMic {
                    ComposerMicButton(actions: mic, held: model.composerMicHeld)
                }
                if showsHideKeyboard {
                    HideKeyboardButton(identifier: "chatHideKeyboard")
                }
                if !follow {
                    let showCount = !model.isGenerating && unseenBelow > 0
                    let labelText = model.isGenerating ? "Follow live reply" : showCount ? "Jump to \(unseenBelow) new" : "Scroll to bottom"
                    Button {
                        Haptics.selection()
                        unseenBelow = 0
                        withAnimation(Motion.snappy) { follow = true }
                        listController.scrollToBottom(animated: !reduceMotion)
                    } label: {
                        toEndButtonLabel(showCount: showCount)
                    }
                    .buttonStyle(.pressable)
                    .transition(.scale(scale: 0.6).combined(with: .opacity))
                    .accessibilityLabel(labelText)
                }
            }
            .animation(Motion.snappy, value: showsHideKeyboard)
            .animation(Motion.snappy, value: model.composerMicShown)
            .padding(.trailing, 16)
            // Its bottom 8pt above the band's top.
            .padding(.bottom, inBand ? 0 : 8)
            .offset(y: inBand ? -(36 + 8) : 0)
        }
    }

    /// An iPhone's keyboard has no key that puts it away, and a new chat
    /// (which opens with it up) has no conversation to tap or drag to let it
    /// go: a button over the composer's corner does, while the field is
    /// being typed in. Not with a hardware keyboard (nothing on screen to
    /// put away), nor over an iPad's docked keyboard, which has its own key.
    private var showsHideKeyboard: Bool {
        guard model.composerFocused else { return false }
        if UIDevice.current.userInterfaceIdiom != .pad { return HideKeyboardButton.shows }
        return GCKeyboard.coalesced == nil && !keyboardDocked
    }

    @ViewBuilder
    private func toEndButtonLabel(showCount: Bool) -> some View {
        let widened = showCount || model.isGenerating
        HStack(spacing: 5) {
            if model.isGenerating {
                BreathingDot(color: Theme.Text.primary.opacity(0.65), size: 6, breathing: !reduceMotion)
            }
            Image(systemName: "arrow.down")
                .font(.footnote.weight(.semibold))
            if showCount {
                Text("\(unseenBelow)")
                    .font(.caption.weight(.semibold).monospacedDigit())
            }
        }
        .foregroundStyle(Theme.Text.primary)
        .padding(.horizontal, widened ? 12 : 0)
        .frame(minWidth: 36, minHeight: 36)
        .floatingChrome(Capsule(), interactive: false)
        .contentShape(Capsule())
    }

    /// The running turn's capsules (how long it has worked, the subagents
    /// still out), on the scroll-to-end button's line at the other end
    /// (see toEndButton for the two homes).
    @ViewBuilder
    private func statusRow(inBand: Bool) -> some View {
        if !personalChat, inBand != Self.composerInBar {
            // A bot's own status is the one entry for a running bot turn
            // (the speaking capsule over the composer, with the pulse on its
            // room chip): the "Working 0:10" capsule beside it would say the
            // same thing, and count the same turn, a second time.
            let botSpeaking = app.bots.speakingBot(for: model.threadId) != nil || app.bots.room(for: model.threadId) != nil
            TurnStatusCapsules(model: model, hidesWorking: botSpeaking) { showSubagents = true }
                .padding(.leading, 16)
                .padding(.bottom, inBand ? 0 : 8)
                .offset(y: inBand ? -(36 + 8) : 0)
        }
    }

    var body: some View {
        BodyStats.chatPage &+= 1
        return chatBody
            .modifier(UnseenBelowModifier(
                follow: follow,
                count: model.tail.count,
                loaded: model.loaded,
                lastIsUser: model.tail.lastRole == .user,
                unseenBelow: $unseenBelow
            ))
    }

    @ViewBuilder
    private var chatScrollLayer: some View {
        // A long thread is held a page at a time: the rail marks every
        // message sent on its path (ThreadModel.fetchTurns), not only those.
        let railData = railMarksCache.compute(
            personalChat: personalChat,
            threadId: model.threadId,
            revision: model.userMarksRevision,
            messageCount: model.tail.count,
            earlierCount: model.earlierCount,
            allTurns: model.earlierCount > 0 ? model.allTurns : nil,
            messages: { [model] in model.messages }
        )
        let firstLoadedUserId = railData.firstLoadedUserId
        let marks = railData.marks
        let marksKey = railData.marksKey
        let _ = railReading.open(marks, atEnd: atBottom, firstLoadedId: firstLoadedUserId)
        let cellEnv = ChatCellEnvironment(
            app: app,
            model: model,
            lightbox: lightbox,
            personalChat: personalChat,
            openOnComputer: openOnComputer,
            herdrComputer: herdrComputer,
            citeJumper: citeJumper,
            holdSettledActivity: holdSettledActivity,
            botIM: botIM,
            openScreen: { showScreenFull = true }
        )
        let highlights = ChatListHighlights(
            flashedRow: flashedRow,
            impactRow: impactRow,
            impactToken: impactToken,
            markedRow: markedRow,
            citeMark: citeMark,
            sendRipple: ripple
        )
        ZStack(alignment: .bottom) {
            ChatListFeed(model: model) { messages, streamTick in
            ChatCollectionView(
                controller: listController,
                env: cellEnv,
                messages: messages,
                isGenerating: model.isGenerating,
                streamTick: streamTick,
                earlierCount: model.earlierCount,
                loadingEarlier: model.loadingEarlier,
                patDates: personalChat ? PersonalPats.shared.dates(model.threadId) : [],
                retryStatus: model.retryStatus,
                compacting: model.compaction == .running,
                lastError: model.lastError,
                unsent: model.unsentId != nil,
                stoppedSteerCount: model.stoppedUnprocessedSteerCount,
                closedGuides: BrowserGuide.Closed.shared.ids,
                highlights: highlights,
                statusExtraBottomInset: model.isGenerating && !personalChat ? 44 : 0,
                railHeld: railHeld,
                railGrip: railGrip,
                touchRipples: touchRipples,
                stillWater: stillWater,
                onLoadEarlier: {
                    Task { _ = await model.loadEarlier() }
                },
                onFollowChanged: { now in
                    if follow != now { withAnimation(Motion.snappy) { follow = now } }
                },
                onAtBottomChanged: { now in
                    if atBottom != now { withAnimation(Motion.snappy) { atBottom = now } }
                },
                onDraggingChanged: { now in
                    if dragging != now { dragging = now }
                },
                onViewportChanged: { v in
                    railReading.resize(v, marks: marks, atEnd: atBottom, firstLoadedId: firstLoadedUserId)
                },
                onPaneWidthChanged: { w in
                    Self.lastPaneWidth = w
                    if abs(paneWidth - w) > 0.5 { paneWidth = w }
                },
                onRailReport: { id, top in
                    railReading.report(id, top: top, marks: marks, atEnd: atBottom, firstLoadedId: firstLoadedUserId)
                }
            )
            }
            .ignoresSafeArea(.all)
            // Measure SwiftUI's combined safe area (topBand, bottomBand, navBar, keyboard, Duo rail)
            // without blocking touches. Must NOT apply `.ignoresSafeArea(.all)`: doing so consumes
            // the safe area insets before `.onGeometryChange` reads them, reporting zero insets and
            // letting the bottom composer overlap the last message.
            Color.clear
                .allowsHitTesting(false)
                .accessibilityHidden(true)
                .onGeometryChange(for: EdgeInsets.self) { $0.safeAreaInsets } action: { insets in
                    listController.safeArea = insets
                }
        }
        .background(Theme.Personal.page.ignoresSafeArea())
        .overlay {
            // Empty states sit in the middle of the reading area, not
            // at the top of an empty scroll view.
            Group {
                if model.tail.count == 0 {
                    if !model.loaded {
                        if let err = model.loadError {
                            ContentUnavailableView {
                                Label("Couldn't load", systemImage: "exclamationmark.triangle")
                            } description: {
                                Text(err)
                            } actions: {
                                Button("Try Again") { app.resume(); model.load() }
                                    .buttonStyle(.bordered)
                            }
                        } else {
                            LoadingHint(status: app.status)
                        }
                    } else {
                        EmptyThreadHint()
                    }
                }
            }
        }
        .turnRail(marks, reading: railReading, grip: railGrip, hold: { railHeld = $0 }) { id in
            railRevealTask?.cancel()
            railRevealTask = nil
            if model.isListed(id) {
                model.jump(to: id, top: true)
            } else {
                // Not held yet: earlier pages are read until it is.
                railRevealTask = Task { await model.reveal(id, pages: 100, top: true) }
            }
        }
        .task(id: personalChat || model.earlierCount == 0 ? "" : (model.tail.lastUserId ?? "-")) {
            if !personalChat { await model.fetchTurns() }
        }
        .modifier(TurnRailSync(marksKey: marksKey, atBottom: atBottom) {
            railReading.sync(marks, atEnd: atBottom, firstLoadedId: firstLoadedUserId)
        } onLeave: {
            railRevealTask?.cancel()
            railRevealTask = nil
        })
        // A sent message's wave runs up through the rows from the composer.
        .sendRippleHost(ripple)
        // A finger sliding over it leaves a wake through the rows.
        .touchRippleHost(touchRipples)
        .devRippleTimer { ripple = SendRipple(id: ripple.id &+ 1, origin: CGPoint(x: composerFrame.midX, y: composerFrame.minY)) }
        .onAppear {
            #if DEBUG
            ScrollStress.startIfAsked()
            #endif
        }
        .task(id: landingKey) {
            guard model.loaded, !model.messages.isEmpty else { return }
            let fromNotification = app.landOnAnswerThreadId == model.threadId
            if fromNotification, !model.isFresh(since: app.landOnAnswerAskedAt) { return }
            guard fromNotification || !landingChecked else { return }
            landingChecked = true
            guard fromNotification || ReadMarks.hasUnreadReply(model) else { return }
            try? await Task.sleep(for: .milliseconds(250))
            guard !Task.isCancelled else { return }
            if app.landOnAnswerThreadId == model.threadId { app.landOnAnswerThreadId = nil }
            if !fromNotification, (listController.userInteracted || dragging || !follow) { return }
            if !model.isGenerating, let last = model.messages.last, last.role == .assistant {
                listController.landOnAnswer(messageId: last.id, sendKey: rowKey(last.id))
            }
        }
        .onChange(of: model.jumpRequest) { _, request in
            guard let request, model.messages.contains(where: { $0.id == request.messageId }) else { return }
            markedRow = nil
            citeMark = nil
            listController.jump(
                to: request.messageId,
                sendKey: rowKey(request.messageId),
                top: request.top,
                animated: !reduceMotion
            )
            Task { @MainActor in
                try? await Task.sleep(for: .milliseconds(reduceMotion ? 60 : 320))
                guard model.jumpRequest == request else { return }
                impactRow = request.messageId
                impactToken &+= 1
                if request.top { return }
                if let cite = request.cite, Self.marksPassage(cite, in: model.messages.first(where: { $0.id == request.messageId })) {
                    markedRow = request.messageId
                    await CiteMark.play(cite, current: { model.jumpRequest == request }) { mark in
                        citeMark = mark
                        if mark == nil { markedRow = nil }
                    }
                    return
                }
                flashedRow = request.messageId
                try? await Task.sleep(for: .milliseconds(1060))
                if flashedRow == request.messageId { flashedRow = nil }
            }
        }
        .onChange(of: model.sendTick) { _, _ in
            ripple = SendRipple(id: ripple.id &+ 1, origin: CGPoint(x: composerFrame.midX, y: composerFrame.minY))
            listController.onSend(holdsExchange: Self.holdsSentExchange(personal: personalChat))
        }
        .onChange(of: model.turnEndTick) { _, _ in
            listController.onTurnEnd()
        }
    }

    private var chatContent: some View {
        chatScrollLayer
        .overlay {
            if showsScreenPIP {
                ScreenPIP(live: model.workspace.screen) {
                    showScreenFull = true
                } onClose: {
                    withAnimation(Motion.snappy) { screenPIPDismissed = true }
                }
                .transition(.scale(scale: 0.8).combined(with: .opacity))
            } else if showsBrowserPIP {
                BrowserPIP(live: model.workspace.browser, threadId: model.threadId) {
                    workspaceTab = .browser
                    showWorkspace = true
                } onClose: {
                    withAnimation(Motion.snappy) { browserPIPDismissed = true }
                }
                .transition(.scale(scale: 0.8).combined(with: .opacity))
            }
        }
        // Inside the safe area, so above the composer's bar.
        // Aligned to the composer's column, as on the band.
        .overlay(alignment: .bottom) {
            ZStack(alignment: .bottom) {
                statusRow(inBand: false)
                    .frame(maxWidth: .infinity, alignment: .leading)
                // A long conversation takes seconds to copy (1,669 messages:
                // 13 s): say it is on its way once the menu has closed
                // (Discord: Taichi94).
                if model.branching {
                    BranchingCapsule()
                        .padding(.bottom, 8)
                        .transition(.opacity.combined(with: .scale(scale: 0.95)))
                }
                toEndButton(inBand: false)
                    .frame(maxWidth: .infinity, alignment: .trailing)
            }
            .readableColumn()
            .animation(Motion.snappy, value: model.branching)
        }
        .onChange(of: agentInBrowser) { _, now in
            if now, !browserPIPArmed { withAnimation(Motion.snappy) { browserPIPArmed = true } }
        }
        .leadLinks(lead, context: leadContext, allowsLeadMode: true, sheetShown: $leadShown)
        .leadHandOff(context: leadContext, isPresented: $handOffShown)
        .sheet(isPresented: $scheduleShown) {
            ScheduledSendSheet(current: model.thread?.scheduledSend, schedule: { text, at in
                await app.setScheduledSend(model.threadId, text: text, at: at)
            }, cancel: {
                Task { await app.setScheduledSend(model.threadId, text: nil) }
            })
        }
        .legion(legion, context: personalChat ? nil : LegionContext.biny(model.threadId), sheetShown: $legionShown)
        .bottomBand(page: Theme.Personal.page) {
            VStack(spacing: 8) {
                // The squad this chat is in, over the composer; it says
                // more than the threads it leads, so it stands for them.
                if !personalChat, legion.shows, let v = legion.view {
                    LegionBar(view: v) { legionShown = true }
                        .padding(.horizontal, Theme.Spacing.gutter)
                        .transition(.floatUp)
                } else if !personalChat, lead.showsStrip, let links = lead.links {
                    // The threads this chat leads, over the composer.
                    LeadStrip(links: links) { leadShown = true }
                        .padding(.horizontal, Theme.Spacing.gutter)
                        .transition(.floatUp)
                }
                if !personalChat, let send = model.thread?.scheduledSend {
                    ScheduledSendStrip(send: send, edit: { scheduleShown = true }, sendNow: {
                        Task { await app.setScheduledSend(model.threadId, text: send.text) }
                    }, cancel: {
                        Task { await app.setScheduledSend(model.threadId, text: nil) }
                    })
                    .padding(.horizontal, Theme.Spacing.gutter)
                    .transition(.floatUp)
                }
                // Who is speaking, over the composer: one capsule for a bot
                // room and for a bot DM alike. A room's member chips only
                // carry the pulse, and the turn's own timer capsule stays
                // hidden while a bot speaks (TurnStatusCapsules.hidesWorking),
                // so there is one status entry and one clock on screen.
                if model.isGenerating, !botSpeakers.isEmpty {
                    BotSpeakingCapsule(
                        speakers: botSpeakers,
                        startedAt: TurnStatusCapsules.turnStart(model.messages)
                    )
                    .transition(.opacity)
                }
                // A background run of Biny's waiting on Allow / Deny (Discord: fan).
                if personalChat {
                    PersonalRunApprovals(mainId: model.threadId)
                        .padding(.horizontal, Theme.Spacing.gutter)
                }
                // Sunk (a negative gap), the composer rests on a shallower safe
                // area (below) with nothing under it.
                ComposerView(model: model, bottomGap: max(0, composerBottomGap), placeholder: isLead ? Lead.placeholder : nil,
                             more: personalChat ? nil : { composerMoreItems() })
                    .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { composerFrame = $0 }
            }
            .animation(Lead.enter, value: lead.showsStrip)
            .animation(Lead.enter, value: legion.shows)
            .animation(Lead.enter, value: model.thread?.scheduledSend)
            .animation(Lead.enter, value: personalChat ? app.personalRunApprovals(mainId: model.threadId).map(\.requestId) : [])
            .readableColumn()
            // On the band, not the scroll view: there the band's fade
            // is drawn over it and dims its lower half.
            .overlay(alignment: .topTrailing) { toEndButton(inBand: true) }
            .overlay(alignment: .topLeading) { statusRow(inBand: true) }
        }
        .overlay { ChristmasSnow(model: model) }
        // A send's words fly from the composer to their bubble, over both.
        .overlay {
            SendFlightLayer(flight: model.flight, bubble: SendFlightBubble(inset: CGSize(width: 15, height: 10), radius: 20, fill: Theme.Personal.glassLight)) { words in
                MentionWords(segments: [.text(words)])
                    .font(.message)
                    .foregroundStyle(Theme.Personal.ink)
            }
            .ignoresSafeArea()
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if DevFlags.keyboardInset > 0 || devKeyboard > 0 { Color.clear.frame(height: max(DevFlags.keyboardInset, devKeyboard)) }
        }
        // Sunk into the home indicator's strip, the chat's safe area ends on
        // BottomLine instead of the window's: the band's bar sits on it, its
        // frame reaching as low as its glass. On iOS 26.1+ a bar takes
        // touches only inside the safe area it rests on, so a composer
        // pushed past it (ignoring the safe area, or a negative padding)
        // looked right and left its lowest 4pt dead. The keyboard is read
        // from the window (KeyboardDocked), so this can't flip the gap back.
        .safeAreaPadding(.bottom, composerBottomGap < 0 ? max(0, Self.windowBottomInset + composerBottomGap) : 0)
        .ignoresSafeArea(.container, edges: composerBottomGap < 0 ? .bottom : [])
        .modifier(KeyboardDocked(docked: $keyboardDocked))
        .background { if OrientationLock.isDuo { RailProbe(rail: $rail) } }
        #if DEBUG
        .onReceive(NotificationCenter.default.publisher(for: .binyDevComposerFocus)) { note in
            guard DevFlags.fakeKeyboard > 0 else { return }
            withAnimation(.spring(duration: 0.35, bounce: 0)) { devKeyboard = (note.object as? Bool) == true ? DevFlags.fakeKeyboard : 0 }
        }
        #endif
    }

    private var chatBody: some View {
        chatContent
        .environment(lightbox)
        .onAppear { [model] in
            lightbox.gallery = {
                model.messages.flatMap { $0.parts }
                    .filter { $0.kind == .file && ($0.mediaType ?? "").hasPrefix("image/") }
                    .compactMap(\.url)
            }
        }
        .environment(model)
        .environment(model.workspace)
        .environment(model.flight)
        .fullScreenCover(isPresented: $showScreenFull) {
            ScreenFullView(live: model.workspace.screen) { showScreenFull = false }
        }
        .fullScreenCover(item: $lightbox.item) { item in
            ImageLightboxView(item: item, dismiss: { lightbox.item = nil }, onEdit: applyImageEdit)
                .presentationBackground(.clear)
        }
        // Biny's own conversation shows her, not a title.
        .navigationTitle(personalChat ? "" : ChatThread.displayTitle(model.title))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if !headerInPage {
                // ChatGPT-style: the title is the model switch. Biny's own
                // conversation has her at the top instead. The capsule is its
                // own glass: no shared bar platter behind it.
                //
                // On a phone it is a leading item, beside the back button, not
                // the principal one: during a back swipe the bar's items hold
                // still and fade while the principal slides off with the page,
                // so the capsule left the back button behind and ran under the
                // trailing glass (Discord: Been, "< 键貌似被分离出来了"). As a
                // leading item the back button, capsule and trailing glass go
                // together, and the capsule is inset to the bar's middle
                // (placedTitle). A leading item is offered next to no
                // width, so the capsule takes its own (still capped by the
                // room), and an empty principal keeps the bar from drawing the
                // navigation title as text there.
                ToolbarItem(placement: .topBarLeading) { backReplies }
                if #available(iOS 26.0, *) {
                    ToolbarItem(placement: titleOnLeading ? .topBarLeading : .principal) { if !personalChat { placedTitle } }
                        .sharedBackgroundVisibility(.hidden)
                } else {
                    ToolbarItem(placement: titleOnLeading ? .topBarLeading : .principal) { if !personalChat { placedTitle } }
                }
                if titleOnLeading && !personalChat {
                    ToolbarItem(placement: .principal) { Color.clear.frame(width: 1, height: 1).accessibilityHidden(true) }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    // Only once the chat has delegated: most never do.
                    if model.hasSubagentCalls {
                        Button {
                            Haptics.selection()
                            showSubagents = true
                        } label: {
                            Image(systemName: "person.2")
                        }
                        .accessibilityLabel("Subagents")
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    if showsWorkspaceButton {
                        Button {
                            Haptics.selection()
                            showWorkspace = true
                        } label: {
                            Image(systemName: "folder")
                                .overlay(alignment: .topTrailing) {
                                    // A quiet dot once this chat has written files.
                                    if model.workspace.hasChanges {
                                        Circle().fill(Theme.accent).frame(width: 6, height: 6).offset(x: 3, y: -2)
                                    }
                                }
                        }
                        .accessibilityLabel("Workspace")
                    }
                }
            }
        }
        .toolbar(headerInPage ? .hidden : .automatic, for: .navigationBar)
        // …and a hidden bar takes the edge swipe back with it: keep it.
        .background { if headerInPage { EdgeSwipeBack().frame(width: 0, height: 0) } }
        .topBand {
            if headerInPage || app.bots.room(for: model.threadId) != nil {
                VStack(spacing: 6) {
                    if headerInPage { pageHeader }
                    if let room = app.bots.room(for: model.threadId) {
                        BotRoomBannerView(room: room)
                    }
                }
            }
        }
        .sheet(isPresented: $showModelPicker) { ModelPickerView(threadId: model.thread?.id, threadModel: model.thread?.model, threadEffort: model.thread?.reasoningEffort, threadFast: model.thread?.fastMode) }
        .renameThreadSheet($rename)
        .sheet(isPresented: $showSubagents) { SubagentListSheet(threadId: model.threadId).environment(model) }
        .pageSheet(isPresented: $showWorkspace, onDismiss: { workspaceTab = DevFlags.workspaceTab }) {
            WorkspaceSheet(ws: model.workspace, tab: $workspaceTab, onImageEdit: applyWorkspaceImageEdit)
        }
        .task(id: workspaceId) {
            model.workspace.bind(workspaceId: workspaceId)
            await model.workspace.loadChanges()
        }
        .onChange(of: model.workspace.openRequest) { _, req in
            if req != nil, !showWorkspace { showWorkspace = true }
        }
        .onChange(of: model.workspace.sheetRequested, initial: true) { _, asked in
            guard asked else { return }
            model.workspace.sheetRequested = false
            showWorkspace = true
        }
        .onChange(of: model.isGenerating) { _, generating in
            // The turn just ended: pick up whatever it wrote.
            if !generating { Task { await model.workspace.loadChanges() } }
            if !generating { readSpokenReply() }
            // A closed thumbnail stays closed for the turn, not for good.
            if generating {
                screenPIPDismissed = false
                browserPIPDismissed = false
                // The last turn's page is old news; it comes back if this
                // turn opens one.
                browserPIPArmed = false
            }
        }
        .onAppear {
            Log.chat.info("chat view appear \(model.threadId) messages=\(model.messages.count) loaded=\(model.loaded)")
            lease.bind(model, app: app)
            app.attach(model)
            app.visibleThread = model
            Task { @MainActor in
                try? await Task.sleep(for: .milliseconds(400))
                listController.logLayout("settled")
            }
        }
        .onChange(of: app.connectionGeneration) { _, _ in
            // A new link while this page is up: own the registry slot again
            // so events reach it, and fetch what the old link never delivered.
            app.attach(model)
            if model.needsLoad { model.load() }
        }
        .onChange(of: scenePhase) { _, phase in
            // Leaving the app on this page counts as having seen its reply.
            if phase == .background {
                ReadMarks.markSeen(model)
            }
        }
        // A reply the Mac posts whole after the turn (or with none running).
        .onChange(of: model.tail.lastId) { _, _ in
            if !model.isGenerating { readSpokenReply() }
        }
        .onDisappear {
            Log.chat.info("chat view disappear \(model.threadId) messages=\(model.messages.count)")
            // Leaving the conversation ends her reading (and the wait for one).
            VoiceOut.shared.leave(thread: model.threadId)
            ReadMarks.markSeen(model)
            if app.visibleThread === model { app.visibleThread = nil }
            // Not released here: a page pushed over this one (a session
            // chip, a thread link) hides it too, and a release made the
            // parent build a fresh, empty model, so Back landed at the end
            // instead of the reader's place. The lease lets go when the
            // page itself goes.
        }
        .onChange(of: ObjectIdentifier(model)) { _, _ in
            lease.bind(model, app: app)
            app.attach(model)
            // The page kept, another chat in it (the New Replies dot beside
            // Back opens its one chat in place): that chat is the one being
            // read now. Left as the one before, its reply stayed under New
            // Replies after it was read (Discord: Been).
            app.visibleThread = model
            railReading.reset()
            listController.onThreadSwitched()
            follow = true
            atBottom = true
            landingChecked = false
            unseenBelow = 0
        }
        .task {
            #if DEBUG
            if ProcessInfo.processInfo.environment["BINY_DEV_SCREEN"] == "models" { showModelPicker = true }
            if ProcessInfo.processInfo.environment["BINY_DEV_SCREEN"] == "workspace" { showWorkspace = true }
            if let file = ProcessInfo.processInfo.environment["BINY_DEV_OPEN_FILE"], !file.isEmpty {
                try? await Task.sleep(for: .seconds(2))
                model.workspace.openRequest = .file(file)
            }
            if DevFlags.screenFull { showScreenFull = true }
            if !DevFlags.subagents.isEmpty { showSubagents = true }
            if DevFlags.annotate { await devOpenAnnotator() }
            #endif
        }
    }

    /// Annotate & Edit from the lightbox: the marked-up image goes into
    /// the Mac's gallery cache and a message asks the AI to edit it there,
    /// the same message the desktop sends, so both apps show the card.
    private func applyImageEdit(_ result: ImageAnnotation.Result) async throws {
        try await sendImageEdit(result) { lightbox.item = nil }
    }

    /// Same edit from an image opened in the workspace sheet (a file the
    /// agent wrote, say): the sheet closes so the message is seen going out.
    private func applyWorkspaceImageEdit(_ result: ImageAnnotation.Result) async throws {
        try await sendImageEdit(result) { showWorkspace = false }
    }

    /// Upload the marked-up image and send the edit instruction as a message,
    /// closing whatever presented the annotator once the upload is in.
    private func sendImageEdit(_ result: ImageAnnotation.Result, close: @MainActor () -> Void) async throws {
        guard let api = app.api else { throw APIError(status: 0, message: String(localized: "Not connected to the computer.")) }
        let uploaded = try await api.uploadImage(result.data, mediaType: result.mediaType)
        let text = ImageEditInstruction.build(marks: result.marks, note: result.note, sourcePath: uploaded.filePath)
        Haptics.notify(.success)
        close()
        await model.send(text: text, files: [(mediaType: result.mediaType, dataURL: uploaded.url, filename: result.filename)])
    }

    #if DEBUG
    /// Wait for the thread's first image, then open it already annotating.
    private func devOpenAnnotator() async {
        for _ in 0..<40 {
            if let url = model.messages.lazy.flatMap(\.parts).first(where: { $0.kind == .file && ($0.mediaType ?? "").hasPrefix("image/") })?.url,
               let image = await ImageCache.shared.image(for: url, api: app.api) {
                lightbox.show(image, url: url, annotating: true)
                return
            }
            try? await Task.sleep(for: .milliseconds(250))
        }
    }
    #endif
}

/// Whether the system keyboard is on screen, fed by its show/hide notifications.
@MainActor @Observable
final class KeyboardPresence {
    static let shared = KeyboardPresence()
    @ObservationIgnored private(set) var visible = false
    /// Keys on the screen: a shown keyboard taller than the bar a hardware
    /// keyboard leaves. Read from the keyboard's own frame, never from
    /// GCKeyboard: a keyboard the system counts as connected (the
    /// simulator's Mac keyboard a second after launch, a paired one) says
    /// nothing about whether keys are on the screen, and asking it kept the
    /// hide-keyboard button away while they were.
    private(set) var softwareKeys = false
    @ObservationIgnored private var tokens: [NSObjectProtocol] = []

    func start() {
        guard tokens.isEmpty else { return }
        let center = NotificationCenter.default
        tokens.append(center.addObserver(forName: UIResponder.keyboardWillShowNotification, object: nil, queue: .main) { note in
            let height = Self.height(note)
            MainActor.assumeIsolated {
                KeyboardPresence.shared.visible = true
                KeyboardPresence.shared.set(height: height)
            }
        })
        tokens.append(center.addObserver(forName: UIResponder.keyboardWillChangeFrameNotification, object: nil, queue: .main) { note in
            let height = Self.height(note)
            MainActor.assumeIsolated {
                guard KeyboardPresence.shared.visible else { return }
                KeyboardPresence.shared.set(height: height)
            }
        })
        tokens.append(center.addObserver(forName: UIResponder.keyboardWillHideNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated {
                KeyboardPresence.shared.visible = false
                KeyboardPresence.shared.set(height: 0)
            }
        })
    }

    private func set(height: CGFloat) {
        let keys = height > 120
        if keys != softwareKeys { softwareKeys = keys }
    }

    /// How much of the screen the keyboard's end frame covers.
    nonisolated private static func height(_ note: Notification) -> CGFloat {
        guard let frame = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect else { return 0 }
        let screen = (note.object as? UIScreen)?.bounds ?? frame
        return frame.intersection(screen).height
    }
}

/// Resigns the first responder only while the keyboard is up. A tap anywhere in
/// the conversation calls this; sending resignFirstResponder with no keyboard
/// shown made iOS 27 scroll the conversation to whatever took over (Been: "点屏幕
/// 的任何位置都会飞", only when the last reply ends in selectable markdown).
@MainActor
func hideKeyboard() {
    KeyboardPresence.shared.start()
    guard KeyboardPresence.shared.visible else { return }
    UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
}

/// The round button over a composer's trailing corner that puts the
/// keyboard away: an iPhone's keyboard has no key for it, and a new chat
/// (which opens with it up) has no conversation to tap or drag to let it go.
/// Biny's chats, an agent's chat and a new agent chat all wear the same one.
struct HideKeyboardButton: View {
    var size: CGFloat = 36
    var identifier = "hideKeyboard"

    var body: some View {
        Button {
            Haptics.selection()
            hideKeyboard()
        } label: {
            Image(systemName: "keyboard.chevron.compact.down")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Theme.Text.primary)
                .frame(width: size, height: size)
                .floatingChrome(Circle(), interactive: false)
                .contentShape(Circle())
        }
        .buttonStyle(.pressable)
        .transition(.scale(scale: 0.9, anchor: .bottom).combined(with: .opacity))
        .accessibilityLabel("Hide Keyboard")
        .accessibilityIdentifier(identifier)
    }

    /// While a phone's keys are on the screen (KeyboardPresence). Not with a
    /// hardware keyboard (nothing on screen to put away), nor on an iPad,
    /// whose keyboard has its own key.
    static var shows: Bool {
        UIDevice.current.userInterfaceIdiom != .pad && KeyboardPresence.shared.softwareKeys
    }
}

@MainActor
private final class TurnRailMarksCache {
    struct Result {
        let marks: [TurnRailMark]
        let firstLoadedUserId: String?
        let marksKey: TurnRailMarksKey
    }

    private var lastPersonal = false
    private var lastThreadId = ""
    private var lastRevision = -1
    private var lastCount = -1
    private var lastEarlierCount = -1
    private var lastAllTurns: [TurnRailMark]?
    private var cached = Result(marks: [], firstLoadedUserId: nil, marksKey: TurnRailMarksKey([]))

    func compute(
        personalChat: Bool,
        threadId: String,
        revision: Int,
        messageCount: Int,
        earlierCount: Int,
        allTurns: [TurnRailMark]?,
        // Read only when the marks change: reading it in the page's body
        // would re-run the body on every streamed delta.
        messages: () -> [ChatMessage]
    ) -> Result {
        if personalChat {
            if lastPersonal { return cached }
            lastPersonal = true
            cached = Result(marks: [], firstLoadedUserId: nil, marksKey: TurnRailMarksKey([]))
            return cached
        }
        if !lastPersonal,
           threadId == lastThreadId,
           revision == lastRevision,
           messageCount == lastCount,
           earlierCount == lastEarlierCount,
           allTurns == lastAllTurns {
            return cached
        }
        let loadedMarks = messages().compactMap { m -> TurnRailMark? in
            guard m.role == .user, !m.id.isEmpty else { return nil }
            return TurnRailMark(id: m.id, text: m.plainText)
        }
        let merged = TurnRailMark.merged(loadedMarks, all: earlierCount > 0 ? allTurns : nil)
        let res = Result(marks: merged, firstLoadedUserId: loadedMarks.first?.id, marksKey: TurnRailMarksKey(merged))
        lastPersonal = false
        lastThreadId = threadId
        lastRevision = revision
        lastCount = messageCount
        lastEarlierCount = earlierCount
        lastAllTurns = allTurns
        cached = res
        return res
    }
}

/// The title drawn in the middle of the bar though it is a leading item (it
/// travels with the back button): moved from where its slot starts by what
/// centres it (Discord: Alex, "标题要居中显示").
///
/// The slot's place is read across the screen, so it changes with every frame
/// of a push and of a back swipe. Kept here, that moves the title and nothing
/// else; in the page's state it ran the whole page, its composer and its list
/// again each time (PM-409).
struct CentredInBar: ViewModifier {
    let paneWidth: CGFloat
    @State private var width: CGFloat = 0
    @State private var slotX: CGFloat = 0

    func body(content: Content) -> some View {
        content
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
            // An offset, not padding: the bar gives a leading item no more
            // width than its own, and a wider one is dropped. Read the slot
            // outside the offset, or it moves what it measures.
            .offset(x: slotX > 0 ? max(0, (paneWidth - width) / 2 - slotX) : 0)
            .onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).minX } action: { slotX = $0 }
    }
}

/// The round glass of the header drawn in the page.
private struct HeaderCircle<Glyph: View>: View {
    let label: LocalizedStringKey
    let action: () -> Void
    @ViewBuilder let glyph: Glyph

    var body: some View {
        Button {
            Haptics.selection()
            action()
        } label: {
            glyph
                .font(.system(size: 17, weight: .medium))
                .foregroundStyle(Theme.Personal.ink)
                .frame(width: 44, height: 44)
                .personalGlass(Circle())
                .contentShape(Circle())
        }
        .buttonStyle(.pressable)
        .accessibilityLabel(label)
    }
}

/// Views of their own for `dismiss`: it is a new value as the page comes in
/// and as it leaves, and whoever reads it runs again (PM-409).
private struct HeaderBack: View {
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        HeaderCircle(label: "Back", action: { dismiss() }) { Image(systemName: "chevron.left") }
    }
}

/// How many other chats finished a reply, beside the back button.
private struct NewRepliesButton: View {
    /// Handed in: in the bar the environment can come late (EnvironmentTrapTests).
    let app: AppModel
    let ids: [String]
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        let n = ids.count
        Button {
            Haptics.selection()
            if n == 1, let only = ids.first {
                app.markReplySeen(only)
                app.open(threadId: only)
            } else {
                app.revealRepliesTick &+= 1
                dismiss()
            }
        } label: {
            HStack(spacing: 4) {
                Circle().fill(Theme.accent).frame(width: 7, height: 7)
                Text(n > 99 ? "99+" : "\(n)")
                    .font(.subheadline.weight(.semibold))
                    .monospacedDigit()
                    .foregroundStyle(Theme.accent)
            }
        }
        .accessibilityLabel(String(localized: "\(n) new replies"))
    }
}

private struct TurnRailSync: ViewModifier {
    let marksKey: TurnRailMarksKey
    let atBottom: Bool
    let sync: () -> Void
    let onLeave: () -> Void

    func body(content: Content) -> some View {
        content
            .onChange(of: atBottom) { sync() }
            .onChange(of: marksKey, initial: true) { sync() }
            .onDisappear { onLeave() }
    }
}

/// The spinner says why it is spinning once the link is the reason: a
/// page that waits on a tunnel still being dialled must not look hung.
private struct LoadingHint: View {
    let status: ConnectionStatus

    var body: some View {
        VStack(spacing: 10) {
            ProgressView()
            switch status {
            case .connecting:
                Text("Connecting to your computer…").font(.footnote).foregroundStyle(.secondary)
            case .offline(let msg):
                Text(msg).font(.footnote).foregroundStyle(.secondary)
            case .online, .unpaired:
                EmptyView()
            }
        }
    }
}

private struct EmptyThreadHint: View {
    var body: some View {
        VStack(spacing: 8) {
            Image(systemName: "bubble.left.and.bubble.right").font(.title2).foregroundStyle(.tertiary)
            Text("Ask your computer anything.").font(.subheadline).foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity)
    }
}

/// While a reply has no parts yet (or while an upstream retry is in progress):
/// the desktop's thinking orb beside either a shimmering "Thinking…" or the
/// live amber retry countdown status. `compacting`: the context is being
/// compacted, which is what the wait is for.
struct ThinkingIndicator: View {
    var retry: RetryStatus? = nil
    var compacting = false

    var body: some View {
        if let retry, !compacting {
            TimelineView(.explicit(retry.countdownSchedule())) { ctx in
                let label = retry.formattedLabel(now: ctx.date)
                HStack(spacing: 8) {
                    ThinkingOrb(size: 16)
                    Text(label)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(Theme.Personal.ochre)
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
                .padding(.vertical, 4)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(label)
            }
        } else {
            HStack(spacing: 8) {
                ThinkingOrb(size: 16)
                Text(compacting ? "Compacting the conversation…" : "Thinking…")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(Theme.Text.secondary)
                    .lineLimit(1)
                    .shimmer(active: true)
            }
            .padding(.vertical, 4)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(compacting ? "Compacting the conversation…" : "Thinking")
        }
    }
}

struct StoppedSteersRow: View {
    let count: Int
    let send: () -> Void
    let dismiss: () -> Void

    var body: some View {
        HStack(alignment: .center, spacing: 8) {
            Image(systemName: "exclamationmark.circle")
                .foregroundStyle(Theme.Personal.ochre)
            Group {
                if count == 1 {
                    Text("1 steering message had not reached the model")
                } else {
                    Text("\(count) steering messages had not reached the model")
                }
            }
            .font(.subheadline)
            .foregroundStyle(.secondary)
            Spacer(minLength: 8)
            Button {
                Haptics.impact(.light)
                send()
            } label: {
                Text("Send to model")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.accent)
            }
            .buttonStyle(.plain)
            Button {
                Haptics.selection()
                dismiss()
            } label: {
                Image(systemName: "xmark")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(Theme.Text.secondary)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Dismiss")
        }
        .padding(12)
        .background(Theme.Surface.code, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .padding(.horizontal, Theme.Spacing.gutter)
    }
}

struct ErrorRow: View {
    let text: String
    /// An unsent message: back into the composer, or dropped.
    var edit: (() -> Void)? = nil
    var delete: (() -> Void)? = nil
    let retry: () -> Void
    @State private var confirmingDelete = false
    @State private var detailsOpen = false
    @State private var copied = false

    var body: some View {
        let split = ErrorDisclosure.split(text)
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top, spacing: 8) {
                Image(systemName: "exclamationmark.circle").foregroundStyle(Theme.Text.destructive)
                VStack(alignment: .leading, spacing: 4) {
                    Text(split.headline).font(.subheadline).foregroundStyle(.secondary)
                    if let detail = split.detail {
                        HStack(spacing: 12) {
                            Button {
                                Haptics.selection()
                                withAnimation(Motion.snappy) { detailsOpen.toggle() }
                            } label: {
                                Text(detailsOpen ? "Hide details" : "Details")
                                    .font(.caption.weight(.medium))
                                    .foregroundStyle(Theme.Text.secondary)
                            }
                            .buttonStyle(.plain)
                            if detailsOpen {
                                Button {
                                    UIPasteboard.general.string = detail
                                    Haptics.selection()
                                    copied = true
                                    Task { @MainActor in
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
                    }
                }
                Spacer()
                HStack(spacing: 18) {
                    if let edit {
                        Button {
                            Haptics.selection()
                            edit()
                        } label: { Image(systemName: "pencil") }
                        .accessibilityLabel("Edit")
                    }
                    if delete != nil {
                        Button { confirmingDelete = true } label: { Image(systemName: "trash") }
                            .foregroundStyle(Theme.Text.destructive)
                            .accessibilityLabel("Delete")
                    }
                    Button("Retry", action: retry)
                }
                .font(.subheadline.weight(.semibold))
                .buttonStyle(.borderless)
            }
            if detailsOpen, let detail = split.detail {
                Text(detail)
                    .font(.system(.caption, design: .monospaced))
                    .foregroundStyle(Theme.Text.secondary)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(8)
                    .background(Theme.Text.primary.opacity(0.04), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 8, style: .continuous)
                            .strokeBorder(Theme.Text.primary.opacity(0.1), lineWidth: 0.5)
                    )
            }
        }
        .confirmationDialog("Delete this message?", isPresented: $confirmingDelete, titleVisibility: .visible) {
            Button("Delete", role: .destructive) {
                Haptics.impact(.medium)
                delete?()
            }
        }
        .padding(12)
        .background(Theme.Surface.code, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .padding(.horizontal, Theme.Spacing.gutter)
    }
}

/// Mutable scroll bookkeeping that must not invalidate the view.
final class ScrollMemo {
    var minY: CGFloat = 0
    var maxY: CGFloat = 0
    var insetTop: CGFloat = 0
    var insetBottom: CGFloat = 0
    /// Last frame ended within `bottomSlack` of the end.
    var near = true
    /// Last frame had the end above the viewport's bottom (bounce).
    var overscrolled = false
    /// Until then the page moves because the reading area was resized (the
    /// keyboard coming or going resizes the hold), not because the reader
    /// pulled it.
    var resizedUntil = Date.distantPast
    /// The scroll view is moving on its own account (a finger, a fling, a
    /// programmatic scroll). iOS 18+ only; older systems never set it.
    var scrolling = false
    /// Diagnostics: moves nobody asked for, logged so a phone we cannot
    /// run (iOS 27) can show us what its layout did. Capped per view.
    var jumpLogs = 0
    var quietSince = Date.distantFuture
    /// The rows on screen (iOS 18+), so a page that changes width can put
    /// the same row back at the top.
    var anchor = ResizeAnchor()
    /// Rows showing any sliver on screen (iOS 18+).
    var shown: Set<String> = []
    /// Current scroll-view generation; teardown callbacks from older generations
    /// are ignored so they cannot remove newly visible rows from `shown`.
    var shownGeneration = 0
    /// Whether this ChatView is currently on screen.
    var onScreen = false
    /// Rows reported visible by the scroll target layout.
    var visibleTargets: Set<String> = []
    /// Underlying UIScrollView for a 1pt offset nudge when a lazy stack stalls.
    weak var scrollView: UIScrollView?
    /// Whether the reader has touched/scrolled this visit (blocks late auto-landing).
    var userInteracted = false
    var interactionGen = 0
    /// Consecutive blank-page rebuilds without any row appearing.
    var fruitlessRebuilds = 0
    /// The last time a blank page was rebuilt.
    var rebuiltAt = Date.distantPast
    /// A pending look for a blank page.
    var blankCheck: Task<Void, Never>?
    var anyRowShown: Bool { !shown.isEmpty || !visibleTargets.isEmpty }
    func noteUserInteraction() {
        userInteracted = true
        interactionGen &+= 1
    }
    /// Records row visibility for `generation`. Returns true when the last
    /// visible row of the active generation just left the screen.
    @discardableResult
    func row(_ key: String, shown on: Bool, generation: Int? = nil) -> Bool {
        if let generation, generation != shownGeneration { return false }
        if on {
            shown.insert(key)
            fruitlessRebuilds = 0
            return false
        }
        return shown.remove(key) != nil && shown.isEmpty
    }
    func setVisibleTargets(_ ids: [String], generation: Int? = nil) {
        if let generation, generation != shownGeneration { return }
        visibleTargets = Set(ids)
        if !visibleTargets.isEmpty { fruitlessRebuilds = 0 }
    }
    func resetShown(generation: Int) {
        shownGeneration = generation
        shown.removeAll()
        visibleTargets.removeAll()
    }
    func atRestEnd(viewport: CGFloat) -> Bool {
        viewport > 0 && maxY - viewport <= 4
    }
    /// A 1pt scroll offset bounce, clamped to the scrollable range, to make
    /// an unrealized SwiftUI LazyVStack re-measure at the current offset.
    @MainActor
    func nudgeScrollView() {
        guard let s = scrollView else { return }
        let top = -s.adjustedContentInset.top
        let bottom = max(top, s.contentSize.height + s.adjustedContentInset.bottom - s.bounds.height)
        let y = min(max(s.contentOffset.y, top), bottom)
        let step: CGFloat = y + 1 <= bottom ? 1 : -1
        s.setContentOffset(CGPoint(x: s.contentOffset.x, y: y + step), animated: false)
        s.setContentOffset(CGPoint(x: s.contentOffset.x, y: y), animated: false)
        s.layoutIfNeeded()
    }
    var widthRound = 0
    /// A `pinSoon` waiting for the next main-actor turn, and whether any
    /// of the changes that asked for it wanted it animated.
    var pinQueued = false
    var pinAnimated = false
    /// Until then a pin glides like the send's own: the keyboard going
    /// down re-sizes the hold on every frame of a send, and a re-pin that
    /// jumped there cut the send's scroll short, so the conversation above
    /// vanished in one frame under the words flying up.
    var glideUntil = Date.distantPast
}

/// Which finished reply each conversation last showed on this phone, so a
/// conversation opened from the list can tell a reply the reader has not
/// seen (it finished after they left, or on the Mac) and open at its start.
/// Kept per phone: what the Mac's window showed says nothing about what was
/// read here.
enum ReadMarks {
    private static let seenKey = "chat.seenReplies"
    private static let sinceKey = "chat.seenRepliesSince"
    private static let cap = 800

    /// Called as the reader leaves a page. A reply still being written is
    /// not seen yet: its end arrives after they have gone.
    @MainActor static func markSeen(_ model: ThreadModel) {
        guard model.loaded, !model.isGenerating,
              let last = model.messages.last, last.role == .assistant, !last.isOptimistic else { return }
        let key = MacScope.key(seenKey, model.mac)
        var seen = UserDefaults.standard.dictionary(forKey: key) as? [String: String] ?? [:]
        guard seen[model.threadId] != last.id else { return }
        seen[model.threadId] = last.id
        // Bounded: a forgotten mark only means that conversation falls
        // back to the `since` rule.
        if seen.count > cap {
            for key in seen.keys.shuffled().prefix(seen.count - cap * 3 / 4) where key != model.threadId { seen[key] = nil }
        }
        UserDefaults.standard.set(seen, forKey: key)
    }

    /// The last message is a finished reply this phone has not shown. In a
    /// conversation never opened here, only a reply written after this
    /// phone started keeping marks counts, so updating the app does not
    /// make every old conversation jump.
    @MainActor static func hasUnreadReply(_ model: ThreadModel) -> Bool {
        guard !model.isGenerating, let last = model.messages.last, last.role == .assistant else { return false }
        let seen = UserDefaults.standard.dictionary(forKey: MacScope.key(seenKey, model.mac)) as? [String: String] ?? [:]
        if let mark = seen[model.threadId] { return mark != last.id }
        return last.createdAt > since(model.mac)
    }

    /// When this phone started keeping marks for that computer: a computer
    /// paired later starts from its pairing, not from every old reply.
    private static func since(_ mac: String?) -> Date {
        let key = MacScope.key(sinceKey, mac)
        if let d = UserDefaults.standard.object(forKey: key) as? Date { return d }
        let now = Date()
        UserDefaults.standard.set(now, forKey: key)
        return now
    }
}


extension ChatView {
    /// Whether a cite's passage can be marked in its source row (iOS 18's
    /// text renderer draws the mark): else the row lights up.
    static func marksPassage(_ cite: Cite, in m: ChatMessage?) -> Bool {
        guard let m else { return false }
        return CiteMark.marks(cite, inMarkdown: m.role == .user ? MessageText.parse(m.plainText, skills: m.metadata.slashSelectedSkills).plain : m.plainText)
    }
}

/// The light behind a row a reply's quote (or a cite) jumped to: in fast,
/// held to be read, out fast, so the eye lands on the right message. A
/// fade only, so Reduce Motion keeps it.
struct ReplyFlash: View {
    let on: Bool
    var impactToken: Int = 0
    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .fill(Theme.accent.opacity(0.14))
                .padding(.horizontal, 6)
                .padding(.vertical, -4)
                .opacity(on ? 1 : 0)
                .animation(.timingCurve(0.23, 1, 0.32, 1, duration: on ? 0.16 : 0.28), value: on)
            ImpactFrame(token: impactToken)
        }
        .allowsHitTesting(false)
    }
}

private struct UnseenBelowModifier: ViewModifier {
    let follow: Bool
    let count: Int
    let loaded: Bool
    let lastIsUser: Bool
    @Binding var unseenBelow: Int

    func body(content: Content) -> some View {
        content
            .onChange(of: follow) { _, now in
                if now { unseenBelow = 0 }
            }
            .onChange(of: count) { oldCount, newCount in
                if newCount > oldCount, !follow, loaded, !lastIsUser {
                    unseenBelow += (newCount - oldCount)
                }
            }
    }
}

extension EnvironmentValues {
    /// Set on a chat pushed over Biny's home on a phone, where the pages
    /// draw their own headers (ChatView.headerInPage).
    @Entry var chatHeaderInPage = false
}

/// The one view that reads a thread's messages on every streamed delta: it
/// hands them to the list, so a delta re-runs this and the list's update, not
/// the whole chat page around them.
private struct ChatListFeed<List: View>: View {
    let model: ThreadModel
    @ViewBuilder let list: (_ messages: [ChatMessage], _ streamTick: Int) -> List

    var body: some View {
        list(model.messages, model.streamTick)
    }
}
