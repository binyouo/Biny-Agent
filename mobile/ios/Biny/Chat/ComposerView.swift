// One rounded field, a + for photos and files, and a round send/stop
// button. Photos are downscaled and inlined as data URLs; other files are
// inlined as-is (text-like ones become text on the Mac side).

import AVFoundation
import GameController
import ImageIO
import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers

struct ComposerView: View {
    @Bindable var model: ThreadModel
    /// Space under the field: 8pt on the keyboard, none over the home
    /// indicator's safe area (the chat decides; see ChatView).
    var bottomGap: CGFloat = 8
    /// The field's own placeholder (a lead chat's), over "Message Biny".
    var placeholder: String? = nil
    /// The More menu's rows from the chat (rename, lead mode, hand off).
    var more: (() -> [AttachMenuItem])? = nil
    @AppEnvironment private var app
    @State private var text = ""
    @State private var attachments: [ComposerAttachment] = []
    @State private var pickerItems: [PhotosPickerItem] = []
    @State private var showPhotos = false
    @State private var showCamera = false
    @State private var showFiles = false
    /// The + menu is open. Its lowest row lies over the field, whose
    /// interactive glass would take the taps on its words (Discord: Been).
    @State private var attachMenuOpen = false
    /// More or the effort level's menu is open: as with +, the field's
    /// glass stands still under it.
    @State private var toolMenuOpen = false
    @State private var plusPressed = false
    /// The main conversation has no title bar to switch its model from:
    /// the + menu opens the picker (model and reasoning effort) instead.
    @State private var showModelPicker = false
    /// The computer's screen, opened from the + menu: a tap from the chat
    /// instead of the chats list's switch or the settings menu (Discord: EC).
    @State private var desktop: ScreenLiveModel?
    @State private var attachError: String?
    @State private var startingNewChat = false
    @State private var newChatError: String?
    @State private var promptOptimizer = PromptOptimizer()
    @State private var dropTargeted = false
    /// Raised to ask the composer text view for the keyboard (`ChatComposerField`).
    /// Whether the field is actively being typed in comes directly from UIKit's
    /// `UITextViewDelegate` (`editing`), since `@FocusState` does not track a
    /// field inside `safeAreaBar` on iOS 26.1+.
    @State private var focusRequest = 0
    @State private var editing = false
    /// Text on the clipboard: with the keyboard up, holding the empty field
    /// is the text view's own long press, which offers Paste; holding talked
    /// and nothing could be pasted (Discord: fan). Keyboard down, it still
    /// talks, and the mic dictates either way.
    @State private var clipHasText = UIPasteboard.general.hasStrings
    @Environment(\.personalChat) private var personalChat
    @Environment(Lightbox.self) private var lightbox: Lightbox?
    /// A hardware Return just ran: a lost focus until then is put back.
    @State private var holdFocusUntil = Date.distantPast
    @AppStorage(ComposerPrefs.keepKeyboardKey) private var keepKeyboardAfterSend = false
    @AppStorage(QuickPhrases.key) private var quickPhrasesRaw: String?
    private var quickPhrases: [String] { QuickPhrases.decode(quickPhrasesRaw) }
    /// What was just sent, for a keyboard that puts it back (see `primaryAction`).
    @State private var justSent: SentEcho?
    /// Coyote-time guard & stopping patience for the morphing Stop ↔ Send button.
    @State private var stopGuard = StopSendGuard()
    @State private var stopGuardTick = 0
    @State private var stopGuardTimer: Task<Void, Never>?
    /// Where the field's words are, for the send's flight (SendFlight).
    @State private var wordsOrigin = SendFlightOrigin()

    // Voice (see HoldToTalk.swift)
    @State private var dictation = Dictation()
    enum HoldPhase { case recording, sending }
    @State private var hold: HoldPhase?
    @State private var holdStartedAt = Date()
    /// Where the holding finger is: what letting go does (HoldToTalk.Aim).
    @State private var holdAim = HoldToTalk.Aim.none
    /// Polish was let go on: the words are with the computer's model.
    @State private var holdPolishing = false
    /// The words once listening stopped, for the panel while Polish works.
    @State private var holdSettled: String?
    @Namespace private var glassSpace
    /// The field holds words said by hold to talk and put there by Edit:
    /// when they are sent, the personal chat reads the reply out, as it
    /// does when letting go sends them.
    @State private var heldWords = false
    /// Which press owns the hold: the zone over the resting field, or the
    /// long press on the focused one.
    @State private var holdByZone = true
    /// This hold began on the mic at the field's end: its words join the
    /// typed text instead of sending.
    @State private var holdByMic = false
    /// A word under the field after a hold that sent nothing.
    @State private var holdNote: String?
    @State private var holdNoteTask: Task<Void, Never>?
    /// Listening for a shortcut (the Action Button): no finger is on the
    /// field, so the pill's button sends what was said, as letting go of
    /// a hold would.
    @State private var handsFree = false
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver

    // `/` and `@` (see ComposerPickers.swift)
    @State private var trigger: ComposerTrigger?
    /// Start offset of an `@` run the reader closed or completed: it stays
    /// closed until a new `@` begins.
    @State private var dismissedAtStart: Int?
    /// Start offset of the `/` whose list the reader closed (Esc, a tap
    /// outside): it stays closed until a fresh `/` (ComposerTrigger.open).
    @State private var dismissedSlashStart: Int?
    @State private var tokens: [ComposerReferenceToken] = []
    @State private var skills: [SkillInfo]?
    @State private var prompts: [PromptInfo]?
    @State private var plugins: [PluginCommandInfo]?
    @State private var kinds: [ReferenceKindInfo] = []
    @State private var results: [ReferenceCandidate] = []
    @State private var searching = false
    @State private var searchTask: Task<Void, Never>?
    @State private var catalogTask: Task<Void, Never>?

    /// Files bigger than this stay on the phone; the relay is not a file
    /// transfer channel.
    private static let maxFileBytes = 20 * 1024 * 1024

    struct ComposerAttachment: Identifiable {
        enum Kind { case image(UIImage), file(bytes: Int) }
        let id = UUID()
        let kind: Kind
        let dataURL: String
        let mediaType: String
        let filename: String
    }

    /// A file of an unsent message, back in the composer.
    private static func attachment(_ f: ThreadModel.ComposerFile) -> ComposerAttachment {
        let bytes = f.dataURL.firstIndex(of: ",").flatMap { Data(base64Encoded: String(f.dataURL[f.dataURL.index(after: $0)...])) }
        if f.mediaType.hasPrefix("image/"), let bytes, let image = UIImage(data: bytes) {
            return ComposerAttachment(kind: .image(image), dataURL: f.dataURL, mediaType: f.mediaType, filename: f.filename)
        }
        return ComposerAttachment(kind: .file(bytes: bytes?.count ?? 0), dataURL: f.dataURL, mediaType: f.mediaType, filename: f.filename)
    }

    /// Unsent attachments per thread, beside the text ComposerDrafts keeps,
    /// so leaving the chat doesn't drop them. Held while the app runs.
    @MainActor private static var keptAttachments: [String: [ComposerAttachment]] = [:]

    private var canSend: Bool { !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !attachments.isEmpty }
    /// Tap-started dictation: the pill takes the field's place.
    private var tapDictating: Bool { hold == nil && dictation.state != .idle }
    /// The empty field at rest is also the hold-to-talk button (as in
    /// WeChat). With the keyboard up, `FocusedFieldHold` takes the long
    /// press instead, so taps and drags stay the text's (cursor, selection).
    /// A hold in progress keeps the press that began it: it owns the touch.
    private var holdZone: Bool {
        if hold != nil { return holdByZone && !holdByMic }
        return !editing && holdAvailable && text.isEmpty
    }
    /// Holding the empty field talks, keyboard up or not (as in WeChat);
    /// not for VoiceOver, an edit or a tapped dictation. A running reply
    /// no longer turns it off: a send then steers the reply, so what is
    /// said steers it too (Discord: tangcuyu).
    private var holdAvailable: Bool {
        !voiceOver && model.editing == nil && !tapDictating
    }
    /// The focused field's hold (`FocusedFieldHold`): on while the keyboard
    /// is up, and through the hold it started.
    private var focusedHold: Bool {
        if hold != nil { return !holdByZone }
        return editing && holdAvailable && text.isEmpty && !clipHasText
    }
    /// Typed words in the field: a long press there is the text's, to drag
    /// the cursor back and correct, and talking moves to a mic at the
    /// field's end, whose words join the text instead of sending, for
    /// words still being weighed (Discord: Been). Kept through its hold.
    private var micShown: Bool {
        if hold != nil { return holdByMic }
        return holdAvailable && !text.isEmpty
    }
    private var currentModel: ModelInfo? { app.models.first { $0.id == (model.thread?.model ?? app.selectedModel) } }
    private var hasVision: Bool { currentModel?.vision ?? true }

    /// The + menu's rows, the first nearest +.
    private var attachMenuItems: [AttachMenuItem] {
        var items: [AttachMenuItem] = []
        if personalChat {
            // Says what it does, the current model beneath it: a row titled only
            // with the model's name went unnoticed (Discord: ferock).
            // And how full its context is, which the ring says elsewhere (Discord: ian).
            let usage = model.tail.count == 0 ? nil : model.contextUsage.map { String(localized: "Context") + " \($0.shown)%" }
            let subtitle = [currentModel?.name, usage].compactMap { $0 }.joined(separator: " · ")
            items.append(AttachMenuItem(title: String(localized: "Change Model"), image: "cpu", subtitle: subtitle.isEmpty ? nil : subtitle) {
                showModelPicker = true
            })
        }
        items.append(AttachMenuItem(title: String(localized: "Photos & Videos"), image: "photo.on.rectangle",
                                    disabled: !hasVision, startsGroup: true) { showPhotos = true })
        items.append(AttachMenuItem(title: String(localized: "Take Photo"), image: "camera", disabled: !hasVision) {
            showCamera = true
        })
        items.append(AttachMenuItem(title: String(localized: "Choose File"), image: "folder") { showFiles = true })
        // AttachMenuButton invokes `items` inside `UIDeferredMenuElement.uncached`
        // only when the user actually opens +, so inspecting UIPasteboard here
        // is always fresh and never stalls conversation switches with XPC.
        if ClipboardImagePaste.pasteboardHasImages() {
            items.append(AttachMenuItem(title: String(localized: "Paste Image"), image: "doc.on.clipboard",
                                        disabled: !hasVision, action: pasteImages))
        }
        if Self.pasteboardHasFiles {
            items.append(AttachMenuItem(title: String(localized: "Paste File"), image: "doc.on.clipboard", action: pasteFiles))
        }
        if app.hasScreen() {
            items.append(AttachMenuItem(title: String(localized: "Control Computer"), image: "display",
                                        disabled: !app.status.isOnline, startsGroup: true) {
                Haptics.selection()
                desktop = ScreenLiveModel(app: app)
            })
        }
        return items
    }
    /// More, effort and the model on the left after +, the context ring
    /// right before send.
    @ViewBuilder private var toolsRow: some View {
        ComposerMoreButton(items: {
            var items = [AttachMenuItem(title: String(localized: "Skills"), image: "sparkles") {
                Haptics.selection()
                if text.isEmpty { setText("/") }
                requestFocus()
            }]
            if var rest = more?(), !rest.isEmpty {
                rest[0].startsGroup = true
                items += rest
            }
            return items
        }, open: $toolMenuOpen)
        .layoutValue(key: ComposerBarLayout.Leading.self, value: true)
        if let info = currentModel, info.reasoning {
            ComposerEffortButton(levels: ModelPickerView.levels(info), selection: effort, open: $toolMenuOpen) { level in
                app.reasoningEffort = level
                if let id = model.thread?.id { Task { await app.setThreadEffort(id, to: level) } } else { model.applyEffort(level) }
            }
            .layoutValue(key: ComposerBarLayout.Leading.self, value: true)
            .layoutValue(key: ComposerBarLayout.Yields.self, value: true)
        }
        let shared = ModelPickerView.sharedNames(app.models)
        let named = currentModel.map { ModelPickerView.rowText($0, shared: shared) }
        // Under the name only what tells it from another of that name.
        let twin = named.map { n in app.models.lazy.filter { ModelPickerView.rowText($0, shared: shared).title == n.title }.prefix(2).count > 1 } ?? false
        ComposerModelButton(modelID: modelID, title: named?.title ?? String(localized: "Model"), detail: twin ? named?.detail : nil) {
            showModelPicker = true
        }
        .layoutValue(key: ComposerBarLayout.Leading.self, value: true)
        .layoutValue(key: ComposerBarLayout.Flexible.self, value: true)
        if let usage = model.contextUsage, model.tail.count > 0 {
            ComposerContextRing(usage: usage)
        }
    }

    /// Where this thread's unsent text is kept; a new chat has none until its row exists.
    private var draftKey: String? { model.draftId == nil || model.thread != nil ? model.threadId : nil }

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// Visual effects off: the field's glass stays still under the finger.
    @PlainEffects private var plainEffects

    /// A conversation's bar is a card, the tools row under the field.
    /// Biny's own stays a pill at every length: + on the left and send on
    /// the right, and longer words only make the field taller. Words that
    /// wrapped used to turn it into a card with + and send on a row under
    /// the field, so they jumped from the sides to below and back as the
    /// draft crossed a line (X: @Alex540545947).
    private var card: Bool {
        guard hold == nil, !tapDictating else { return false }
        return tools
    }

    private var barRadius: CGFloat { card ? 22 : 26 }

    /// A conversation (not Biny's own): the field, and under it the tools
    /// row as on the desktop — +, More, effort, the model, the context
    /// ring, then send (Discord: Alex). Always a card.
    private var tools: Bool { !personalChat }
    private var modelID: String { model.thread?.model ?? app.selectedModel ?? "" }
    private var effort: String { model.thread?.reasoningEffort ?? app.reasoningEffort ?? "medium" }

    /// iOS 26.1+, a one-line bar: +, the field and send are three pieces of
    /// glass, as in WeChat. The field's glass is the system's interactive
    /// glass: under a finger it lights up and swells into its neighbours,
    /// then parts from them again. A card, a hold or a dictation
    /// is one pane, which the pieces flow into.
    private var pieces: Bool { ComposerGlass.available && !card && hold == nil && !tapDictating }
    private static let pieceSize: CGFloat = 48
    /// Between pieces at rest, and how near they must come to join.
    private static let pieceGap: CGFloat = 6
    private static let blend: CGFloat = 4
    /// The mic at the end of a field with words in it.
    private static let micWidth: CGFloat = 30

    /// Quiet monochrome prompt optimize button, shown right beside the mic once
    /// there is text (or while optimizing so a second tap cancels cleanly).
    private var optimizeShown: Bool {
        hold == nil && !tapDictating && (promptOptimizer.isOptimizing
            || app.settings.shows(.promptOptimize) && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    }

    private var optimizeUndoShown: Bool {
        hold == nil && !tapDictating && promptOptimizer.canUndo
    }

    private var trailingAccessoryWidth: CGFloat {
        (optimizeShown ? Self.micWidth : 0)
            + (optimizeUndoShown ? Self.micWidth : 0)
    }

    /// The mic once there is text (Discord: Been), drawn by the chat beside
    /// Hide Keyboard (ComposerMicButton): a tap dictates into the field, a
    /// hold talks and leaves the words unsent.
    private var micActions: ComposerMicActions {
        ComposerMicActions(onTap: startTapDictation,
                           onHoldBegan: { beginHold(byZone: true, byMic: true) },
                           onMove: aimHold,
                           onRelease: micReleased,
                           onInterrupted: interruptHold)
    }

    private var fieldOptimizeUndoButton: some View {
        Button {
            Haptics.selection()
            if let restored = promptOptimizer.popUndo() {
                tokens = restored.tokens
                setText(restored.text)
            }
        } label: {
            Image(systemName: "arrow.uturn.backward")
                .font(.system(size: 15, weight: .regular))
                .foregroundStyle(Theme.Personal.ink.opacity(0.55))
                .frame(width: Self.micWidth, height: 36)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(String(localized: "Undo optimization"))
        .accessibilityIdentifier("composerOptimizeUndo")
    }

    private var fieldOptimizeButton: some View {
        let running = promptOptimizer.isOptimizing
        return Button {
            Haptics.impact(.light)
            let api = app.api
            let modelStr = modelID
            let tid = model.thread?.id
            promptOptimizer.toggleOptimize(
                draft: text,
                tokens: tokens,
                run: { prompt in
                    guard let api else { throw APIError(status: 0, message: String(localized: "Failed to optimize prompt")) }
                    return try await api.optimizePrompt(prompt, model: modelStr, threadId: tid, mode: "chat")
                },
                currentText: { text },
                apply: { optimized, nextTokens in
                    tokens = nextTokens
                    setText(optimized)
                }
            )
        } label: {
            Group {
                if running {
                    ProgressView()
                        .controlSize(.mini)
                        .tint(Theme.Personal.ink.opacity(0.7))
                } else {
                    Image(systemName: "sparkles")
                        .font(.system(size: 15, weight: .regular))
                        .foregroundStyle(Theme.Personal.ink.opacity(0.55))
                }
            }
            .frame(width: Self.micWidth, height: 36)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(running ? String(localized: "Optimizing prompt… Tap to cancel") : String(localized: "Optimize prompt"))
        .accessibilityIdentifier("composerOptimizePrompt")
    }

    @ViewBuilder
    private var fieldTrailingAccessories: some View {
        if optimizeShown || optimizeUndoShown {
            HStack(spacing: 0) {
                if optimizeUndoShown { fieldOptimizeUndoButton }
                if optimizeShown { fieldOptimizeButton }
            }
            .padding(.trailing, pieces ? 6 : 0)
        }
    }
    private var sendSize: CGFloat { pieces ? Self.pieceSize : tools ? ComposerTools.sendSize : 36 }
    private var plusSize: CGFloat { tools && !pieces ? ComposerTools.size : sendSize }

    @ViewBuilder
    private var composerTopStrips: some View {
        if let editing = model.editing {
            EditingStrip(text: ComposerReferences.unmaterialize(editing.text).text) { cancelEdit() }
                .transition(.move(edge: .bottom).combined(with: .opacity))
        } else if let reply = model.replying {
            ReplyStrip(reply: reply) { cancelReply() }
                .transition(.move(edge: .bottom).combined(with: .opacity))
        }
        // While it runs the conversation itself says so; the personal chat
        // and a bot's have no such line.
        if let compaction = model.compaction,
           compaction != .running || personalChat || app.bots.imKind(for: model.threadId) != nil {
            CompactionStrip(state: compaction)
                .transition(.move(edge: .bottom).combined(with: .opacity))
        }
        if let dedupe = model.dedupeNotice {
            DedupeStrip(state: dedupe)
                .transition(.move(edge: .bottom).combined(with: .opacity))
        }
        if let plugin = model.pluginNotice {
            PluginStrip(state: plugin)
                .transition(.move(edge: .bottom).combined(with: .opacity))
        }
        ForEach(model.queued) { q in
            QueuedStrip(text: q.text.isEmpty ? String(localized: "Attachment") : q.text, sendNow: {
                Haptics.impact(.light)
                Task { await model.sendQueued(q.id) }
            }, remove: {
                Haptics.selection()
                withAnimation(Motion.snappy) { model.unqueue(q.id) }
            })
            .transition(.move(edge: .bottom).combined(with: .opacity))
        }
        switch trigger {
        case .slash(let query, _):
            SlashMenu(query: query, skills: skills, prompts: prompts, plugins: plugins, selectedSkillIds: Set(model.skillIds), canCompact: model.tail.count > 1, canNew: dmBot != nil,
                      onSkill: pickSkill, onPrompt: pickPrompt, onPlugin: pickPlugin, onCompact: runCompact, onNew: runNew)
                .padding(.top, 6)
                .transition(.move(edge: .bottom).combined(with: .opacity))
        case .at(let query, _):
            let scope = ReferenceScope(query: query, kinds: kinds)
            ReferencePanel(query: scope.text, kinds: kinds, activeKind: scope.kind, matchingKinds: scope.matchingKinds, results: results, searching: searching,
                           onKind: pickKind, onClearKind: clearKind, onPick: pickReference)
                .padding(.top, 6)
                .transition(.move(edge: .bottom).combined(with: .opacity))
        case nil:
            EmptyView()
        }
        if !attachments.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(attachments) { a in
                        AttachmentThumb(attachment: a, open: open(a)) { remove(a) }
                    }
                }
                .padding(.horizontal, Theme.Spacing.gutter)
                .padding(.top, 4)
            }
        }
        if let holdNote, hold == nil {
            Text(holdNote)
                .font(.footnote.weight(.medium))
                .foregroundStyle(Theme.Personal.muted)
                .transition(.opacity)
        }
    }

    @ViewBuilder
    private var composerFieldCapsule: some View {
        ZStack(alignment: .leading) {
            if tapDictating {
                DictationPill(dictation: dictation, onSend: { words in
                    let typed = text.trimmingCharacters(in: .whitespacesAndNewlines)
                    setText(typed.isEmpty ? words : typed + " " + words)
                    if handsFree {
                        handsFree = false
                        sendSpoken()
                    } else {
                        Task { @MainActor in focusRequest &+= 1 }
                    }
                }, sendSymbol: handsFree ? "arrow.up" : "checkmark", sendLabel: handsFree ? "Send" : "Use these words", plain: true)
            } else {
                ChatComposerField(
                    text: $text,
                    maxLines: 6,
                    textColor: UIColor(Theme.Personal.ink),
                    accessibilityLabel: model.editing != nil ? String(localized: "Edit message") : String(localized: "Message Biny"),
                    accessibilityIdentifier: "composerField",
                    focusRequest: focusRequest,
                    onBeginEditing: { editing = true },
                    onEndEditing: { editing = false },
                    onReturn: {
                        holdFocusUntil = Date().addingTimeInterval(0.6)
                        if canSend { primaryAction(byKey: true) }
                    },
                    onEscape: {
                        if trigger != nil {
                            closeTrigger()
                            return true
                        }
                        guard model.replying != nil, model.editing == nil else { return false }
                        cancelReply()
                        return true
                    },
                    onDictate: startTapDictation,
                    pieces: { ComposerMarks.chatPieces($0, tokens: tokens, skills: Set((skills ?? []).map(\.name))) },
                    onPastePayloads: handlePastedImages
                )
                    .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { wordsOrigin.rect = $0 }
                    .padding(.leading, pieces ? 14 : card ? 12 : 4)
                    .padding(.trailing, (pieces ? 10 : 0) + trailingAccessoryWidth)
                    .padding(.vertical, 7)
                    .frame(minHeight: 36)
                    .overlay(alignment: .leading) {
                        if text.isEmpty {
                            let hint = model.editing != nil
                                ? String(localized: "Edit message")
                                : placeholder ?? (holdAvailable && !(editing && clipHasText) ? HoldToTalkWords.placeholder : String(localized: "Message Biny"))
                            Text(hint)
                                .font(.message)
                                .foregroundStyle(Color(uiColor: .placeholderText))
                                .lineLimit(1)
                                .padding(.leading, pieces ? 14 : card ? 12 : 4)
                                .padding(.trailing, (pieces ? 10 : 0) + trailingAccessoryWidth)
                                .allowsHitTesting(false)
                                #if DEBUG
                                .accessibilityIdentifier("composerPlaceholder")
                                #else
                                .accessibilityHidden(true)
                                #endif
                        }
                    }
                    .opacity(hold == nil ? 1 : 0)
                    .allowsHitTesting(hold == nil)
                    .accessibilityHidden(hold != nil)
                if let hold {
                    HoldToTalkStrip(dictation: dictation, startedAt: holdStartedAt, cancelArmed: holdAim.cancels, sending: hold == .sending)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .frame(minHeight: pieces ? Self.pieceSize : nil)
        .overlay(alignment: .bottomTrailing) { fieldTrailingAccessories }
        .overlay {
            if holdZone {
                HoldToTalkZone(onTap: { requestFocus() },
                               onHoldBegan: { beginHold(byZone: true) },
                               onMove: aimHold,
                               onRelease: endHold,
                               onInterrupted: interruptHold)
            }
        }
        .background {
            HistorySwipe(enabled: hold == nil && !tapDictating && model.editing == nil, onSwipe: recallHistory)
        }
        .background {
            FocusedFieldHold(enabled: focusedHold,
                             onBegan: { beginHold(byZone: false) },
                             onMove: aimHold,
                             onEnded: endHold,
                             onCancelled: interruptHold)
        }
        // hasStrings reads no contents, so it brings no paste prompt.
        .onReceive(NotificationCenter.default.publisher(for: UIPasteboard.changedNotification)) { _ in
            clipHasText = UIPasteboard.general.hasStrings
        }
        .onChange(of: editing) { _, now in
            if now { clipHasText = UIPasteboard.general.hasStrings }
        }
        .overlay(alignment: .top) { if pieces { ChristmasPile(model: model, radius: Self.pieceSize / 2) } }
        // A capsule on one line; taller, its ends keep the same round.
        .composerGlassPiece(RoundedRectangle(cornerRadius: Self.pieceSize / 2, style: .continuous), id: "field", in: glassSpace, interactive: !plainEffects && !attachMenuOpen && !toolMenuOpen, on: pieces)
        #if DEBUG
        .overlay { if attachMenuOpen { Color.clear.allowsHitTesting(false).accessibilityElement().accessibilityIdentifier("attachMenuOpen") } }
        #endif
    }

    @ViewBuilder
    private var composerPlusButton: some View {
        Image(systemName: "plus")
            .font(.system(size: 19, weight: .regular))
            .foregroundStyle(Theme.Personal.ink)
            .frame(width: plusSize, height: plusSize)
            .scaleEffect(plusPressed && !reduceMotion ? 0.96 : 1)
            .opacity(plusPressed ? 0.85 : 1)
            .animation(reduceMotion ? .easeOut(duration: 0.12) : Motion.snappy, value: plusPressed)
            .accessibilityHidden(true)
            .overlay {
                AttachMenuButton(label: String(localized: "Attach"), items: { attachMenuItems },
                                 open: $attachMenuOpen, pressed: $plusPressed)
            }
            .composerGlassPiece(Circle(), id: "plus", in: glassSpace, on: pieces)
            .layoutValue(key: ComposerBarLayout.Leading.self, value: true)
    }

    @ViewBuilder
    private var composerSendSlot: some View {
        let sends = hold == nil && !tapDictating
        ZStack(alignment: .trailing) {
            if sends {
                if model.isGenerating && canSend && !personalChat && model.editing == nil {
                    Menu {
                        Button { primaryAction() } label: { Label("Send Now", systemImage: "arrow.up") }
                        Button { queueDraft() } label: { Label("Send After This Reply", systemImage: "clock") }
                    } label: {
                        Image(systemName: "arrow.up")
                            .font(.system(size: 15, weight: .bold))
                            .foregroundStyle(Theme.Personal.onPrimary)
                            .frame(width: sendSize, height: sendSize)
                            .background(pieces ? Color.clear : Theme.Personal.primary, in: Circle())
                            .contentShape(Circle())
                    } primaryAction: {
                        primaryAction()
                    }
                    .accessibilityLabel("Send to the running reply")
                    .accessibilityIdentifier("composerSend")
                    .transition(.scale(scale: 0.6).combined(with: .opacity))
                } else {
                    let _ = stopGuardTick
                    let stopping = stopGuard.isStopping(isGenerating: model.isGenerating)
                    let guarded = !showsStop && stopGuard.isTapGuarded(isGenerating: model.isGenerating)
                    let live = (canSend && !guarded) || (showsStop && !stopping)
                    let sendBg: Color = pieces
                        ? Color.clear
                        : (live || stopping)
                            ? Theme.Personal.primary.opacity(stopping ? 0.65 : 1)
                            : tools
                                ? Theme.Personal.primary.opacity(0.35)
                                : Theme.Personal.ink.opacity(0.07)
                    let sendFg: Color = (live || tools) ? Theme.Personal.onPrimary : Theme.Personal.ink.opacity(0.4)
                    let sendLabel = stopping ? "Stopping…" : showsStop ? "Stop" : model.isGenerating ? "Send to the running reply" : "Send"
                    PhraseSendButton(phrases: canSend || model.editing != nil ? [] : quickPhrases,
                                     onTap: {
                                         if stopping || guarded { return }
                                         if live { primaryAction() } else { requestFocus() }
                                     },
                                     onPhrase: sendPhrase,
                                     size: sendSize) {
                        Group {
                            if stopping {
                                ProgressView().controlSize(.mini)
                                    .tint(Theme.Personal.onPrimary)
                            } else {
                                Image(systemName: showsStop ? "stop.fill" : "arrow.up")
                                    .font(.system(size: 15, weight: .bold))
                                    .foregroundStyle(sendFg)
                                    .contentTransition(.symbolEffect(.replace))
                            }
                        }
                        .frame(width: sendSize, height: sendSize)
                        .background(sendBg, in: Circle())
                        .contentShape(Circle())
                    }
                    .accessibilityLabel(sendLabel)
                    .accessibilityIdentifier("composerSend")
                    .transition(.scale(scale: 0.6).combined(with: .opacity))
                }
            }
        }
        .frame(width: sends ? sendSize : 0, alignment: .trailing)
        .composerGlassPiece(Circle(), id: "send", in: glassSpace,
                            tint: canSend || showsStop ? Theme.Personal.primary : nil, on: pieces && sends)
    }

    @ViewBuilder
    private var composerBar: some View {
        ComposerBarLayout(card: card, spacing: pieces ? Self.pieceGap : 2) {
            composerFieldCapsule

            if hold == nil && !tapDictating {
                composerPlusButton
            }

            if tools && hold == nil && !tapDictating {
                toolsRow
            }

            composerSendSlot
        }
        .composerGlassContainer(spacing: Self.blend)
        .padding(pieces ? 0 : 8)
        // None for a card, which is taller (see AgentComposerCard).
        .frame(minHeight: pieces ? Self.pieceSize : card ? nil : 52)
        .background {
            HoldToTalkPanelAnchor(active: hold != nil, aim: holdAim, sending: hold == .sending, polishing: holdPolishing,
                                  settledWords: holdSettled, dictation: dictation,
                                  onCancel: { endHold(.cancel) }, onEdit: editHold, onPolish: polishHold,
                                  onSkipPolish: { placePolished(nil) })
        }
        .composerGlassPiece(RoundedRectangle(cornerRadius: barRadius, style: .continuous),
                            id: "bar", in: glassSpace, on: !pieces)
        .contentShape(RoundedRectangle(cornerRadius: barRadius, style: .continuous))
        .onTapGesture { requestFocus() }
        .overlay(alignment: .top) { if !pieces { ChristmasPile(model: model, radius: barRadius) } }
        .overlay {
            RoundedRectangle(cornerRadius: barRadius, style: .continuous)
                .strokeBorder(Theme.accent, lineWidth: 1.5)
                .opacity(dropTargeted ? 1 : 0)
                .allowsHitTesting(false)
        }
        .animation(Motion.snappy, value: barAnimKey)
        .animation(reduceMotion ? .easeOut(duration: 0.15) : .timingCurve(0.23, 1, 0.32, 1, duration: 0.28), value: card)
        .padding(.horizontal, Theme.Spacing.gutter)
        .padding(.bottom, bottomGap)
        .padding(.top, attachments.isEmpty && model.editing == nil && model.replying == nil ? 6 : 0)
    }

    private struct BarAnimKey: Equatable {
        let dropTargeted: Bool
        let hold: HoldPhase?
        let holdAim: HoldToTalk.Aim
        let tapDictating: Bool
        let canSend: Bool
        let isGenerating: Bool
        let queued: [ThreadModel.QueuedSend]
    }

    private var barAnimKey: BarAnimKey {
        BarAnimKey(
            dropTargeted: dropTargeted,
            hold: hold,
            holdAim: holdAim,
            tapDictating: tapDictating,
            canSend: canSend,
            isGenerating: model.isGenerating,
            queued: model.queued
        )
    }

    private struct ContentAnimKey: Equatable {
        let editing: ThreadModel.EditTarget?
        let replying: ReplyTo?
        let trigger: ComposerTrigger?
        let compaction: ThreadModel.Compaction?
        let dedupeNotice: ThreadModel.DedupeNotice?
        let pluginNotice: ThreadModel.PluginNotice?
        let recording: Bool
        let hasHoldNote: Bool
    }

    private var contentAnimKey: ContentAnimKey {
        ContentAnimKey(
            editing: model.editing,
            replying: model.replying,
            trigger: trigger,
            compaction: model.compaction,
            dedupeNotice: model.dedupeNotice,
            pluginNotice: model.pluginNotice,
            recording: hold == .recording,
            hasHoldNote: holdNote != nil
        )
    }

    private var composerAnimatedContent: some View {
        VStack(spacing: 8) {
            composerTopStrips
            composerBar
        }
        .animation(Motion.snappy, value: contentAnimKey)
        .alert("Microphone is off", isPresented: Binding(get: { dictation.accessDenied }, set: { if !$0 { dictation.dismissFailure() } })) {
            Button("Open Settings") {
                if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(DictationEngine.current == .apple
                 ? "Allow Biny to use the microphone and speech recognition in Settings to talk instead of typing."
                 : "Allow Biny to use the microphone in Settings to talk instead of typing.")
        }
        .onDisappear {
            dictation.cancel()
            hold = nil
        }
        .onChange(of: text.isEmpty) { _, empty in
            if empty { heldWords = false }
        }
        .onChange(of: hold == nil) { _, ended in
            if ended {
                holdPolishing = false
                holdSettled = nil
            }
        }
    }

    private var composerWithPickers: some View {
        composerAnimatedContent
        .onChange(of: text) { _, new in
            if let sent = justSent {
                switch sent.judge(new) {
                case .ignore: break
                case .drop:
                    justSent = nil
                    setText("")
                    return
                case .disarm: justSent = nil
                }
            }
            StreamPacer.noteTyping()
            textChanged(new)
            promptOptimizer.syncDraft(new)
            // Text being edited is the old message, not the draft.
            if model.editing == nil, let draftKey { ComposerDrafts.save(draftKey, ComposerReferences.materialize(new, tokens: tokens), mac: model.mac) }
        }
        .onChange(of: attachments.map(\.id)) {
            guard model.editing == nil, let draftKey else { return }
            Self.keptAttachments[MacScope.key(draftKey, model.mac)] = attachments.isEmpty ? nil : attachments
        }
        .onAppear { if text.isEmpty, attachments.isEmpty, model.editing == nil { restoreDraft() } }
        // The ring: asked again once the chat finishes loading, the model changes, or a reply ends.
        // Gating on `model.loaded` avoids firing a redundant `/context-usage` call on cached
        // thread switches while the real `/api/threads/:id` page is still in flight.
        // Biny's own conversation too: its + menu says it beside the model (Discord: ian).
        .task(id: !model.isGenerating && model.loaded ? "\(model.threadId)|\(modelID)|\(model.tail.count)" : "") {
            guard !model.isGenerating, model.loaded, !modelID.isEmpty else { return }
            await model.fetchContextUsage(model: modelID)
        }
        .background { if #unavailable(iOS 26) { Rectangle().fill(Theme.Personal.page).ignoresSafeArea() } }
        .onDrop(of: [.image, .fileURL, .item], isTargeted: $dropTargeted, perform: accept)
        .sheet(isPresented: $showModelPicker) {
            ModelPickerView(threadId: model.thread?.id, threadModel: model.thread?.model, threadEffort: model.thread?.reasoningEffort, threadFast: model.thread?.fastMode)
        }
        .photosPicker(isPresented: $showPhotos, selection: $pickerItems, maxSelectionCount: 4, matching: .any(of: [.images, .videos]))
        .onChange(of: pickerItems) { _, items in
            Task {
                for item in items {
                    if VideoExport.isVideo(item) { await addVideo(item); continue }
                    if let data = try? await item.loadTransferable(type: Data.self) { await addImage { AttachmentImage.jpeg(from: data) } }
                }
                pickerItems = []
            }
        }
        .fileImporter(isPresented: $showFiles, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
            if case .success(let urls) = result { Task { for url in urls { await add(fileAt: url) } } }
        }
        .fullScreenCover(isPresented: $showCamera) {
            CameraPicker { ui in if let ui { Task { await addImage { AttachmentImage.jpeg(from: ui) } } } }.ignoresSafeArea()
        }
        .computerCover(item: $desktop) { live in
            ComputerSheet(live: live) { desktop = nil }
        }
        .alert("Couldn't attach", isPresented: Binding(get: { attachError != nil }, set: { if !$0 { attachError = nil } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(attachError ?? "") }
        .alert("Couldn't start a new chat", isPresented: Binding(get: { newChatError != nil }, set: { if !$0 { newChatError = nil } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(newChatError ?? "") }
        .alert(String(localized: "Couldn't optimize prompt"), isPresented: Binding(get: { promptOptimizer.errorMessage != nil }, set: { if !$0 { promptOptimizer.errorMessage = nil } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(promptOptimizer.errorMessage ?? "") }
        .onDisappear {
            promptOptimizer.cancel(clearUndo: false)
            ComposerDrafts.flush()
        }
    }

    private var composerStateObservers: some View {
        composerWithPickers
        .onChange(of: model.editing) { _, editing in
            // Entering edit mode moves the message into the field.
            if let editing {
                let (plain, refs) = ComposerReferences.unmaterialize(editing.text)
                // The words put here on purpose are not a keyboard's echo.
                justSent = nil
                tokens = refs
                setText(plain)
                requestFocus()
            }
        }
        .onChange(of: model.refill) { _, refill in
            // An unsent message's Edit: its words (and files) back in the field.
            guard let refill else { return }
            let (plain, refs) = ComposerReferences.unmaterialize(refill.text)
            justSent = nil
            if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                tokens = refs
                setText(plain)
            } else {
                tokens += refs
                setText(plain + "\n" + text)
            }
            attachments = refill.files.map(Self.attachment) + attachments
            requestFocus()
        }
        .onChange(of: model.replyFocusToken) { _, _ in
            // Picking or swiping Reply puts the cursor in the field and pops
            // the keyboard, even when re-replying to the same message.
            if model.replying != nil { requestFocus() }
        }
        .onChange(of: editing) { _, now in
            if !now { closeTrigger() }
            if !now, Date() < holdFocusUntil { requestFocus() }
        }
        .onChange(of: editing) { _, now in model.composerFocused = now }
        .onChange(of: micShown, initial: true) { _, now in
            model.composerMic = micActions
            model.composerMicShown = now
        }
        .onChange(of: hold != nil, initial: true) { _, now in model.composerMicHeld = now }
        .onChange(of: model.isGenerating) { was, now in
            stopGuard.generationChanged(wasGenerating: was, isGenerating: now)
            stopGuardTimer?.cancel()
            if let rem = stopGuard.remainingGuard(isGenerating: now) {
                stopGuardTimer = Task { @MainActor in
                    try? await Task.sleep(for: .seconds(rem + 0.02))
                    guard !Task.isCancelled else { return }
                    stopGuardTick &+= 1
                }
            }
        }
        #if DEBUG
        .onChange(of: editing) { _, now in NotificationCenter.default.post(name: .binyDevComposerFocus, object: now) }
        .onChange(of: model.isGenerating) { _, generating in
            guard generating, !DevFlags.steerText.isEmpty, text.isEmpty else { return }
            text = DevFlags.steerText
            Task {
                try? await Task.sleep(for: .seconds(4))
                if model.isGenerating { primaryAction() }
            }
        }
        #endif
        .onAppear {
            // Speech ready before the field is held.
            Dictation.prewarm()
        }
    }

    #if DEBUG
    @MainActor
    private func runDebugStartupTask() async {
        if !DevFlags.holdSample.isEmpty {
            try? await Task.sleep(for: .seconds(2))
            holdStartedAt = Date().addingTimeInterval(-3)
            holdAim = switch DevFlags.holdSample {
            case "cancel": .slideCancel
            case "cancelButton": .cancelButton
            case "editButton": .editButton
            default: .none
            }
            hold = .recording
            dictation.startSample(DevFlags.holdText.isEmpty ? "明天早上九点提醒我给妈妈打电话" : DevFlags.holdText, recordingVoice: recordsVoice)
            if DevFlags.holdSample == "release" {
                try? await Task.sleep(for: .seconds(4))
                endHold(.send)
            }
        }
        for url in DevFlags.attachFiles where attachments.isEmpty || !attachments.contains(where: { $0.filename == url.lastPathComponent }) {
            await add(fileAt: url)
        }
        if attachments.isEmpty, !DevFlags.dropFiles.isEmpty {
            let providers: [NSItemProvider] = DevFlags.dropFiles.compactMap { url in
                guard let p = NSItemProvider(contentsOf: url) else { return nil }
                p.suggestedName = url.deletingPathExtension().lastPathComponent
                return p
            }
            _ = accept(providers)
        }
        if !DevFlags.autoSendText.isEmpty {
            try? await Task.sleep(for: .seconds(3))
            text = DevFlags.autoSendText
            if DevFlags.autoSendTyped { try? await Task.sleep(for: .seconds(1.2)) }
            primaryAction(spoken: DevFlags.autoSendSpoken)
        }
    }
    #endif

    var body: some View {
        composerStateObservers
        // A shortcut opened Biny's conversation: listen, or send its words.
        .onAppear { takeIntent() }
        .onChange(of: app.composerIntent) { _, _ in takeIntent() }
        .onAppear { takeShare() }
        .onChange(of: app.shareDraft) { _, _ in takeShare() }
        .task {
            #if DEBUG
            await runDebugStartupTask()
            #endif
        }
    }

    /// Shrinks and encodes off the main thread: a full-size photo used to be
    /// decoded, redrawn and base64'd on it, which froze the composer.
    private func addImage(_ make: @escaping @Sendable () -> Data?) async {
        let encoded = await Task.detached(priority: .userInitiated) { () -> (Data, String)? in
            guard let jpeg = make() else { return nil }
            return (jpeg, "data:image/jpeg;base64," + jpeg.base64EncodedString())
        }.value
        guard let (jpeg, dataURL) = encoded, let preview = UIImage(data: jpeg) else {
            attachError = String(localized: "The photo couldn't be read.")
            return
        }
        Log.view.debug("attached photo \(Int(preview.size.width * preview.scale))×\(Int(preview.size.height * preview.scale)) \(jpeg.count) bytes")
        Haptics.selection()
        let n = attachments.count + 1
        attachments.append(ComposerAttachment(kind: .image(preview), dataURL: dataURL, mediaType: "image/jpeg", filename: "photo-\(n).jpg"))
    }

    /// A video rides in the message itself, so it goes small: 540p, and
    /// lower still when that is too big for the trip to the computer.
    private func addVideo(_ item: PhotosPickerItem) async {
        let limit = 15 * 1024 * 1024
        do {
            for preset in [AVAssetExportPreset960x540, AVAssetExportPresetMediumQuality] {
                let video = try await VideoExport.mp4(from: item, preset: preset)
                defer { video.discard() }
                guard video.bytes <= limit else { continue }
                guard let data = await pickedFile(video.url) else { throw CocoaError(.fileReadUnknown) }
                await add(data: data, filename: video.name)
                return
            }
            attachError = String(localized: "This video is too long to send. Try a shorter clip.")
        } catch {
            attachError = error.localizedDescription
        }
    }

    private func add(fileAt url: URL) async {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        guard let data = await pickedFile(url) else {
            attachError = String(localized: "\(url.lastPathComponent) couldn't be read.")
            return
        }
        await add(data: data, filename: url.lastPathComponent)
    }

    private func add(data: Data, filename: String) async {
        guard data.count <= Self.maxFileBytes else {
            attachError = String(localized: "\(filename) is larger than 20 MB.")
            return
        }
        let type = UTType(filenameExtension: (filename as NSString).pathExtension)
        let mime = type?.preferredMIMEType ?? (type?.conforms(to: .text) == true ? "text/plain" : "application/octet-stream")
        if mime.hasPrefix("image/"), AttachmentImage.isDecodable(data) {
            await addImage { AttachmentImage.jpeg(from: data) }
            return
        }
        // 20 MB of base64 is long enough to feel on the main thread.
        let dataURL = await Task.detached(priority: .userInitiated) { "data:\(mime);base64," + data.base64EncodedString() }.value
        Haptics.selection()
        attachments.append(ComposerAttachment(kind: .file(bytes: data.count), dataURL: dataURL, mediaType: mime, filename: filename))
    }

    /// Pastes clipboard images via the + menu (as well as keyboard/edit-menu
    /// paste directly into `ChatComposerField`).
    private func pasteImages() {
        handlePastedImages(ClipboardImagePaste.extractImages(from: .general))
    }

    private func handlePastedImages(_ payloads: [PastedImage]) {
        guard !payloads.isEmpty else { return }
        guard hasVision else {
            attachError = String(localized: "This model can't read images.")
            return
        }
        for payload in payloads.prefix(8) {
            Task { await addImage { payload.attachmentJPEG() } }
        }
    }

    /// A file the user copied (a Word document from the share sheet's Copy,
    /// a PDF from Files): the edit menu offers no Paste for it either.
    /// Reading the types does not ask for paste permission.
    static var pasteboardHasFiles: Bool {
        UIPasteboard.general.types.contains(where: isFileType)
    }


    /// A document's own type (PDF, docx, zip…), not the text, picture or link
    /// an app may put next to it.
    static func isFileType(_ identifier: String) -> Bool {
        guard let type = UTType(identifier), !type.isDynamic, type.conforms(to: .data) || type.conforms(to: .content) else { return false }
        // Rich text copied from Notes or Safari rides as RTFD/web archive.
        let notFiles: [UTType] = [.text, .image, .url, .rtfd, .flatRTFD, .webArchive]
        return !notFiles.contains { type.conforms(to: $0) }
    }

    /// The type to load from each copied item that holds a file.
    static func fileTypes(_ providers: [NSItemProvider]) -> [(NSItemProvider, String)] {
        providers.prefix(8).compactMap { p in p.registeredTypeIdentifiers.first(where: isFileType).map { (p, $0) } }
    }

    private func pasteFiles() {
        // Load the document's own type: an app that also puts the file's name
        // on the pasteboard as text would otherwise attach that text.
        let files = Self.fileTypes(UIPasteboard.general.itemProviders)
        for (provider, type) in files { load(provider, as: type) }
        if files.isEmpty { attachError = String(localized: "The copied file couldn't be read.") }
    }

    /// Photos dragged in from Photos/Safari/Files (or another app in split
    /// view) attach like picked ones. Images are read as images first so a
    /// Photos drag never arrives as an opaque file.
    private func accept(_ providers: [NSItemProvider]) -> Bool {
        var accepted = false
        for provider in providers.prefix(8) {
            if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
                guard hasVision else {
                    attachError = String(localized: "This model can't read images.")
                    continue
                }
                accepted = true
                _ = provider.loadDataRepresentation(forTypeIdentifier: UTType.image.identifier) { data, _ in
                    Task { @MainActor in
                        guard let data else {
                            attachError = String(localized: "The photo couldn't be read.")
                            return
                        }
                        await addImage { AttachmentImage.jpeg(from: data) }
                    }
                }
            } else if provider.hasItemConformingToTypeIdentifier(UTType.item.identifier) {
                accepted = true
                load(provider, as: UTType.item.identifier)
            }
        }
        return accepted
    }

    private func load(_ provider: NSItemProvider, as type: String) {
        let name = provider.suggestedName
        // The file only exists inside the callback, so it is read there.
        _ = provider.loadFileRepresentation(forTypeIdentifier: type) { url, _ in
            let data = url.flatMap { try? Data(contentsOf: $0) }
            // The temporary copy is often named generically ("text.txt"); the
            // sender's name is the one the user recognises.
            let ext = url?.pathExtension ?? ""
            let filename = name.map { ext.isEmpty || !($0 as NSString).pathExtension.isEmpty ? $0 : "\($0).\(ext)" }
                ?? url?.lastPathComponent ?? "file"
            Task { @MainActor in
                guard let data else {
                    attachError = String(localized: "\(filename) couldn't be read.")
                    return
                }
                await add(data: data, filename: filename)
            }
        }
    }

    /// A picked photo opens full screen on a tap (Discord: watsonldac).
    private func open(_ a: ComposerAttachment) -> (() -> Void)? {
        guard case .image(let ui) = a.kind, let lightbox else { return nil }
        return { lightbox.item = Lightbox.Item(image: ui, url: a.dataURL) }
    }

    private func remove(_ a: ComposerAttachment) {
        Haptics.selection()
        withAnimation(Motion.snappy) { attachments.removeAll { $0.id == a.id } }
    }

    private func cancelReply() {
        Haptics.selection()
        model.cancelReply()
    }

    private func cancelEdit() {
        Haptics.selection()
        model.cancelEdit()
        setText("")
        tokens = []
        restoreDraft()
        dismissFocus()
    }

    private func requestFocus() {
        if tapDictating {
            Task { @MainActor in focusRequest &+= 1 }
        } else {
            focusRequest &+= 1
        }
    }

    private func dismissFocus() {
        editing = false
        hideKeyboard()
    }

    /// Put the thread's unsent text and attachments back into the field.
    private func restoreDraft() {
        guard let draftKey else { return }
        if attachments.isEmpty, let kept = Self.keptAttachments[MacScope.key(draftKey, model.mac)] { attachments = kept }
        guard let saved = ComposerDrafts.load(draftKey, mac: model.mac) else { return }
        let (plain, refs) = ComposerReferences.unmaterialize(saved)
        justSent = nil
        tokens = refs
        setText(plain)
    }

    /// A quick phrase picked off Send's hold fills the message, to be read
    /// over or added to and sent with Send (X: @iamforu_: picking one sent
    /// it at once). With Send Right Away on it goes out as if typed and sent
    /// (into a running reply, it steers it, like any send then).
    private func sendPhrase(_ phrase: String) {
        guard !canSend, model.editing == nil else { return }
        setText(phrase)
        tokens = []
        // Read here, not kept as @AppStorage: one Bool fewer to redraw the
        // composer on, and a "YES" from the arguments reads as on.
        if UserDefaults.standard.bool(forKey: QuickPhrases.sendsKey) { primaryAction() } else { requestFocus() }
    }

    /// Text put into the field by code rather than typed. The field's typing
    /// undo still points at ranges of the text it replaced: undone (shake,
    /// three-finger swipe, the shortcut bar's Undo) it edits past the end and
    /// aborts in NSTextStorage — TestFlight crashes after a voice input
    /// method's echo was dropped or the draft was swapped. Forget it.
    private func setText(_ new: String) {
        TextComposition.endComposition()
        text = new
        TextComposition.dropUndo()
    }

    /// Long press on Send while a reply runs: the message waits for the
    /// reply to end, then goes out as a turn of its own.
    private func queueDraft() {
        guard canSend else { return }
        let t = ComposerReferences.materialize(text.trimmingCharacters(in: .whitespacesAndNewlines), tokens: tokens)
        let files = attachments.map { (mediaType: $0.mediaType, dataURL: $0.dataURL, filename: $0.filename) }
        TextComposition.endComposition()
        ComposerHistory.biny.add(text, box: model.threadId)
        text = ""
        TextComposition.dropUndo()
        tokens = []
        attachments = []
        Haptics.impact(.light)
        withAnimation(Motion.snappy) { model.enqueue(text: t, files: files) }
    }

    /// Words the bubble draws just as the field did: plain text, no
    /// mention, skill, quote, note or code fence (those are laid out anew).
    static func flies(_ t: String) -> Bool {
        guard SendFlight.flies(t), !t.contains("```"), LongText.head(t) == nil else { return false }
        let parsed = MessageText.parse(t)
        return parsed.segments == [.text(t)] && parsed.quote == nil && parsed.notes.isEmpty
            && parsed.imageEdit == nil && parsed.pickedElements.isEmpty
    }

    /// While a reply streams, an empty field offers Stop; typed text turns
    /// the button back into Send, which steers the running turn. Talking
    /// with Biny herself there is no Stop: you just keep texting, and what
    /// you send joins the turn she is on.
    private var showsStop: Bool { model.isGenerating && !canSend && !personalChat }

    /// `spoken`: the words were said (hold to talk), so in the personal
    /// chat the reply is read out when it comes (VoiceOut).
    /// `voice`: the recording the words were said as (a voice message).
    /// `byKey`: Return on a hardware keyboard, which keeps typing in the field.
    private func primaryAction(spoken: Bool = false, voice: VoiceNote? = nil, byKey: Bool = false) {
        if showsStop {
            guard stopGuard.beginStop(isGenerating: model.isGenerating) else { return }
            Haptics.impact(.rigid)
            stopGuardTimer?.cancel()
            stopGuardTimer = Task { @MainActor in
                try? await Task.sleep(for: .seconds(StopSendGuard.stopPatience + 0.05))
                guard !Task.isCancelled else { return }
                stopGuardTick &+= 1
            }
            Task { await model.stop() }
            return
        }
        if !byKey && !spoken && stopGuard.isTapGuarded(isGenerating: model.isGenerating) { return }
        guard canSend else { return }
        let t = ComposerReferences.materialize(text.trimmingCharacters(in: .whitespacesAndNewlines), tokens: tokens)
        if voice == nil, model.editing == nil, attachments.isEmpty, let rest = BotNewChat.command(t), let bot = dmBot {
            return startNewChat(bot, draft: rest)
        }
        let files = attachments.map { (mediaType: $0.mediaType, dataURL: $0.dataURL, filename: $0.filename) }
        let wasEditing = model.editing != nil
        let reply = model.takeReply()
        // A third-party keyboard's voice input (Doubao) leaves its words
        // marked; clearing the binding alone left them in the field, and the
        // keyboard committed them back once the message had gone.
        TextComposition.endComposition()
        justSent = SentEcho(text: text.trimmingCharacters(in: .whitespacesAndNewlines), at: Date())
        ComposerHistory.biny.add(text, box: model.threadId)
        // The words leave the field and fly to their bubble, in the frame
        // the field clears (SendFlight).
        if !wasEditing, voice == nil, files.isEmpty, reply?.cite == nil, Self.flies(t) {
            model.flight.start(text: t, from: wordsOrigin.rect)
        }
        let sentText = text
        promptOptimizer.cancel(clearUndo: true)
        text = ""
        TextComposition.clearLeftover(sentText) { [text = $text] in text.wrappedValue.isEmpty }
        // Typing undo recorded against the sent text must not outlive it
        // (see AgentComposerField): undone or deleted over once the field is
        // empty, it edits ranges that are gone and aborts in NSTextStorage.
        TextComposition.dropUndo()
        tokens = []
        attachments = []
        // Sending an edit leaves the unsent draft where it was. Anything
        // else is the draft going out: it leaves the disk here, not only
        // in `onChange(of: text)`, so a composer rebuilt before that runs
        // can never restore (`onAppear`) words that were sent.
        if wasEditing {
            restoreDraft()
        } else if let draftKey {
            ComposerDrafts.save(draftKey, "", mac: model.mac)
            ComposerDrafts.flush()
            Self.keptAttachments[MacScope.key(draftKey, model.mac)] = nil
        }
        Haptics.impact(.light)
        heldWords = false
        // Settings → Voice → Read Biny's replies aloud: the reply to a
        // message sent here, said or typed, in any chat, is read out when
        // the turn ends, as on desktop (Discord: tangcuyu).
        VoiceOut.shared.expectReply(thread: model.threadId, messages: model.messages)
        Task { await model.send(text: t, files: files, replyTo: reply, voice: voice) }
        // The on-screen keyboard goes down once the message is off, so the
        // composer drops to the bottom and the reply has the screen (Discord:
        // Been). A hardware keyboard has nothing on screen to put away.
        //
        // Never by `focused = false`, and never in this turn (Discord: Ian,
        // iOS/iPadOS 27.0: Send with the keyboard up froze the whole app,
        // the caret still blinking; with it down, Send was fine). The field
        // lives in a safeAreaBar, where FocusState doesn't track it (see
        // `FieldEditingProbe`); a FocusState write there made SwiftUI resign
        // the field from inside its own update, in the same transaction as
        // the cleared field, the new bubble and the pin to it. The resign
        // posts end-editing and keyboard-hide at once, which wrote `editing`
        // and changed the safe area mid-update, and 27.0 re-entered layout
        // for good. A tap on the conversation (`hideKeyboard`) always put
        // the keyboard away safely: the same UIKit resign, outside any
        // SwiftUI update. So it is that, a beat later, once the send has
        // laid out; `focused` follows from UIKit's end of editing.
        if ComposerPrefs.dismissesKeyboard(keep: keepKeyboardAfterSend, byKey: byKey, hardwareKeyboard: GCKeyboard.coalesced != nil,
                                           system: ProcessInfo.processInfo.operatingSystemVersion) {
            holdFocusUntil = .distantPast
            DispatchQueue.main.asyncAfter(deadline: .now() + ComposerPrefs.dismissDelay) {
                // A Return or a tap since may have asked to keep typing.
                guard Date() >= holdFocusUntil else { return }
                hideKeyboard()
            }
        }
    }

    /// A swipe on the field: the message sent before (up) or after (down).
    private func recallHistory(older: Bool) {
        guard let recalled = ComposerHistory.biny.step(box: model.threadId, older: older, text: text) else { return }
        guard recalled != text else { return }
        justSent = nil
        tokens = []
        setText(recalled)
        Haptics.selection()
    }

    // MARK: Voice

    /// Holding to talk in Biny's conversation sends a voice message: the
    /// recording, with the words under it. Anywhere else (and for an edit,
    /// which is text) only the words go.
    private var recordsVoice: Bool { personalChat && model.editing == nil }

    private func startTapDictation() {
        handsFree = false
        Haptics.impact(.light)
        dismissFocus()
        Task { await dictation.start() }
    }

    private func beginHold(byZone: Bool, byMic: Bool = false) {
        // Words still settling or being polished keep the panel: a second
        // press must not start over and drop them.
        guard hold == nil else { return }
        Haptics.impact(.medium)
        holdByZone = byZone
        holdByMic = byMic
        // As in WeChat, the keyboard goes away for the recording.
        dismissFocus()
        holdNoteTask?.cancel()
        holdNote = nil
        holdAim = .none
        holdPolishing = false
        holdSettled = nil
        holdStartedAt = Date()
        hold = .recording
        let record = recordsVoice
        #if DEBUG
        if DevFlags.dictationSample { dictation.startSample("明天早上九点提醒我给妈妈打电话", recordingVoice: record); return }
        #endif
        Task { await dictation.start(recordingVoice: record) }
    }

    /// The holding finger moved somewhere that changes what letting go
    /// does. Onto a button: a firm tick; anything else, in or out: a light
    /// one, so both arriving and leaving are felt.
    private func aimHold(_ aim: HoldToTalk.Aim) {
        guard hold == .recording, aim != holdAim else { return }
        holdAim = aim
        if aim.onButton { Haptics.impact(.rigid) } else { Haptics.selection() }
    }

    /// The field mic let go: a tap dictates into the field; a hold ends as usual.
    private func micReleased(_ outcome: HoldToTalk.Outcome) {
        if outcome == .tap { startTapDictation() } else { endHold(outcome) }
    }

    private func endHold(_ outcome: HoldToTalk.Outcome) {
        if outcome == .tap {
            requestFocus()
            return
        }
        guard hold == .recording else { return }
        holdAim = .none
        // Couldn't listen (no permission, no model): the pill says why,
        // with its × to dismiss; a refused microphone also gets the alert.
        if case .failed = dictation.state {
            hold = nil
            if !dictation.accessDenied { Haptics.notify(.error) }
            return
        }
        switch outcome {
        case .send where holdByMic:
            // The mic's hold: the words join what was typed, unsent.
            editHold()
        case .tap, .send:
            // Let go: the words are sent, as in WeChat. Nothing heard,
            // nothing sent; the composer just settles back.
            hold = .sending
            Task {
                let (words, recording) = await dictation.finishRecorded()
                guard hold == .sending else {
                    if let recording { try? FileManager.default.removeItem(at: recording.file) }
                    return
                }
                hold = nil
                guard !words.isEmpty else { return }
                // Words typed before the hold go with what was said.
                let typed = text.trimmingCharacters(in: .whitespacesAndNewlines)
                setText(typed.isEmpty ? words : text + (text.last?.isWhitespace == true ? "" : " ") + words)
                sendSpoken(voice: recording?.note)
            }
        case .cancel:
            Haptics.selection()
            dictation.cancel()
            hold = nil
        case .edit:
            editHold()
        case .polish:
            polishHold()
        case .tooShort:
            // A slip: nothing happens.
            dictation.cancel()
            hold = nil
        }
    }

    /// The card's Edit, pressed while the field is still held: listening
    /// stops and the words go into the field, keyboard up, to correct
    /// before sending. The finger still on the field is let go of later
    /// with nothing more to do (`endHold` wants a recording).
    private func editHold() {
        guard hold == .recording else { return }
        holdAim = .none
        if case .failed = dictation.state {
            hold = nil
            return
        }
        Haptics.selection()
        hold = .sending
        Task {
            let words = await dictation.finish()
            guard hold == .sending else { return }
            hold = nil
            guard !words.isEmpty else { return }
            // Said again just after sending the same: these words are new,
            // not the keyboard putting the sent message back.
            justSent = nil
            let typed = text.trimmingCharacters(in: .whitespacesAndNewlines)
            setText(typed.isEmpty ? words : text + (text.last?.isWhitespace == true ? "" : " ") + words)
            heldWords = true
            requestFocus()
        }
    }

    /// The panel's Polish: listening stops, the computer's model cleans the
    /// words up (POST /api/dictation/polish), and they go into the field,
    /// keyboard up, to look over before sending. A Mac that can't polish
    /// (no tool model, older, out of reach) gets the words as said.
    private func polishHold() {
        guard hold == .recording else { return }
        holdAim = .none
        if case .failed = dictation.state {
            hold = nil
            return
        }
        Haptics.selection()
        hold = .sending
        Task {
            let words = await dictation.finish()
            guard hold == .sending else { return }
            guard !words.isEmpty else {
                hold = nil
                return
            }
            holdSettled = words
            holdPolishing = true
            let api = app.api
            // Never longer than this: then the words as said.
            let polished: String? = await withTaskGroup(of: String?.self) { g in
                g.addTask { try? await api?.polishDictation(words) }
                g.addTask {
                    try? await Task.sleep(for: .seconds(20))
                    return nil
                }
                let first = await g.next() ?? nil
                g.cancelAll()
                return first
            }
            placePolished(polished)
        }
    }

    /// Polish's answer into the field (nil: it failed, or a tap on the
    /// panel skipped it — the words as said).
    private func placePolished(_ polished: String?) {
        guard hold == .sending, holdPolishing, let words = holdSettled else { return }
        holdPolishing = false
        holdSettled = nil
        hold = nil
        let cleaned = polished?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let out = cleaned.isEmpty ? words : cleaned
        justSent = nil
        let typed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        setText(typed.isEmpty ? out : text + (text.last?.isWhitespace == true ? "" : " ") + out)
        heldWords = true
        requestFocus()
        if cleaned.isEmpty {
            Haptics.notify(.warning)
            note(HoldToTalkWords.polishFailed, for: 3)
        }
    }

    /// Said rather than typed: sent at once, and in Biny's conversation
    /// the reply is read out. With the Mac out of reach it waits in the
    /// outbox; the reader is told why nothing comes back yet.
    private func sendSpoken(voice: VoiceNote? = nil) {
        if !app.status.isOnline { note(IntentWords.offline, for: 3) }
        primaryAction(spoken: true, voice: voice)
    }

    // MARK: Shortcuts (BinyIntents.swift)

    /// Only Biny's own conversation takes a shortcut's part; it may arrive
    /// before this composer exists (a cold launch, the thread still being
    /// made), and waits on the model till then.
    /// What another app shared, placed in this chat (ShareTargetSheet):
    /// after the chat's own draft, for the reader to add a word and send.
    private func takeShare() {
        guard let share = app.shareDraft, share.threadId == model.threadId, model.editing == nil else { return }
        app.shareDraft = nil
        if text.isEmpty, attachments.isEmpty { restoreDraft() }
        let p = share.payload
        if !p.text.isEmpty { setText(text.isEmpty ? p.text : text + "\n" + p.text) }
        var files: [(data: Data, name: String)] = []
        for (i, f) in p.files.enumerated() {
            if let data = ShareInbox.data(of: i, in: p) {
                files.append((data, f.name))
            } else {
                attachError = String(localized: "\(f.name) couldn't be read.")
            }
        }
        if !files.isEmpty { Task { [files] in for f in files { await add(data: f.data, filename: f.name) } } }
        ShareInbox.remove(p.id)
        requestFocus()
    }

    private func takeIntent() {
        guard let intent = app.composerIntent else { return }
        switch intent.action {
        case .newChat:
            guard !personalChat, model.draftId != nil else { return }
        case .personalChat, .voiceChat, .send:
            guard personalChat else { return }
        case .agents:
            return
        }
        app.composerIntent = nil
        guard !intent.expired else { return }
        switch intent.action {
        case .newChat, .personalChat:
            focusForShortcut()
        case .voiceChat:
            listenForShortcut()
        case .send(let words):
            Haptics.impact(.light)
            if !app.status.isOnline { note(IntentWords.offline, for: 3) }
            VoiceOut.shared.forgetReply(thread: model.threadId)
            Task { await model.send(text: words, files: [], replyTo: nil) }
        case .agents:
            break
        }
    }

    /// Raises the keyboard once the scene is active (a cold widget or shortcut
    /// launch can appear before the window accepts first responder).
    private func focusForShortcut() {
        Task { @MainActor in
            for _ in 0..<40 where UIApplication.shared.applicationState != .active {
                try? await Task.sleep(for: .milliseconds(50))
            }
            guard !editing, !tapDictating, hold == nil else { return }
            requestFocus()
        }
    }

    /// As if the field were being held, with nothing to hold: the pill
    /// listens, its button sends, its × drops it. No permission yet asks
    /// for it; a refused one gets the "Microphone is off" alert.
    private func listenForShortcut() {
        guard hold == nil, !dictation.isActive else { return }
        dismissFocus()
        holdNoteTask?.cancel()
        holdNote = nil
        if case .offline = app.status {
            // Words can be taken down without the Mac; say where they go.
            note(IntentWords.offline, for: 3)
            app.resume()
        }
        handsFree = true
        Haptics.impact(.medium)
        Task {
            // A cold launch shows this page before the scene is active, and
            // the microphone won't open for an app still in the background.
            for _ in 0..<60 where UIApplication.shared.applicationState != .active {
                try? await Task.sleep(for: .milliseconds(50))
            }
            guard handsFree, hold == nil else { return }
            #if DEBUG
            if DevFlags.dictationSample { dictation.startSample("明天早上九点提醒我给妈妈打电话"); return }
            #endif
            await dictation.start()
        }
    }

    private func interruptHold() {
        guard hold == .recording else { return }
        holdAim = .none
        if case .failed = dictation.state {} else { dictation.cancel() }
        hold = nil
    }

    private func note(_ message: String, for seconds: Double = 1.6) {
        holdNote = message
        holdNoteTask?.cancel()
        holdNoteTask = Task {
            try? await Task.sleep(for: .seconds(seconds))
            guard !Task.isCancelled else { return }
            holdNote = nil
        }
    }

    // MARK: `/` and `@`

    private func textChanged(_ new: String) {
        // A pasted reference (`@[label](biny://…)`, e.g. from Copy Reference)
        // becomes an @ chip like a picked one.
        if new.contains("](biny://") {
            let (plain, refs) = ComposerReferences.unmaterialize(new)
            for r in refs where !tokens.contains(r) { tokens.append(r) }
            setText(plain)
            return
        }
        tokens = ComposerReferences.prune(tokens, in: new)
        let opened = ComposerTrigger.open(in: new, closedSlash: dismissedSlashStart)
        dismissedSlashStart = opened.closedSlash
        var next = opened.trigger
        if case .at(_, let start) = next, start == dismissedAtStart { next = nil }
        // An `@` run that begins with a picked reference's label is that
        // reference (plus whatever follows it), not a new search — so text
        // restored for editing, or typed after a pick, keeps the panel closed.
        if case .at(let query, _) = next, tokens.contains(where: { query == $0.label || query.hasPrefix($0.label + " ") }) { next = nil }
        if case .at = next {} else { dismissedAtStart = nil }
        if next != trigger { trigger = next }
        switch next {
        case .slash:
            loadCatalog()
        case .at(let query, _):
            loadKinds()
            search(query)
        case nil:
            searchTask?.cancel()
            searching = false
            if !results.isEmpty { results = [] }
        }
    }

    /// Esc or a tap outside: the open list goes, and stays gone while the
    /// same `/` or `@` is typed after.
    private func closeTrigger() {
        switch trigger {
        case .slash(_, let start): dismissedSlashStart = start
        case .at(_, let start): dismissedAtStart = start
        case nil: return
        }
        trigger = nil
        searchTask?.cancel()
        searching = false
    }

    /// Replace the run the trigger covers (from its `/` or `@` to the end).
    private func replaceRun(with replacement: String) {
        guard let trigger else { return }
        let chars = Array(text)
        let head = String(chars[..<min(trigger.start, chars.count)])
        setText(head + replacement)
    }

    private func loadCatalog() {
        guard skills == nil || prompts == nil || plugins == nil, catalogTask == nil, let api = app.api else { return }
        let path = app.workspaces.first { $0.id == model.workspaceId }?.path
        catalogTask = Task {
            async let s = api.skills(workspacePath: path)
            async let p = api.prompts()
            async let c = api.pluginCommands()
            skills = (try? await s)?.filter(\.enabled) ?? []
            prompts = (try? await p) ?? []
            plugins = (try? await c) ?? []
            catalogTask = nil
        }
    }

    private func loadKinds() {
        guard kinds.isEmpty, let api = app.api else { return }
        Task { kinds = (try? await api.referenceKinds()) ?? [] }
    }

    private func search(_ query: String) {
        searchTask?.cancel()
        guard let api = app.api else { return }
        let scope = ReferenceScope(query: query, kinds: kinds)
        let threadId = model.draftId == nil || model.thread != nil ? model.threadId : nil
        let workspaceId = model.workspaceId
        searching = true
        searchTask = Task {
            // The desktop picker's debounce; a keystroke burst is one request.
            try? await Task.sleep(for: .milliseconds(120))
            guard !Task.isCancelled else { return }
            let limit = scope.kind != nil ? 40 : (scope.text.isEmpty ? 4 : 6)
            let found = (try? await api.searchReferences(query: scope.text, kinds: scope.kind.map { [$0.kind] } ?? [], threadId: threadId, workspaceId: workspaceId, limitPerKind: limit)) ?? []
            guard !Task.isCancelled else { return }
            results = found
            searching = false
        }
    }

    private func pickSkill(_ skill: SkillInfo) {
        Haptics.selection()
        let base = { () -> String in
            guard let trigger else { return text }
            return String(Array(text)[..<min(trigger.start, text.count)])
        }()
        if ComposerSkills.contains(base, skill: skill) {
            setText(ComposerSkills.remove(base, skill: skill))
        } else {
            let sep = base.isEmpty || base.last!.isWhitespace ? "" : " "
            setText(base + sep + ComposerSkills.token(for: skill) + " ")
        }
        Task { await model.toggleSkill(skill.id) }
    }

    /// A saved prompt is sent as the message, as the desktop does.
    private func pickPrompt(_ prompt: PromptInfo) {
        Haptics.selection()
        replaceRun(with: prompt.content)
        trigger = nil
        primaryAction()
    }

    /// A plugin's command runs on the computer; what is typed stays, as on the desktop.
    private func pickPlugin(_ command: PluginCommandInfo) {
        Haptics.impact(.light)
        replaceRun(with: "")
        setText(text.trimmingCharacters(in: .whitespaces))
        trigger = nil
        Task { await model.runPluginCommand(command) }
    }

    private func runCompact() {
        Haptics.impact(.light)
        replaceRun(with: "")
        setText(text.trimmingCharacters(in: .whitespaces))
        trigger = nil
        Task { await model.compact() }
    }

    /// The bot whose 1:1 chat this is.
    private var dmBot: BotProfile? {
        let id = model.threadId
        return app.bots.bots.first { $0.dmThreadId == id }
    }

    private func runNew() {
        guard let bot = dmBot else { return }
        replaceRun(with: "")
        trigger = nil
        startNewChat(bot, draft: ComposerReferences.materialize(text.trimmingCharacters(in: .whitespacesAndNewlines), tokens: tokens))
    }

    /// What was typed after /new goes along to the new chat's field. It
    /// leaves this one only once the new chat is there.
    private func startNewChat(_ bot: BotProfile, draft: String) {
        guard !startingNewChat else { return }
        startingNewChat = true
        Haptics.impact(.light)
        Task {
            defer { startingNewChat = false }
            do {
                try await BotNewChat.start(app, bot: bot, draft: draft)
                setText("")
                tokens = []
                if let draftKey {
                    ComposerDrafts.save(draftKey, "", mac: model.mac)
                    ComposerDrafts.flush()
                }
            } catch {
                newChatError = error.localizedDescription
            }
        }
    }

    private func pickKind(_ kind: ReferenceKindInfo) {
        Haptics.selection()
        replaceRun(with: "@\(kind.kind):")
    }

    private func clearKind() {
        Haptics.selection()
        replaceRun(with: "@")
    }

    private func pickReference(_ c: ReferenceCandidate) {
        Haptics.selection()
        guard let trigger else { return }
        let label = ComposerReferences.allocateLabel(c.title, uri: c.uri, existing: tokens)
        if !tokens.contains(where: { $0.uri == c.uri && $0.label == label }) {
            tokens.append(ComposerReferenceToken(label: label, uri: c.uri, kind: c.kind))
        }
        dismissedAtStart = trigger.start
        replaceRun(with: "@\(label) ")
    }
}

/// `@kind:query` (or full-width `：` from a CJK keyboard) narrows the search
/// to one kind; the prefix is any of the kind's aliases (id, label, localized
/// label, short prefixes). Without a colon, `matchingKinds` offers kind pills
/// whose alias starts with the typed query (e.g. `@sub` → Subagent).
struct ReferenceScope {
    let kind: ReferenceKindInfo?
    let text: String
    let matchingKinds: [ReferenceKindInfo]

    init(query: String, kinds: [ReferenceKindInfo]) {
        if let colon = query.firstIndex(where: { $0 == ":" || $0 == "：" }), colon > query.startIndex {
            let alias = String(query[..<colon])
            if let k = kinds.first(where: { $0.available && $0.matches(alias: alias) }) {
                kind = k
                text = String(query[query.index(after: colon)...]).trimmingCharacters(in: .whitespaces)
                matchingKinds = []
                return
            }
        }
        kind = nil
        let trimmed = query.trimmingCharacters(in: .whitespaces)
        text = trimmed
        matchingKinds = trimmed.isEmpty ? [] : kinds.filter { $0.available && $0.matchesPrefix(trimmed) }
    }
}

/// "Editing" banner above the field: what is being rewritten, and a way out.
struct EditingStrip: View {
    let text: String
    let cancel: () -> Void
    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "pencil").font(.caption.weight(.semibold)).foregroundStyle(Theme.accent)
            VStack(alignment: .leading, spacing: 1) {
                Text("Editing").font(.caption.weight(.semibold)).foregroundStyle(Theme.accent)
                Text(text).font(.caption).foregroundStyle(.secondary).lineLimit(1)
            }
            Spacer(minLength: 0)
            Button(action: cancel) {
                Image(systemName: "xmark")
                    .font(.caption.weight(.bold))
                    .foregroundStyle(.secondary)
                    .frame(width: 28, height: 28)
                    .contentShape(Circle())
            }
            .buttonStyle(.pressable)
            .accessibilityLabel("Cancel editing")
        }
        .padding(.leading, 12)
        .padding(.trailing, 4)
        .padding(.vertical, 6)
        .background(Theme.Surface.code, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .padding(.horizontal, Theme.Spacing.gutter)
        .padding(.top, 6)
    }
}

/// "Replying to …" banner above the field: whose message, its first line,
/// and a way out. Same frame as the editing banner.
/// The quote a message being written answers, over the composer: Biny's
/// chats and an agent's alike.
struct ReplyStrip: View {
    let title: Text
    let cite: Cite?
    var excerpt = ""
    let cancel: () -> Void

    init(reply: ReplyTo, cancel: @escaping () -> Void) {
        title = reply.role == .user ? Text("Replying to yourself") : Text("Replying to Biny")
        cite = reply.cite
        excerpt = reply.excerpt
        self.cancel = cancel
    }

    init(title: Text, cite: Cite, cancel: @escaping () -> Void) {
        self.title = title
        self.cite = cite
        self.cancel = cancel
    }

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "arrowshape.turn.up.left").font(.caption.weight(.semibold)).foregroundStyle(Theme.accent)
            VStack(alignment: .leading, spacing: 1) {
                title.font(.caption.weight(.semibold)).foregroundStyle(Theme.accent)
                if let cite {
                    CiteText(cite: cite, lineLimit: 2)
                } else {
                    Text(excerpt.isEmpty ? String(localized: "Attachment") : excerpt).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                }
            }
            Spacer(minLength: 0)
            Button(action: cancel) {
                Image(systemName: "xmark")
                    .font(.caption.weight(.bold))
                    .foregroundStyle(.secondary)
                    .frame(width: 28, height: 28)
                    .contentShape(Circle())
            }
            .buttonStyle(.pressable)
            .accessibilityLabel("Cancel reply")
            .accessibilityIdentifier("cancelReply")
        }
        .padding(.leading, 12)
        .padding(.trailing, 4)
        .padding(.vertical, 6)
        .background(Theme.Surface.code, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .padding(.horizontal, Theme.Spacing.gutter)
        .padding(.top, 6)
    }
}

/// A pending attachment: a photo thumbnail or a document chip, with a
/// remove button in the corner.
private struct AttachmentThumb: View {
    let attachment: ComposerView.ComposerAttachment
    var open: (() -> Void)? = nil
    let remove: () -> Void

    var body: some View {
        Group {
            switch attachment.kind {
            case .image(let ui):
                Image(uiImage: ui)
                    .resizable().scaledToFill()
                    .frame(width: 64, height: 64)
                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .contentShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .onTapGesture { open?() }
                    .accessibilityAddTraits(open == nil ? [] : .isButton)
                    .accessibilityIdentifier("composerAttachmentImage")
            case .file(let bytes):
                HStack(spacing: 8) {
                    Image(systemName: FileKind.of(name: attachment.filename, isDirectory: false).symbol)
                        .font(.title3)
                        .foregroundStyle(Theme.accent)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(attachment.filename).font(.caption.weight(.medium)).lineLimit(1)
                        Text(ByteCountFormatter.string(fromByteCount: Int64(bytes), countStyle: .file))
                            .font(.caption2).foregroundStyle(.secondary)
                    }
                }
                .padding(.horizontal, 10)
                .frame(height: 64)
                .frame(maxWidth: 200, alignment: .leading)
                .background(Theme.Surface.code, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            }
        }
        .overlay(alignment: .topTrailing) {
            Button(action: remove) {
                Image(systemName: "xmark.circle.fill")
                    .font(.body)
                    .foregroundStyle(.white, .black.opacity(0.6))
            }
            .offset(x: 6, y: -6)
            .accessibilityLabel("Remove attachment")
        }
    }
}

/// Photos leave the phone at most 1600 px on the long side, as JPEG.
/// Sizes are in pixels: a UIGraphicsImageRenderer left at the screen scale
/// turned "1600" into 4800 px and multi-megabyte uploads.
enum AttachmentImage {
    static let maxPixels = 1600

    static func isDecodable(_ data: Data) -> Bool {
        guard let src = CGImageSourceCreateWithData(data as CFData, nil) else { return false }
        return CGImageSourceGetCount(src) > 0
    }

    /// Decodes straight to the target size, so a 48 MP original is never
    /// held in memory at full resolution. Honors EXIF orientation.
    static func jpeg(from data: Data) -> Data? {
        guard let src = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixels,
            kCGImageSourceShouldCacheImmediately: true,
        ]
        guard let cg = CGImageSourceCreateThumbnailAtIndex(src, 0, options as CFDictionary) else { return nil }
        return UIImage(cgImage: cg).jpegData(compressionQuality: 0.85)
    }

    /// For camera captures, which arrive as a decoded UIImage.
    static func jpeg(from image: UIImage) -> Data? {
        let width = image.size.width * image.scale, height = image.size.height * image.scale
        guard width > 0, height > 0 else { return nil }
        let k = min(1, CGFloat(maxPixels) / max(width, height))
        let target = CGSize(width: (width * k).rounded(), height: (height * k).rounded())
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        return UIGraphicsImageRenderer(size: target, format: format).jpegData(withCompressionQuality: 0.85) { _ in
            image.draw(in: CGRect(origin: .zero, size: target))
        }
    }
}

struct CameraPicker: UIViewControllerRepresentable {
    let onImage: (UIImage?) -> Void
    @Environment(\.dismiss) private var dismiss

    func makeCoordinator() -> Coordinator { Coordinator(self) }
    func makeUIViewController(context: Context) -> UIImagePickerController {
        let c = UIImagePickerController()
        c.sourceType = UIImagePickerController.isSourceTypeAvailable(.camera) ? .camera : .photoLibrary
        c.delegate = context.coordinator
        return c
    }
    func updateUIViewController(_ uiViewController: UIImagePickerController, context: Context) {}

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let parent: CameraPicker
        init(_ p: CameraPicker) { parent = p }
        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            parent.onImage(info[.originalImage] as? UIImage)
            parent.dismiss()
        }
        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
            parent.onImage(nil)
            parent.dismiss()
        }
    }
}

/// The text field being typed in, for what SwiftUI's TextField doesn't
/// expose: whether an input method is composing, and a line break.
@MainActor enum TextComposition {
    private static weak var found: UIResponder?

    private static var firstResponder: UIResponder? {
        found = nil
        UIApplication.shared.sendAction(#selector(UIResponder.biny_reportFirstResponder), to: nil, from: nil, for: nil)
        return found
    }

    /// A word an input method (pinyin, kana) is still composing: Return
    /// then commits it rather than sending.
    static var isComposing: Bool { (firstResponder as? UITextInput)?.markedTextRange != nil }

    /// Take the word being composed as it stands, and keep typing.
    static func commitComposition() {
        guard let field = firstResponder else { return }
        if let input = field as? UITextInput, let range = input.markedTextRange, let word = input.text(in: range) {
            input.unmarkText()
            // Typed back over itself, so the bound text hears of the word.
            input.replace(range, withText: word)
        }
        refocus(field)
    }

    /// Settle a word an input method is still composing, as it stands.
    static func endComposition() {
        guard let input = firstResponder as? UITextInput, input.markedTextRange != nil else { return }
        input.unmarkText()
    }

    /// The field still showing the words just sent once its text was
    /// cleared in code: SwiftUI can leave the field drawing the old text
    /// while its binding is already empty, and then no onChange ever says
    /// so (Discord: lxcontract). Checked on the field itself, twice, after
    /// SwiftUI and the keyboard have had their turn, while the binding is
    /// still empty; only the sent words are cleared, never anything typed
    /// since or a failed send put back.
    static func clearLeftover(_ sent: String, while empty: @escaping () -> Bool) {
        let sent = sent.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !sent.isEmpty else { return }
        Task { @MainActor in
            for wait in [50, 350] {
                try? await Task.sleep(for: .milliseconds(wait))
                guard empty(), let input = firstResponder as? UITextInput,
                      let all = input.textRange(from: input.beginningOfDocument, to: input.endOfDocument),
                      let shown = input.text(in: all),
                      shown.trimmingCharacters(in: .whitespacesAndNewlines) == sent else { continue }
                if input.markedTextRange != nil { input.unmarkText() }
                if let again = input.textRange(from: input.beginningOfDocument, to: input.endOfDocument) {
                    input.replace(again, withText: "")
                }
            }
        }
    }

    /// Forget typing undo once the field's text was replaced in code; run
    /// after SwiftUI has pushed the new text into the field.
    static func dropUndo() {
        guard let field = firstResponder else { return }
        DispatchQueue.main.async { field.undoManager?.removeAllActions() }
    }

    /// Break the line at the cursor.
    static func insertNewline() { (firstResponder as? UIKeyInput)?.insertText("\n") }

    /// A vertical TextField ends editing on a hardware Return even when the
    /// key press is handled; put the cursor back once it has.
    static func keepEditing() {
        guard let field = firstResponder else { return }
        refocus(field)
    }

    /// The field may let go on the next turn of the run loop or a little
    /// later (the input method finishing its own Return); look again over
    /// the next few tenths of a second.
    private static func refocus(_ field: UIResponder) {
        for delay in [0.0, 0.05, 0.15, 0.3, 0.5] {
            DispatchQueue.main.asyncAfter(deadline: .now() + delay) {
                if (field as? UIView)?.window != nil, !field.isFirstResponder { field.becomeFirstResponder() }
            }
        }
    }

    fileprivate static func report(_ responder: UIResponder) { found = responder }
}

extension UIResponder {
    @objc fileprivate func biny_reportFirstResponder() { TextComposition.report(self) }
}

/// What the composer does with the keyboard after a send.
enum ComposerPrefs {
    static let keepKeyboardKey = "composer.keepKeyboardAfterSend"
    /// How long after a send the keyboard goes down: after the send's own
    /// update and layout, so the two never share a pass (see `primaryAction`).
    static let dismissDelay: TimeInterval = 0.05

    static func dismissesKeyboard(keep: Bool, byKey: Bool, hardwareKeyboard: Bool,
                                  system: OperatingSystemVersion = ProcessInfo.processInfo.operatingSystemVersion) -> Bool {
        sendCanDismiss(system) && !keep && !byKey && !hardwareKeyboard
    }

    /// Whether this system may put the keyboard away after a send at all.
    /// Not on iOS 27.0: there it froze the whole app on every send with the
    /// on-screen keyboard up, the caret still blinking (Discord: Ian, an
    /// iPhone on 27.0; his iPad, typed on a hardware keyboard, never put
    /// one away and was fine). Every build from the one that added this
    /// (202611231612) hung, whether the keyboard went down by a FocusState
    /// write in the send's own update or by UIKit's resign a beat later,
    /// and every one before it was fine; the keyboard simply stays up
    /// there, as it did then.
    static func sendCanDismiss(_ v: OperatingSystemVersion) -> Bool {
        !(v.majorVersion == 27 && v.minorVersion == 0)
    }
}

/// What the composer's mic does, for the button the chat draws beside Hide
/// Keyboard (ThreadModel.composerMic).
struct ComposerMicActions {
    let onTap: () -> Void
    let onHoldBegan: () -> Void
    let onMove: (_ aim: HoldToTalk.Aim) -> Void
    let onRelease: (_ outcome: HoldToTalk.Outcome) -> Void
    let onInterrupted: () -> Void
}

/// The composer's mic as a round button over the composer's corner, beside
/// Hide Keyboard and in the same chrome: away from Send, which a thumb
/// reaching for it kept missing onto the mic at the field's end (Discord:
/// Been). A tap dictates into the field; a hold talks, the words unsent.
struct ComposerMicButton: View {
    let actions: ComposerMicActions
    var held = false
    var size: CGFloat = 36

    var body: some View {
        Image(systemName: "mic")
            .font(.footnote.weight(.semibold))
            .foregroundStyle(Theme.Text.primary)
            .frame(width: size, height: size)
            .floatingChrome(Circle(), interactive: false)
            .opacity(held ? 0 : 1)
            .overlay {
                HoldToTalkZone(onTap: actions.onTap,
                               onHoldBegan: actions.onHoldBegan,
                               onMove: actions.onMove,
                               onRelease: actions.onRelease,
                               onInterrupted: actions.onInterrupted)
            }
            .transition(.scale(scale: 0.9, anchor: .bottom).combined(with: .opacity))
            .accessibilityElement()
            .accessibilityLabel("Dictate")
            .accessibilityAddTraits(.isButton)
            .accessibilityAction { actions.onTap() }
            .accessibilityIdentifier("composerMic")
    }
}
