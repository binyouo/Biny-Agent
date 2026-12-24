// Native UIKit UICollectionView message list backing ChatView.
//
// Replaces SwiftUI's ScrollView + LazyVStack (which split messages across a
// lazy head and eager tail and still dropped visible rows into blank
// estimation voids on sends, keyboard resizes, and uneven row heights).
// Every message lives as an individual self-sizing UIHostingConfiguration cell
// in a single flat diffable section keyed by RowKeys (`sendKey`), so rows
// never cross container boundaries and UIKit always materializes cells
// intersecting the visible bounds.

import SwiftUI
import UIKit

enum ChatListSection: Hashable, Sendable {
    case main
}

enum ChatListItem: Hashable, Sendable {
    case loadEarlier
    case message(String) // KeyedMessage.id (`sendKey`)
    /// A row of a long reply after the reply's own (LongText.rows): the
    /// reply's sendKey and the row's index, from 1.
    case more(String, Int)
    case personalPatTail
    case thinking
    case error
    case stoppedSteers
    /// How to add the browser extension the last turn needed.
    case browserGuide
}

/// Environment values from ChatView's SwiftUI hierarchy forwarded into each
/// `UIHostingConfiguration` cell root.
struct ChatCellEnvironment {
    let app: AppModel
    let model: ThreadModel
    let lightbox: Lightbox
    let personalChat: Bool
    let openOnComputer: OpenOnComputer?
    let herdrComputer: String?
    let citeJumper: CiteJumper?
    let holdSettledActivity: Bool
    /// A bot room or a bot's own chat: its rows are plain messenger bubbles
    /// (BotIMStream), not the agent chat's work log. Nil for every other chat.
    let botIM: BotIMKind?
    /// The computer's whole screen, over the chat.
    let openScreen: () -> Void

    /// Whether a row built in the other one has to be told of this one.
    @MainActor
    func differs(from other: Self) -> Bool {
        model !== other.model || personalChat != other.personalChat || holdSettledActivity != other.holdSettledActivity
            || herdrComputer != other.herdrComputer || botIM != other.botIM
    }
}

/// Equatable snapshot of everything a message cell needs; constructed lazily
/// only for visible cells so streaming ticks are O(1) even on 4,000-row chats.
struct ChatRowPayload: Equatable {
    let sendKey: String
    let message: ChatMessage
    let isLast: Bool
    let generating: Bool
    let stamped: Bool
    let pats: [Date]
    let turnFold: [TurnFold.Segment]
    let recoveryRepeat: Bool
    let compaction: ChatMessage?
    let compactionInlined: Bool
    let steerState: SteeringDeliveryState?
    let flashed: Bool
    let impactToken: Int
    let citeMark: CiteMark?
    let personalChat: Bool
    let holdSettledActivity: Bool
    /// The words this reply ends with when the list goes on with them in
    /// rows of their own (LongText.rows).
    let longTail: String?
    /// A bot room's or bot DM's bubble for this message (BotIMStream); nil in
    /// every other chat.
    let im: BotIMLayout.Row?
}

@MainActor
@Observable
final class SendRippleBox {
    var value = SendRipple()
}

@MainActor
@Observable
final class CellPayloadBox {
    var payload: ChatRowPayload
    var touchRipples: TouchRipples?
    var env: ChatCellEnvironment
    /// Built ahead, a block at a time.
    @ObservationIgnored let slices: RowSlices?

    init(payload: ChatRowPayload, touchRipples: TouchRipples?, env: ChatCellEnvironment, slices: RowSlices? = nil) {
        self.slices = slices
        self.payload = payload
        self.touchRipples = touchRipples
        self.env = env
    }
}

private struct SendRippleBoxModifier: ViewModifier {
    let box: SendRippleBox

    func body(content: Content) -> some View {
        content.environment(\.sendRipple, box.value)
    }
}

private struct ChatMessageCellHost: View {
    let box: CellPayloadBox
    let rippleBox: SendRippleBox

    var body: some View {
        let payload = box.payload
        let env = box.env
        Group {
            // A bot room or a bot DM reads as a messenger: plain bubbles, no
            // reasoning, no tool cards, no activity rows. A message with
            // nothing to say in one (a turn of tool calls, folded context)
            // draws no row at all.
            if env.botIM != nil {
                if let im = payload.im {
                    BotIMRow(info: im, message: payload.message)
                } else {
                    EmptyView()
                }
            } else {
                MessageRow(
                    message: payload.message,
                    isLast: payload.isLast,
                    generating: payload.generating,
                    stamped: payload.stamped,
                    pats: payload.pats,
                    turnFold: payload.turnFold,
                    recoveryRepeat: payload.recoveryRepeat,
                    compaction: payload.compaction,
                    compactionInlined: payload.compactionInlined,
                    steerState: payload.steerState
                )
                .equatable()
                .id(payload.sendKey)
            }
        }
        .modifier(SendRippleBoxModifier(box: rippleBox))
        .environment(\.sendRippleLeaves, true)
        .environment(\.touchRipples, box.touchRipples)
        .environment(\.citeMark, payload.citeMark)
        .environment(\.personalChat, env.personalChat)
        .environment(\.openOnComputer, env.openOnComputer)
        .environment(\.herdrComputer, env.herdrComputer)
        .environment(\.citeJumper, env.citeJumper)
        .environment(\.holdSettledActivity, env.holdSettledActivity)
        .environment(\.longReplyRows, payload.longTail)
        .environment(\.rowSlices, box.slices)
        .environment(env.app)
        .environment(env.model)
        .environment(env.model.workspace)
        .environment(env.model.flight)
        .environment(env.lightbox)
        .background { ReplyFlash(on: payload.flashed, impactToken: payload.impactToken) }
        .hoverEffectDisabled()
        .modifier(CellTopAnchored())
        // Its view goes on to show another row (BuiltRow.giveView), which
        // starts afresh.
        .id(payload.sendKey)
    }
}

/// A cell's content always laid out at its own height, from the top.
///
/// A reply that wraps onto a new line grows before its cell does: for a
/// frame SwiftUI lays the taller content out in the cell's old height, and
/// the stack squeezed a one-line label (a step's 已思考) to nothing, so
/// everything under it jumped up a line over it and back down the next
/// frame — every line of a streaming reply shook (yetone, 12-23). Here the
/// content keeps its height and that frame's extra line hangs below the
/// cell instead, where the next frame's taller cell takes it in.
struct CellTopAnchored: ViewModifier {
    func body(content: Content) -> some View {
        TopAnchoredLayout { content }
    }
}

struct TopAnchoredLayout: Layout {
    /// A height to measure at: none given, or the fitting extremes.
    nonisolated static func measures(_ height: CGFloat?) -> Bool {
        guard let height else { return true }
        return height <= 0 || height >= 1e6 || !height.isFinite
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let ideal = subviews.reduce(CGSize.zero) { size, sub in
            let s = sub.sizeThatFits(ProposedViewSize(width: proposal.width, height: nil))
            return CGSize(width: max(size.width, s.width), height: max(size.height, s.height))
        }
        let height = Self.measures(proposal.height) ? ideal.height : proposal.height!
        return CGSize(width: proposal.width ?? ideal.width, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for sub in subviews {
            sub.place(at: bounds.origin, anchor: .topLeading, proposal: ProposedViewSize(width: bounds.width, height: nil))
        }
    }
}

struct ChatFooterPayload: Equatable {
    let loadingEarlier: Bool
    let personalPatTailCount: Int
    let retryStatus: RetryStatus?
    let compacting: Bool
    let lastError: String?
    let unsent: Bool
    let stoppedSteerCount: Int
    let personalChat: Bool
    let botIM: BotIMKind?
    /// The message a browser guide stands under.
    let browserGuide: String?
}

/// Ephemeral per-row visual highlights (quote jump flash, impact frame, cite mark, send wave).
struct ChatListHighlights: Equatable {
    let flashedRow: String?
    let impactRow: String?
    let impactToken: Int
    let markedRow: String?
    let citeMark: CiteMark?
    let sendRipple: SendRipple
}

/// Imperative bridge from ChatView events (send, jump, landOnAnswer, toEnd)
/// into the live `ChatCollectionViewController`. Kept out of SwiftUI `@State`
/// invalidation so scroll mutations never re-render the chat tree.
@MainActor
final class ChatCollectionController {
    weak var vc: ChatCollectionViewController? {
        didSet { if vc !== oldValue { vc?.takeSafeArea(safeArea) } }
    }

    /// The page's whole safe area (bar, bands, keyboard, side bars), nil until
    /// SwiftUI has measured it. Handed straight to the list: through the
    /// page's state each step of it as a chat opened ran the whole page and
    /// its composer again (PM-409).
    var safeArea: EdgeInsets? {
        didSet { if safeArea != oldValue { vc?.takeSafeArea(safeArea) } }
    }

    var scrollView: UIScrollView? { vc?.collectionView }
    var userInteracted: Bool { vc?.userInteracted ?? false }

    func scrollToBottom(animated: Bool) {
        vc?.scrollToBottom(animated: animated, userInitiated: true)
    }

    func onSend(holdsExchange: Bool) {
        vc?.handleSend(holdsExchange: holdsExchange)
    }

    func onTurnEnd() {
        vc?.handleTurnEnd()
    }

    func onThreadSwitched() {
        vc?.handleThreadSwitched()
    }

    func jump(to messageId: String, sendKey: String, top: Bool, animated: Bool) {
        vc?.jump(to: messageId, sendKey: sendKey, top: top, animated: animated)
    }

    func landOnAnswer(messageId: String, sendKey: String) {
        vc?.landOnAnswer(messageId: messageId, sendKey: sendKey)
    }

    func logLayout(_ why: String) {
        vc?.logLayout(why)
    }
}

/// Dedicated `UICollectionView` subclass so tests and layout observers can
/// identify the chat transcript scroller and run synchronous bottom-pinning
/// / out-of-bounds clamping inside the same layout pass.
final class ChatListCollectionView: UICollectionView {
    /// What a row is taken to be high until it is made. Too low, and more
    /// rows are made for a page than fit on it, which then stand above it
    /// unseen (postmortem/420); too high only means another pass.
    static let rowEstimate: CGFloat = 240

    var onLayoutPass: (() -> Void)?
    var onWidthWillChange: ((CGFloat, CGFloat) -> Void)?
    private var lastLaidOutWidth: CGFloat = 0
    private(set) var isLayingOut = false

    override func layoutSubviews() {
        let outer = isLayingOut
        isLayingOut = true
        defer { isLayingOut = outer }
        let w = bounds.width
        if w > 0, lastLaidOutWidth > 0, abs(w - lastLaidOutWidth) > 0.5 {
            let old = lastLaidOutWidth
            lastLaidOutWidth = w
            onWidthWillChange?(old, w)
        } else if w > 0, lastLaidOutWidth == 0 {
            lastLaidOutWidth = w
        }
        super.layoutSubviews()
        onLayoutPass?()
    }

    /// Puts a page being opened at its end before any row is made: the layout
    /// is asked where that is. `scrollToItem` lays the list out where it
    /// stands first: a chat being opened stands at its top, and made a page of
    /// its oldest rows only to scroll away from them (postmortem/420).
    func startAtEnd() {
        let section = numberOfSections - 1
        guard section >= 0, numberOfItems(inSection: section) > 0,
              // Has the layout take in the rows there are now.
              layoutAttributesForItem(at: IndexPath(item: numberOfItems(inSection: section) - 1, section: section)) != nil else { return }
        let height = collectionViewLayout.collectionViewContentSize.height
        contentOffset.y = max(-adjustedContentInset.top, height + adjustedContentInset.bottom - bounds.height)
        layoutIfNeeded()
        // Over a conversation that was longer, UIKit is on its way back from
        // beyond the end, to where it took the end to be by the estimates.
        // This stops it. Only after the pass: before it, the page is taken to
        // where UIKit was going, and stays there.
        setContentOffset(contentOffset, animated: false)
    }
}

struct ChatCollectionView: UIViewControllerRepresentable {
    let controller: ChatCollectionController
    let env: ChatCellEnvironment
    let messages: [ChatMessage]
    let isGenerating: Bool
    let streamTick: Int
    let earlierCount: Int
    let loadingEarlier: Bool
    let patDates: [Date]
    let retryStatus: RetryStatus?
    let compacting: Bool
    let lastError: String?
    let unsent: Bool
    let stoppedSteerCount: Int
    /// The browser guides put away (BrowserGuide.Closed).
    let closedGuides: [String]
    let highlights: ChatListHighlights
    let statusExtraBottomInset: CGFloat
    let railHeld: Bool
    let railGrip: TurnRailGrip
    let touchRipples: TouchRipples
    let stillWater: Bool
    let onLoadEarlier: () -> Void
    let onFollowChanged: (Bool) -> Void
    let onAtBottomChanged: (Bool) -> Void
    let onDraggingChanged: (Bool) -> Void
    let onViewportChanged: (CGFloat) -> Void
    let onPaneWidthChanged: (CGFloat) -> Void
    let onRailReport: (String, CGFloat) -> Void

    func makeUIViewController(context: Context) -> ChatCollectionViewController {
        let vc = ChatCollectionViewController()
        controller.vc = vc
        vc.apply(from: self)
        return vc
    }

    func updateUIViewController(_ vc: ChatCollectionViewController, context: Context) {
        controller.vc = vc
        vc.apply(from: self)
    }

    static func dismantleUIViewController(_ vc: ChatCollectionViewController, coordinator: ()) {
        vc.teardown()
    }
}

@MainActor
final class ChatCollectionViewController: UIViewController, UICollectionViewDelegate, UIGestureRecognizerDelegate {
    private static let bottomSlack: CGFloat = 48
    private static let atVeryEndSlack: CGFloat = 4

    private(set) var collectionView: ChatListCollectionView!
    private var dataSource: UICollectionViewDiffableDataSource<ChatListSection, ChatListItem>!

    // Current snapshot & cached derived metadata (avoids O(n) walks on stream ticks)
    private var env: ChatCellEnvironment?
    private var threadId: String = ""
    private var messages: [ChatMessage] = []
    private var rows: [KeyedMessage] = []
    private var items: [ChatListItem] = []
    private(set) var appliedItems: [ChatListItem] = []
    private var sendKeyToIndex: [String: Int] = [:]
    private var messageIdToSendKey: [String: String] = [:]
    private var isGenerating = false
    private var highlights = ChatListHighlights(flashedRow: nil, impactRow: nil, impactToken: 0, markedRow: nil, citeMark: nil, sendRipple: SendRipple())
    private var footer = ChatFooterPayload(loadingEarlier: false, personalPatTailCount: 0, retryStatus: nil, compacting: false, lastError: nil, unsent: false, stoppedSteerCount: 0, personalChat: false, botIM: nil, browserGuide: nil)

    // Cached per-conversation walks
    private var walkSignature: (threadId: String, count: Int, firstId: String?, lastId: String?, generating: Bool, personalChat: Bool, patDates: [Date])?
    private var stamps: Set<String> = []
    private var pats: PersonalPats.Placed = .none
    private var folds: [String: [TurnFold.Segment]] = [:]
    private var recoveryRepeats: Set<String> = []
    private var compactions = CompactionInline.Placement()
    private var steerStates: [String: SteeringDeliveryState] = [:]
    private var guideWant: BrowserGuide.Want?
    /// Finished replies too long for one row, by sendKey: the words they
    /// end with, which the list goes on with in rows of their own.
    private var longTails: [String: String] = [:]
    /// A bot room's or bot DM's messenger layout, by sendKey (BotIMStream).
    /// Empty for every other chat.
    private var imKind: BotIMKind?
    private var imRows: [String: BotIMLayout.Row] = [:]

    // Callbacks & external collaborators
    private var onLoadEarlier: (() -> Void)?
    private var onFollowChanged: ((Bool) -> Void)?
    private var onAtBottomChanged: ((Bool) -> Void)?
    private var onDraggingChanged: ((Bool) -> Void)?
    private var onViewportChanged: ((CGFloat) -> Void)?
    private var onPaneWidthChanged: ((CGFloat) -> Void)?
    private var onRailReport: ((String, CGFloat) -> Void)?
    private weak var railGrip: TurnRailGrip?
    private weak var touchRipples: TouchRipples?
    private var stillWater = true
    private var railHeld = false

    // Scroll & pin state (kept local to avoid SwiftUI re-render loops)
    private(set) var follow = true
    private var atBottom = true
    private var isUserDragging = false
    private(set) var userInteracted = false
    private var interactionGen = 0
    private var hasInitiallyPositioned = false
    private var isProgrammaticScroll = false
    private var isAdjustingLayout = false
    /// Being put at its end as it opens (positionInitiallyAtBottom).
    private var isOpening = false
    /// On screen, its slide in over.
    private var hasAppeared = false
    private var lastObservedOffsetY: CGFloat = 0
    private var lastContentHeight: CGFloat = 0
    private var lastBoundsHeight: CGFloat = 0
    private var lastAdjustedTop: CGFloat = 0
    private var lastAdjustedBottom: CGFloat = 0
    private var readingArea: CGFloat = 0
    private var reportedViewport: CGFloat = 0
    private var reportedPaneWidth: CGFloat = 0

    // Safe area & insets
    private var swiftUISafeArea = EdgeInsets()
    private var sideInsets = ChatView.SideInsets()
    private var hasMeasuredSideInsets = false
    private var lastAppliedHorizontalSide = ChatView.SideInsets()
    private var statusExtraBottomInset: CGFloat = 0

    // Sent-exchange hold (non-personal chats)
    private var holdTail = false
    private var holdSpent = false
    private var pinToBubble = false
    private var holdExtraInset: CGFloat = 0
    private var heldUserSendKey: String?
    private var pendingHoldAfterSend = false

    // Follow glide: a reply growing under a page that follows it scrolls
    // up to its new end over a few frames instead of in one jump.
    private var glideLink: CADisplayLink?
    private var glideLastTime: CFTimeInterval = 0
    private var glideVelocity: CGFloat = 0

    // Width-change place retention (Duo fold / iPad sidebar)
    private var resizeAnchor = ResizeAnchor()
    private var widthRound = 0
    private var lastReportedUserPositions: [String: CGFloat] = [:]

    // Gestures
    private var tapToHideKeyboard: UITapGestureRecognizer?
    private var panAttachedToTouchRipples = false

    // Stable per-cell observable payload hosts so streaming deltas mutate in place
    // without recreating UIHostingConfiguration on every delta.
    let cellBoxes = NSMapTable<UICollectionViewCell, CellPayloadBox>.weakToStrongObjects()
    private let sendRippleBox = SendRippleBox()
    private var cellFooterPayloads: [ObjectIdentifier: ChatFooterPayload] = [:]
    private var lastNonStreamingMutationTick: Int = -1

    /// The next screen's rows, built while the page is still.
    let ahead = RowsAhead()

    override func loadView() {
        let root = UIView()
        root.backgroundColor = UIColor(Theme.Personal.page)
        view = root
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        let layout = makeLayout()
        let cv = ChatListCollectionView(frame: view.bounds, collectionViewLayout: layout)
        cv.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        cv.backgroundColor = .clear
        cv.alwaysBounceVertical = true
        cv.alwaysBounceHorizontal = false
        cv.showsHorizontalScrollIndicator = false
        cv.keyboardDismissMode = .interactive
        cv.contentInsetAdjustmentBehavior = .scrollableAxes
        cv.selfSizingInvalidation = .enabledIncludingConstraints
        cv.panGestureRecognizer.allowedScrollTypesMask = .all
        cv.delegate = self
        if #available(iOS 26.0, *) {
            cv.topEdgeEffect.style = .soft
            cv.topEdgeEffect.isHidden = false
            cv.bottomEdgeEffect.style = .soft
            cv.bottomEdgeEffect.isHidden = true
        }
        cv.onLayoutPass = { [weak self] in self?.handleLayoutPass() }
        cv.onWidthWillChange = { [weak self] oldW, newW in self?.handleWidthChange(from: oldW, to: newW) }
        view.addSubview(cv)
        collectionView = cv
        ahead.attach(to: view, list: cv) { [weak self, weak cv] in
            guard let self, let cv, let source = self.dataSource else { return [] }
            return Set(cv.indexPathsForVisibleItems.compactMap { source.itemIdentifier(for: $0) })
        }
        ahead.step = { [weak self] moving in self?.buildAhead(moving: moving) ?? false }
        for gone in [UIApplication.didReceiveMemoryWarningNotification, UIApplication.didEnterBackgroundNotification] {
            NotificationCenter.default.addObserver(self, selector: #selector(letGoOfRowsAhead), name: gone, object: nil)
        }
        NotificationCenter.default.addObserver(self, selector: #selector(shownAgain), name: UIApplication.didBecomeActiveNotification, object: nil)

        // Tap anywhere in the conversation puts the keyboard away (only while visible).
        let tap = UITapGestureRecognizer(target: self, action: #selector(handleBackgroundTap))
        tap.cancelsTouchesInView = false
        tap.delaysTouchesBegan = false
        tap.delaysTouchesEnded = false
        tap.delegate = self
        cv.addGestureRecognizer(tap)
        tapToHideKeyboard = tap

        setupDataSource()
        railGrip?.attach(collectionView)
        syncTouchRipplesAttachment(stillWaterChanged: false)
        applyAdditionalSafeAreaInsets()
        syncBottomContentInset(animated: false)
        if !items.isEmpty {
            var snap = NSDiffableDataSourceSnapshot<ChatListSection, ChatListItem>()
            snap.appendSections([.main])
            snap.appendItems(items, toSection: .main)
            dataSource.applySnapshotUsingReloadData(snap)
            appliedItems = items
        }
    }

    override func viewWillLayoutSubviews() {
        super.viewWillLayoutSubviews()
        // Jump straight to the newest message once the collection view has its
        // real frame and before its first `layoutSubviews` pass materializes
        // the oldest cells at offset 0 (which doubled switch-time layout work).
        if !hasInitiallyPositioned, !rows.isEmpty, collectionView.bounds.height > 0,
           follow, !isUserDragging, !userInteracted {
            positionInitiallyAtBottom()
        }
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        applyAdditionalSafeAreaInsets()
        invalidateHorizontalLayoutIfNeeded()
        updateAnswerProbeScrollTop()
        reportMetricsIfChanged()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        hasAppeared = true
        shownAgain()
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        hasAppeared = false
        letGoOfRowsAhead()
    }

    override func viewSafeAreaInsetsDidChange() {
        super.viewSafeAreaInsetsDidChange()
        applyAdditionalSafeAreaInsets()
        invalidateHorizontalLayoutIfNeeded()
    }

    /// Computes horizontal section insets for the centered `readable` column
    /// inside `totalWidth` after accounting for horizontal safe-area `side` insets
    /// (iPad sidebar overlay, iPhone Duo rail, landscape notch).
    nonisolated static func sectionHorizontalInsets(
        totalWidth: CGFloat,
        side: ChatView.SideInsets,
        readable: CGFloat = Theme.Spacing.readable
    ) -> (leading: CGFloat, trailing: CGFloat) {
        guard totalWidth > 0 else { return (0, 0) }
        let leadingSide = max(0, min(side.leading, totalWidth))
        let trailingSide = max(0, min(side.trailing, totalWidth - leadingSide))
        let usable = max(0, totalWidth - leadingSide - trailingSide)
        let centerPad = max(0, (usable - readable) / 2)
        return (leadingSide + centerPad, trailingSide + centerPad)
    }

    /// Horizontal safe-area insets: SwiftUI's measured `sideInsets` once
    /// reported, falling back to UIKit's `view.safeAreaInsets` on frame 1
    /// so iPad landscape opens centered in the detail column rather than
    /// shifting under the sidebar.
    private var effectiveSideInsets: ChatView.SideInsets {
        if hasMeasuredSideInsets { return sideInsets }
        guard isViewLoaded else { return sideInsets }
        let sa = view.safeAreaInsets
        let rtl = view.effectiveUserInterfaceLayoutDirection == .rightToLeft
        return ChatView.SideInsets(leading: rtl ? sa.right : sa.left, trailing: rtl ? sa.left : sa.right)
    }

    private func invalidateHorizontalLayoutIfNeeded() {
        let current = effectiveSideInsets
        guard current != lastAppliedHorizontalSide else { return }
        lastAppliedHorizontalSide = current
        collectionView?.collectionViewLayout.invalidateLayout()
    }

    /// Bounds-checked `scrollToItem` so a rapid thread switch or concurrent
    /// snapshot update can never throw `NSInternalInconsistencyException`.
    @discardableResult
    private func safeScrollToItem(_ ip: IndexPath, at position: UICollectionView.ScrollPosition, animated: Bool) -> Bool {
        guard isViewLoaded,
              ip.section >= 0, ip.section < collectionView.numberOfSections,
              ip.item >= 0, ip.item < collectionView.numberOfItems(inSection: ip.section) else {
            return false
        }
        isProgrammaticScroll = true
        collectionView.scrollToItem(at: ip, at: position, animated: animated)
        if !animated {
            lastObservedOffsetY = collectionView.contentOffset.y
            isProgrammaticScroll = false
        }
        return true
    }

    private func positionInitiallyAtBottom() {
        guard !hasInitiallyPositioned, !rows.isEmpty, !items.isEmpty, collectionView.bounds.height > 0 else { return }
        hasInitiallyPositioned = true
        guard follow && !isUserDragging && !userInteracted else { return }
        // Rows take their heights in the middle of this, and the page follows
        // them: one move inside another, which ends the inner one's
        // `isProgrammaticScroll` for the outer one too.
        isOpening = true
        defer { isOpening = false }
        collectionView.startAtEnd()
        // At the end still, once the rows there have their real heights.
        for _ in 0..<8 {
            collectionView.layoutIfNeeded()
            guard abs(maxOffsetY - collectionView.contentOffset.y) > 0.5 else { break }
            setOffsetSafely(maxOffsetY, animated: false)
        }
    }

    func teardown() {
        stopGlide()
        ahead.step = nil
        ahead.letGoAll()
        if panAttachedToTouchRipples {
            collectionView?.panGestureRecognizer.removeTarget(self, action: #selector(handlePanForTouchRipples(_:)))
            panAttachedToTouchRipples = false
        }
        if let tap = tapToHideKeyboard {
            collectionView?.removeGestureRecognizer(tap)
            tapToHideKeyboard = nil
        }
        cellBoxes.removeAllObjects()
    }

    private func makeLayout() -> UICollectionViewCompositionalLayout {
        let config = UICollectionViewCompositionalLayoutConfiguration()
        config.scrollDirection = .vertical
        return UICollectionViewCompositionalLayout(sectionProvider: { [weak self] _, env in
            let itemSize = NSCollectionLayoutSize(widthDimension: .fractionalWidth(1.0), heightDimension: .estimated(ChatListCollectionView.rowEstimate))
            let item = NSCollectionLayoutItem(layoutSize: itemSize)
            let groupSize = NSCollectionLayoutSize(widthDimension: .fractionalWidth(1.0), heightDimension: .estimated(ChatListCollectionView.rowEstimate))
            let group = NSCollectionLayoutGroup.vertical(layoutSize: groupSize, subitems: [item])
            let section = NSCollectionLayoutSection(group: group)
            section.interGroupSpacing = Theme.Spacing.messageGap
            section.contentInsetsReference = .none
            let side = self?.effectiveSideInsets ?? ChatView.SideInsets()
            self?.lastAppliedHorizontalSide = side
            let h = Self.sectionHorizontalInsets(totalWidth: env.container.contentSize.width, side: side)
            section.contentInsets = NSDirectionalEdgeInsets(
                top: 8,
                leading: h.leading,
                bottom: 8,
                trailing: h.trailing
            )
            return section
        }, configuration: config)
    }

    private func setupDataSource() {
        let messageReg = UICollectionView.CellRegistration<UICollectionViewCell, String> { [weak self] cell, _, sendKey in
            self?.configureMessageCell(cell, sendKey: sendKey)
        }
        let chromeReg = UICollectionView.CellRegistration<UICollectionViewCell, ChatListItem> { [weak self] cell, _, item in
            self?.configureChromeCell(cell, item: item)
        }
        let moreReg = UICollectionView.CellRegistration<UICollectionViewCell, ChatListItem> { [weak self] cell, _, item in
            self?.configureMoreCell(cell, item: item)
        }
        dataSource = UICollectionViewDiffableDataSource<ChatListSection, ChatListItem>(collectionView: collectionView) { cv, indexPath, item in
            switch item {
            case .message(let sendKey):
                return cv.dequeueConfiguredReusableCell(using: messageReg, for: indexPath, item: sendKey)
            case .more:
                return cv.dequeueConfiguredReusableCell(using: moreReg, for: indexPath, item: item)
            default:
                return cv.dequeueConfiguredReusableCell(using: chromeReg, for: indexPath, item: item)
            }
        }
    }

    // MARK: - Derived Metadata & Row Keys

    private func refreshDerivedMetadata(
        threadId: String,
        messages: [ChatMessage],
        generating: Bool,
        personalChat: Bool,
        patDates: [Date],
        nonStreamingMutationTick: Int,
        recentStreamingIds: Set<String>
    ) {
        let sig = (
            threadId: threadId,
            count: messages.count,
            firstId: messages.first?.id,
            lastId: messages.last?.id,
            generating: generating,
            personalChat: personalChat,
            patDates: patDates
        )

        let structureChanged: Bool
        if let prev = walkSignature {
            structureChanged = prev.threadId != sig.threadId
                || prev.count != sig.count
                || prev.firstId != sig.firstId
                || prev.lastId != sig.lastId
                || prev.generating != sig.generating
                || prev.personalChat != sig.personalChat
                || prev.patDates != sig.patDates
        } else {
            structureChanged = true
        }

        if structureChanged {
            walkSignature = sig
            rows = RowKeys.keyed(messages)
            sendKeyToIndex.removeAll(keepingCapacity: true)
            messageIdToSendKey.removeAll(keepingCapacity: true)
            for (i, r) in rows.enumerated() {
                sendKeyToIndex[r.id] = i
                messageIdToSendKey[r.message.id] = r.id
            }
            stamps = personalChat ? PersonalStamp.stamped(messages) : []
            pats = personalChat ? PersonalPats.placed(messages, pats: patDates) : .none
            folds = personalChat ? [:] : TurnFold.turns(messages, generating: generating)
            recoveryRepeats = RecoveryMessage.repeats(messages)
            compactions = CompactionInline.place(messages)
            steerStates = SteeringDeliveryState.states(in: messages, generating: generating)
            guideWant = BrowserGuide.want(messages)
            lastNonStreamingMutationTick = nonStreamingMutationTick
            refreshLongTails(generating: generating, personalChat: personalChat)
        } else if !messages.isEmpty {
            // Streaming delta or in-place update: keep sendKeys, update only changed messages.
            let lastIdx = messages.count - 1
            if rows.count == messages.count {
                if nonStreamingMutationTick == lastNonStreamingMutationTick, !recentStreamingIds.isEmpty {
                    // Pure streaming text delta: update only mutated streaming indices in O(1).
                    for id in recentStreamingIds {
                        if let sendKey = messageIdToSendKey[id],
                           let idx = sendKeyToIndex[sendKey],
                           idx < messages.count,
                           rows[idx].message != messages[idx] {
                            rows[idx] = KeyedMessage(id: rows[idx].id, message: messages[idx])
                        }
                    }
                } else if nonStreamingMutationTick != lastNonStreamingMutationTick {
                    lastNonStreamingMutationTick = nonStreamingMutationTick
                    guideWant = BrowserGuide.want(messages)
                    for i in rows.indices where rows[i].message != messages[i] {
                        rows[i] = KeyedMessage(id: rows[i].id, message: messages[i])
                    }
                    refreshLongTails(generating: generating, personalChat: personalChat)
                }
            }
            if !personalChat, generating, messages[lastIdx].role == .assistant {
                // Incremental TurnFold update for the active streaming turn only: O(turn) instead of O(n).
                if let userIdx = messages.lastIndex(where: { $0.role == .user }) {
                    let tailSlice = Array(messages[userIdx...])
                    let updated = TurnFold.turns(tailSlice, generating: generating)
                    let userId = messages[userIdx].id
                    folds[userId] = updated[userId]
                }
            }
        }
        refreshIMRows(messages)
    }

    /// Lays a bot room or a bot DM out as a messenger (BotIMStream): who wrote
    /// each bubble, which bubbles group, where a time goes. A plain loop over
    /// the thread, and only bot threads walk it.
    private func refreshIMRows(_ messages: [ChatMessage]) {
        guard let imKind else {
            if !imRows.isEmpty { imRows = [:] }
            return
        }
        var out: [String: BotIMLayout.Row] = [:]
        out.reserveCapacity(messages.count)
        for row in BotIMLayout.rows(for: messages, kind: imKind) {
            if let key = messageIdToSendKey[row.messageId] { out[key] = row }
        }
        imRows = out
    }

    private func refreshLongTails(generating: Bool, personalChat: Bool) {
        longTails.removeAll(keepingCapacity: true)
        // A bot thread's long reply is one messenger bubble, not a head with
        // rows of its own under it (BotIMStream).
        guard imKind == nil else { return }
        let lastId = rows.last?.message.id
        for r in rows where r.message.role == .assistant && r.message.plainText.utf8.count > LongText.cap {
            // The reply being written shows whole as it comes.
            if generating, r.message.id == lastId { continue }
            if let tail = MessageRow.longTail(r.message, personal: personalChat) {
                longTails[r.id] = tail
            }
        }
    }

    private func buildItems(
        earlierCount: Int,
        personalChat: Bool,
        generating: Bool,
        retryStatus: RetryStatus?,
        compacting: Bool,
        lastError: String?,
        stoppedSteerCount: Int,
        browserGuide: Bool
    ) -> [ChatListItem] {
        var out: [ChatListItem] = []
        out.reserveCapacity(rows.count + 5)
        if earlierCount > 0 {
            out.append(.loadEarlier)
        }
        for r in rows {
            out.append(.message(r.id))
            if let tail = longTails[r.id], let more = LongText.rows(tail) {
                for i in 1..<more.count { out.append(.more(r.id, i)) }
            }
        }
        if pats.tail.count > 0 {
            out.append(.personalPatTail)
        }
        // Compacting says so here, where the reply will come. A send's
        // compaction runs before its turn counts as generating (Discord: ɴᴇᴋᴏ).
        if !personalChat, compacting || generating
            && (retryStatus != nil || messages.last?.role != .assistant || messages.last?.isPostedWhole == true) {
            out.append(.thinking)
        }
        if lastError != nil {
            out.append(.error)
        }
        if stoppedSteerCount > 0 && !generating {
            out.append(.stoppedSteers)
        }
        if browserGuide {
            out.append(.browserGuide)
        }
        return out
    }

    private func payload(for sendKey: String) -> ChatRowPayload? {
        guard let i = sendKeyToIndex[sendKey], i < rows.count else { return nil }
        let m = rows[i].message
        let isLast = m.id == messages.last?.id
        let rowGenerating = isGenerating && (isLast || (m.metadata.versionCount ?? 1) > 1)
        return ChatRowPayload(
            sendKey: sendKey,
            message: m,
            isLast: isLast,
            generating: rowGenerating,
            stamped: stamps.contains(m.id),
            pats: pats.lines(above: m.id),
            turnFold: folds[m.id] ?? [],
            recoveryRepeat: recoveryRepeats.contains(m.id),
            compaction: compactions.byReply[m.id],
            compactionInlined: compactions.inlined.contains(m.id),
            steerState: steerStates[m.id],
            flashed: highlights.flashedRow == m.id,
            impactToken: highlights.impactRow == m.id ? highlights.impactToken : 0,
            citeMark: highlights.markedRow == m.id ? highlights.citeMark : nil,
            personalChat: env?.personalChat ?? false,
            holdSettledActivity: env?.holdSettledActivity ?? false,
            longTail: longTails[sendKey],
            im: imRows[sendKey]
        )
    }

    // MARK: - SwiftUI Update Bridge

    func apply(from view: ChatCollectionView) {
        let prevRows = self.rows
        let prevStatusExtra = self.statusExtraBottomInset
        let prevStillWater = self.stillWater
        let prevThreadId = self.threadId

        self.env = view.env
        self.threadId = view.env.model.threadId
        self.messages = view.messages
        if isGenerating, !view.isGenerating { ahead.wake(after: RowsAhead.settled) }
        self.isGenerating = view.isGenerating
        self.imKind = view.env.botIM
        self.highlights = view.highlights
        if sendRippleBox.value != view.highlights.sendRipple {
            sendRippleBox.value = view.highlights.sendRipple
        }
        self.statusExtraBottomInset = view.statusExtraBottomInset
        self.railHeld = view.railHeld
        self.railGrip = view.railGrip
        self.touchRipples = view.touchRipples
        self.stillWater = view.stillWater
        self.onLoadEarlier = view.onLoadEarlier
        self.onFollowChanged = view.onFollowChanged
        self.onAtBottomChanged = view.onAtBottomChanged
        self.onDraggingChanged = view.onDraggingChanged
        self.onViewportChanged = view.onViewportChanged
        self.onPaneWidthChanged = view.onPaneWidthChanged
        self.onRailReport = view.onRailReport

        let switchedThread = prevThreadId != self.threadId && !prevThreadId.isEmpty
        if switchedThread {
            handleThreadSwitched()
        }

        refreshDerivedMetadata(
            threadId: self.threadId,
            messages: view.messages,
            generating: view.isGenerating,
            personalChat: view.env.personalChat,
            patDates: view.patDates,
            nonStreamingMutationTick: view.env.model.nonStreamingMutationTick,
            recentStreamingIds: view.env.model.recentStreamingIds
        )

        let guide = guideWant.flatMap { view.closedGuides.contains($0.messageId) ? nil : $0 }
        if let guide { view.env.model.follow(guide) }

        self.footer = ChatFooterPayload(
            loadingEarlier: view.loadingEarlier,
            personalPatTailCount: pats.tail.count,
            retryStatus: view.retryStatus,
            compacting: view.compacting && view.env.botIM == nil,
            lastError: view.lastError,
            unsent: view.unsent,
            stoppedSteerCount: view.stoppedSteerCount,
            personalChat: view.env.personalChat,
            botIM: view.env.botIM,
            browserGuide: guide?.messageId
        )

        let nextItems = buildItems(
            earlierCount: view.earlierCount,
            personalChat: view.env.personalChat,
            generating: view.isGenerating,
            retryStatus: view.retryStatus,
            compacting: view.compacting && view.env.botIM == nil,
            lastError: view.lastError,
            stoppedSteerCount: view.stoppedSteerCount,
            browserGuide: guide != nil
        )

        guard isViewLoaded else {
            self.items = nextItems
            return
        }

        // Attach external UIScrollView collaborators
        view.railGrip.attach(collectionView)
        syncTouchRipplesAttachment(stillWaterChanged: prevStillWater != view.stillWater)

        invalidateHorizontalLayoutIfNeeded()
        if prevStatusExtra != view.statusExtraBottomInset {
            syncBottomContentInset(animated: false)
        }

        // Detect prepended history (same old first message now shifted down)
        let prependAnchor = detectPrependAnchor(oldRows: prevRows, newRows: self.rows)
        let itemsChanged = appliedItems != nextItems
        self.items = nextItems

        // If a send just triggered holdTail, bind it to the latest user message's sendKey
        if pendingHoldAfterSend, let lastUser = self.rows.last(where: { $0.message.role == .user }) {
            heldUserSendKey = lastUser.id
            pendingHoldAfterSend = false
        }

        if itemsChanged {
            let wasEmpty = appliedItems.isEmpty
            var snap = NSDiffableDataSourceSnapshot<ChatListSection, ChatListItem>()
            snap.appendSections([.main])
            snap.appendItems(nextItems, toSection: .main)
            if wasEmpty || switchedThread || nextItems.isEmpty {
                dataSource.applySnapshotUsingReloadData(snap)
            } else {
                dataSource.apply(snap, animatingDifferences: false)
            }
            appliedItems = nextItems
            ahead.wake(after: RowsAhead.settled)

            if let anchor = prependAnchor {
                restorePrependAnchor(anchor)
            }
        }

        // First non-empty load positions directly at the bottom BEFORE forcing
        // layout at offset 0 (which would otherwise instantiate and parse
        // Markdown for the oldest cells at the top of the window first).
        if !hasInitiallyPositioned, !self.rows.isEmpty, collectionView.bounds.height > 0 {
            positionInitiallyAtBottom()
            reconfigureChangedVisibleCells()
        } else {
            // Reconfigure only currently visible cells whose payload actually changed
            reconfigureChangedVisibleCells()
            if itemsChanged, prependAnchor == nil, follow, !isUserDragging, hasInitiallyPositioned {
                collectionView.layoutIfNeeded()
                updateHoldInsetIfNeeded()
                // The same messages with a row more: a long reply going on
                // into its next row (LongText), which glides like any line.
                followActiveTarget(glide: prevRows.count == self.rows.count && !switchedThread)
            }
        }

        reportVisibleRailRows()
    }

    private func syncTouchRipplesAttachment(stillWaterChanged: Bool) {
        let shouldAttach = !stillWater && touchRipples != nil
        if shouldAttach && !panAttachedToTouchRipples {
            collectionView.panGestureRecognizer.addTarget(self, action: #selector(handlePanForTouchRipples(_:)))
            panAttachedToTouchRipples = true
        } else if !shouldAttach && panAttachedToTouchRipples {
            collectionView.panGestureRecognizer.removeTarget(self, action: #selector(handlePanForTouchRipples(_:)))
            panAttachedToTouchRipples = false
        }
        _ = stillWaterChanged
    }

    @objc private func handlePanForTouchRipples(_ g: UIPanGestureRecognizer) {
        guard !stillWater, let ripples = touchRipples else { return }
        if g.state == .began, let w = view.window {
            ripples.cover(w.bounds.size)
        }
        ripples.track(g)
    }

    @objc private func handleBackgroundTap() {
        hideKeyboard()
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        guard gestureRecognizer === tapToHideKeyboard else { return true }
        guard KeyboardPresence.shared.visible else { return false }
        var v = touch.view
        while let cur = v, cur !== collectionView {
            if cur is UIControl { return false }
            v = cur.superview
        }
        return true
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer) -> Bool {
        gestureRecognizer === tapToHideKeyboard
    }

    // MARK: - Rows Built Ahead (RowsAhead)

    @objc private func letGoOfRowsAhead() {
        ahead.letGoAll()
    }

    @objc private func shownAgain() {
        ahead.wake(after: RowsAhead.settled)
    }

    /// Builds a row of the next screen, or a slice of one; whether there was
    /// anything to build.
    private func buildAhead(moving: Bool) -> Bool {
        guard isViewLoaded, view.window != nil, hasInitiallyPositioned, env != nil,
              UIApplication.shared.applicationState == .active,
              // finishUserScroll and the last scrolled frame wake it again.
              moving || !collectionView.isTracking && !collectionView.isDragging && !collectionView.isDecelerating, glideLink == nil,
              // A page that follows the reply being written goes nowhere else.
              !(follow && isGenerating) else { return false }
        return ahead.buildNext(in: collectionView, items: appliedItems.count, atBottom: atBottom) { self.appliedItems[$0] } row: { i in
            let item = self.appliedItems[i]
            return self.ahead.rows[item].flatMap { self.isCurrent($0) ? $0 : nil } ?? self.makeRow(item, slices: RowSlices())
        }
    }

    private func isCurrent(_ row: BuiltRow) -> Bool {
        guard let env, let item = row.item as? ChatListItem else { return false }
        switch item {
        case .message(let sendKey):
            guard let box = row.box as? CellPayloadBox else { return false }
            return box.payload == payload(for: sendKey) && box.touchRipples === (stillWater ? nil : touchRipples) && !box.env.differs(from: env)
        case .more:
            return (row.box as? MoreCell)?.row == moreRow(item)
        default:
            return false
        }
    }

    /// Nil for a row that is not built ahead: the page's own few, and a
    /// reply being written.
    private func makeRow(_ item: ChatListItem, from last: BuiltRow? = nil, slices: RowSlices? = nil) -> BuiltRow? {
        guard let env else { return nil }
        switch item {
        case .message(let sendKey):
            guard let payload = payload(for: sendKey), !payload.generating else { return nil }
            let box = CellPayloadBox(payload: payload, touchRipples: stillWater ? nil : touchRipples, env: env, slices: slices)
            return BuiltRow(item: item, box: box, content: BuiltRow.view(of: content(of: box), from: last), slices: slices)
        case .more:
            guard let row = moreRow(item) else { return nil }
            return BuiltRow(item: item, box: MoreCell(row), content: BuiltRow.view(of: content(of: row, item: item, env: env, slices: slices), from: last), slices: slices)
        default:
            return nil
        }
    }

    private func rowToShow(_ item: ChatListItem, in cell: UICollectionViewCell) -> BuiltRow? {
        ahead.rowToShow(item, in: cell, isCurrent: isCurrent) { makeRow(item, from: $0) }
    }

    // MARK: - Cell Configuration

    private func configureMessageCell(_ cell: UICollectionViewCell, sendKey: String) {
        guard let env, let payload = payload(for: sendKey) else { return }
        let ripples = stillWater ? nil : touchRipples
        // The box updates a cell in place only while it shows the same row
        // (a streaming reply, a fold, a reaction). A cell reused for another
        // row gets a new configuration: the layout measures it right away,
        // and through the box it still measured the previous row's content
        // (the observed change lands on SwiftUI's next update), so in a long
        // thread a row took another's height and drew over its neighbours —
        // the body over the 已运行/已思考 steps (Discord: Taichi94).
        if let box = cellBoxes.object(forKey: cell), cell.contentConfiguration != nil, RowsAhead.row(in: cell)?.spent != true, box.payload.sendKey == payload.sendKey {
            if box.payload != payload { box.payload = payload }
            if box.touchRipples !== ripples { box.touchRipples = ripples }
            if box.env.differs(from: env) { box.env = env }
            RowsAhead.takeBack(cell)
            return
        }
        cell.backgroundConfiguration = .clear()
        if let row = rowToShow(.message(sendKey), in: cell), let box = row.box as? CellPayloadBox {
            cellBoxes.setObject(box, forKey: cell)
            cell.contentConfiguration = BuiltRowConfiguration(row: row)
            return
        }
        let box = CellPayloadBox(payload: payload, touchRipples: ripples, env: env)
        cellBoxes.setObject(box, forKey: cell)
        cell.contentConfiguration = content(of: box)
    }

    private func content(of box: CellPayloadBox) -> some UIContentConfiguration {
        let rippleBox = self.sendRippleBox
        return UIHostingConfiguration {
            ChatMessageCellHost(box: box, rippleBox: rippleBox)
                .environment(\.pageRest, ahead.rest.row(ChatListItem.message(box.payload.sendKey)))
        }
        .margins(.all, 0)
    }

    private func moreRow(_ item: ChatListItem) -> LongReplyRow? {
        guard let env, case .more(let sendKey, let i) = item,
              let tail = longTails[sendKey], let more = LongText.rows(tail), i < more.count,
              let idx = sendKeyToIndex[sendKey], idx < rows.count else { return nil }
        return LongReplyRow(text: more[i], message: rows[idx].message, last: i == more.count - 1, personal: env.personalChat)
    }

    /// A row of a long reply after the reply's own (LongText.rows).
    private func configureMoreCell(_ cell: UICollectionViewCell, item: ChatListItem) {
        guard let env, let row = moreRow(item) else { return }
        if let shown = moreCells.object(forKey: cell), shown.row == row, cell.contentConfiguration != nil, RowsAhead.row(in: cell)?.spent != true {
            RowsAhead.takeBack(cell)
            return
        }
        cell.backgroundConfiguration = .clear()
        if let built = rowToShow(item, in: cell), let box = built.box as? MoreCell {
            moreCells.setObject(box, forKey: cell)
            cell.contentConfiguration = BuiltRowConfiguration(row: built)
            return
        }
        moreCells.setObject(MoreCell(row), forKey: cell)
        cell.contentConfiguration = content(of: row, item: item, env: env)
    }

    private func content(of row: LongReplyRow, item: ChatListItem, env: ChatCellEnvironment, slices: RowSlices? = nil) -> some UIContentConfiguration {
        UIHostingConfiguration {
            row
                .equatable()
                .environment(\.pageRest, ahead.rest.row(item))
                .environment(\.rowSlices, slices)
                .environment(\.personalChat, env.personalChat)
                .environment(\.openOnComputer, env.openOnComputer)
                .environment(\.herdrComputer, env.herdrComputer)
                .environment(env.app)
                .environment(env.model)
                .environment(env.model.workspace)
                .environment(env.lightbox)
                .hoverEffectDisabled()
                .modifier(CellTopAnchored())
                .id(item)
        }
        .margins(.all, 0)
    }

    private final class MoreCell {
        let row: LongReplyRow
        init(_ row: LongReplyRow) { self.row = row }
    }

    private let moreCells = NSMapTable<UICollectionViewCell, MoreCell>.weakToStrongObjects()

    private func configureChromeCell(_ cell: UICollectionViewCell, item: ChatListItem) {
        guard let env else { return }
        let key = ObjectIdentifier(cell)
        if cellFooterPayloads[key] == footer, cell.contentConfiguration != nil { return }
        cellFooterPayloads[key] = footer
        cell.backgroundConfiguration = .clear()

        let onLoadEarlier = self.onLoadEarlier
        let footer = self.footer
        cell.contentConfiguration = UIHostingConfiguration {
            Group {
                switch item {
                case .loadEarlier:
                    Button {
                        onLoadEarlier?()
                    } label: {
                        if footer.loadingEarlier {
                            ProgressView().controlSize(.small)
                        } else {
                            Text("Load earlier messages").font(.footnote)
                        }
                    }
                    .disabled(footer.loadingEarlier)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 6)
                case .personalPatTail:
                    VStack(spacing: Theme.Spacing.messageGap) {
                        PersonalPatLines(count: footer.personalPatTailCount)
                    }
                case .thinking:
                    if footer.botIM != nil {
                        BotIMTypingBubble()
                    } else {
                        ThinkingIndicator(retry: footer.retryStatus, compacting: footer.compacting)
                            .padding(.horizontal, Theme.Spacing.gutter)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                case .error:
                    if let err = footer.lastError {
                        ErrorRow(
                            text: err,
                            edit: footer.unsent ? { env.model.editUnsent() } : nil,
                            delete: footer.unsent ? { env.model.discardUnsent() } : nil
                        ) {
                            Task { await env.model.retryLast() }
                        }
                    }
                case .stoppedSteers:
                    StoppedSteersRow(
                        count: footer.stoppedSteerCount,
                        send: { Task { await env.model.regenerateFromEnd() } },
                        dismiss: { env.model.dismissStoppedSteerNotice() }
                    )
                case .browserGuide:
                    if let guide = env.model.browserGuide, guide.messageId == footer.browserGuide {
                        BrowserGuideCard(guide: guide, model: env.model, openScreen: env.openScreen)
                            .id(guide.messageId)
                    }
                case .message, .more:
                    EmptyView()
                }
            }
            .environment(\.personalChat, env.personalChat)
            .environment(env.app)
            .environment(env.model)
            .hoverEffectDisabled()
        }
        .margins(.all, 0)
    }

    private func reconfigureChangedVisibleCells() {
        for indexPath in collectionView.indexPathsForVisibleItems {
            guard let cell = collectionView.cellForItem(at: indexPath) else { continue }
            reconfigure(cell, at: indexPath)
        }
    }

    private func reconfigure(_ cell: UICollectionViewCell, at indexPath: IndexPath) {
        guard let item = dataSource.itemIdentifier(for: indexPath) else { return }
        switch item {
        case .message(let sendKey):
            configureMessageCell(cell, sendKey: sendKey)
        case .more:
            configureMoreCell(cell, item: item)
        default:
            configureChromeCell(cell, item: item)
        }
    }

    func collectionView(_ collectionView: UICollectionView, willDisplay cell: UICollectionViewCell, forItemAt indexPath: IndexPath) {
        // The list makes cells ahead of its own (prefetching), and a change
        // reaches the visible ones only: this one's row may have changed
        // since, or gone to wait for the page.
        reconfigure(cell, at: indexPath)
    }

    func collectionView(_ collectionView: UICollectionView, didEndDisplaying cell: UICollectionViewCell, forItemAt indexPath: IndexPath) {
        let key = ObjectIdentifier(cell)
        cellFooterPayloads[key] = nil
    }

    // MARK: - Safe Area & Insets

    fileprivate func takeSafeArea(_ insets: EdgeInsets?) {
        guard let insets else { return }
        swiftUISafeArea = insets
        sideInsets = ChatView.SideInsets(leading: insets.leading, trailing: insets.trailing)
        if insets != EdgeInsets() { hasMeasuredSideInsets = true }
        guard isViewLoaded else { return }
        applyAdditionalSafeAreaInsets()
        invalidateHorizontalLayoutIfNeeded()
    }

    private func applyAdditionalSafeAreaInsets() {
        let current = view.safeAreaInsets
        let existing = additionalSafeAreaInsets
        let systemTop = max(0, current.top - existing.top)
        let systemBottom = max(0, current.bottom - existing.bottom)

        let targetTop = max(0, swiftUISafeArea.top - systemTop)
        let targetBottom = max(0, swiftUISafeArea.bottom - systemBottom)

        if abs(targetTop - existing.top) > 0.5 || abs(targetBottom - existing.bottom) > 0.5 {
            additionalSafeAreaInsets = UIEdgeInsets(top: targetTop, left: 0, bottom: targetBottom, right: 0)
        }
    }

    private func syncBottomContentInset(animated: Bool) {
        guard isViewLoaded else { return }
        let targetBottom = statusExtraBottomInset + holdExtraInset
        guard abs(collectionView.contentInset.bottom - targetBottom) > 0.5 else { return }
        let apply = {
            self.collectionView.contentInset.bottom = targetBottom
            self.collectionView.verticalScrollIndicatorInsets.bottom = self.statusExtraBottomInset
        }
        if animated {
            UIView.animate(withDuration: 0.28, delay: 0, usingSpringWithDamping: 1.0, initialSpringVelocity: 0, options: [.allowUserInteraction, .beginFromCurrentState], animations: apply)
        } else {
            apply()
        }
    }

    // MARK: - Scroll Geometry & Layout Pass

    private var minOffsetY: CGFloat {
        -collectionView.adjustedContentInset.top
    }

    private var maxOffsetY: CGFloat {
        max(minOffsetY, collectionView.contentSize.height + collectionView.adjustedContentInset.bottom - collectionView.bounds.height)
    }

    private var visibleReadingHeight: CGFloat {
        let baseBottom = collectionView.adjustedContentInset.bottom - holdExtraInset
        return max(0, collectionView.bounds.height - collectionView.adjustedContentInset.top - baseBottom)
    }

    /// The page has another size than at the last pass, or is taking one:
    /// UIKit moves the offset itself as rows get their real heights, which
    /// is not the reader scrolling. Taken for it, a chat stopped following
    /// as it opened, and stood short of its end (postmortem/420).
    private var isFitting: Bool {
        if isOpening || isAdjustingLayout || collectionView.isLayingOut { return true }
        let inset = collectionView.adjustedContentInset
        return abs(collectionView.contentSize.height - lastContentHeight) > 0.5
            || abs(collectionView.bounds.height - lastBoundsHeight) > 0.5
            || abs(inset.top - lastAdjustedTop) > 0.5
            || abs(inset.bottom - lastAdjustedBottom) > 0.5
    }

    private func handleLayoutPass() {
        guard !isAdjustingLayout else { return }
        isAdjustingLayout = true
        defer { isAdjustingLayout = false }

        let contentH = collectionView.contentSize.height
        let boundsH = collectionView.bounds.height
        let topInset = collectionView.adjustedContentInset.top
        let bottomInset = collectionView.adjustedContentInset.bottom
        let frameChanged = abs(boundsH - lastBoundsHeight) > 0.5
            || abs(topInset - lastAdjustedTop) > 0.5
            || abs(bottomInset - lastAdjustedBottom) > 0.5
        let contentGrew = contentH > lastContentHeight + 0.5
        let geometryChanged = abs(contentH - lastContentHeight) > 0.5 || frameChanged

        lastContentHeight = contentH
        lastBoundsHeight = boundsH
        lastAdjustedTop = topInset
        lastAdjustedBottom = bottomInset

        let v = visibleReadingHeight
        if topInset > 0, v > readingArea, !KeyboardPresence.shared.visible, DevFlags.keyboardInset == 0 {
            readingArea = v
        }

        updateAnswerProbeScrollTop()

        if !hasInitiallyPositioned, !rows.isEmpty, !items.isEmpty, boundsH > 0 {
            hasInitiallyPositioned = true
            if follow && !isUserDragging && !userInteracted {
                let lastIP = IndexPath(item: items.count - 1, section: 0)
                let far = maxOffsetY - collectionView.contentOffset.y > boundsH * 1.5
                if far {
                    _ = safeScrollToItem(lastIP, at: .bottom, animated: false)
                }
                setOffsetSafely(maxOffsetY, animated: false)
            }
            reportMetricsIfChanged()
            reportVisibleRailRows()
            return
        }

        if geometryChanged {
            if holdTail {
                updateHoldInsetIfNeeded()
            }
            if follow && !isUserDragging && !collectionView.isDragging && !collectionView.isDecelerating && hasInitiallyPositioned {
                // Only the content grew (the window, insets and keyboard
                // held still): a reply being written. Each line it wraps
                // onto moved the whole page up a line in one frame, so a
                // reply streaming in shook line by line (yetone, 12-23);
                // the page glides to the new end instead.
                followActiveTarget(glide: contentGrew && !frameChanged)
            } else if !isUserDragging && !collectionView.isDragging && !collectionView.isDecelerating {
                let minY = minOffsetY
                let maxY = maxOffsetY
                if collectionView.contentOffset.y > maxY + 1 {
                    setOffsetSafely(maxY, animated: false)
                } else if collectionView.contentOffset.y < minY - 1 {
                    setOffsetSafely(minY, animated: false)
                }
            }
            reportMetricsIfChanged()
            reportVisibleRailRows()
        }
    }

    private func updateHoldInsetIfNeeded() {
        guard holdTail else {
            if holdExtraInset != 0 {
                holdExtraInset = 0
                syncBottomContentInset(animated: false)
            }
            return
        }
        guard let sendKey = heldUserSendKey ?? rows.last(where: { $0.message.role == .user })?.id,
              let userIndex = sendKeyToIndex[sendKey] else {
            return
        }
        if rows.count - userIndex > ChatView.maxTailRows {
            if holdExtraInset != 0 {
                holdExtraInset = 0
                syncBottomContentInset(animated: false)
            }
            return
        }
        guard let ip = dataSource.indexPath(for: .message(sendKey)),
              let attrs = collectionView.layoutAttributesForItem(at: ip) else {
            return
        }
        let exchangeHeight = max(0, collectionView.contentSize.height - attrs.frame.minY)
        let area = min(visibleReadingHeight + DevFlags.holdExtra, readingArea > 0 ? readingArea : .infinity)
        let desired = max(0, area - exchangeHeight - 16)
        if abs(desired - holdExtraInset) > 0.5 {
            holdExtraInset = desired
            syncBottomContentInset(animated: false)
        }
    }

    /// Brings a following page to where it rests: a glide when only the
    /// reply grew by a little, at once otherwise. A page still sliding in
    /// is at its end already: its rows only take their heights.
    private func followActiveTarget(glide: Bool) {
        if glide, hasAppeared, let target = activeTargetY(), Self.shouldGlide(
            from: collectionView.contentOffset.y, to: target,
            viewport: collectionView.bounds.height, reduceMotion: UIAccessibility.isReduceMotionEnabled) {
            startGlide()
        } else {
            pinToActiveTarget(animated: false)
        }
    }

    private func pinToActiveTarget(animated: Bool) {
        stopGlide()
        guard let target = activeTargetY() else { return }
        setOffsetSafely(target, animated: animated)
    }

    /// Where a following page rests: the held bubble at the top, or the end.
    private func activeTargetY() -> CGFloat? {
        guard !items.isEmpty else { return nil }
        if holdTail, pinToBubble, holdExtraInset > 0,
           let sendKey = heldUserSendKey ?? rows.last(where: { $0.message.role == .user })?.id,
           let ip = dataSource.indexPath(for: .message(sendKey)),
           let attrs = collectionView.layoutAttributesForItem(at: ip) {
            return min(maxOffsetY, max(minOffsetY, attrs.frame.minY - collectionView.adjustedContentInset.top - 8))
        }
        return maxOffsetY
    }

    // MARK: - Follow Glide

    /// The glide is a critically damped spring toward the end: it leaves
    /// from rest, so a line (or a tool row) starts to move gently instead
    /// of leaping its first frame, and a line arriving mid-glide only
    /// steepens it — the speed never jumps. A line closes in about a fifth
    /// of a second (~95% after 4.7/ω), well inside the next line's arrival,
    /// so a steady reply reads as a steady drift.
    nonisolated static let glideOmega: CGFloat = 25
    /// Growth past this share of the window jumps: a long block landing at
    /// once would otherwise slide by for a noticeable time.
    nonisolated static let glideMaxShare: CGFloat = 0.5

    nonisolated static func shouldGlide(from y: CGFloat, to target: CGFloat, viewport: CGFloat, reduceMotion: Bool) -> Bool {
        let d = target - y
        return !reduceMotion && d > 0.5 && d <= viewport * glideMaxShare
    }

    /// Where the glide is, and how fast it goes, `dt` seconds on from `y`
    /// moving at `v` (the spring's exact solution, so any frame time holds).
    nonisolated static func glideStep(from y: CGFloat, velocity v: CGFloat, to target: CGFloat, dt: CFTimeInterval) -> (y: CGFloat, v: CGFloat) {
        let x0 = y - target
        if abs(x0) < 0.5, abs(v) < 8 { return (target, 0) }
        let w = glideOmega
        let t = CGFloat(max(0, dt))
        let e = CGFloat(exp(-Double(w * t)))
        let c = v + w * x0
        let x = (x0 + c * t) * e
        let nv = (v - w * c * t) * e
        // Never past the end.
        if x > 0 { return (target, 0) }
        return (target + x, nv)
    }

    private func startGlide() {
        guard glideLink == nil else { return }
        let link = CADisplayLink(target: GlideTarget(self), selector: #selector(GlideTarget.tick(_:)))
        link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
        glideLastTime = CACurrentMediaTime()
        glideVelocity = 0
        link.add(to: .main, forMode: .common)
        glideLink = link
    }

    private func stopGlide() {
        glideLink?.invalidate()
        glideLink = nil
    }

    fileprivate func glideTick(_ link: CADisplayLink) {
        guard isViewLoaded, follow, !isUserDragging, !collectionView.isDragging, !collectionView.isDecelerating,
              let target = activeTargetY() else {
            stopGlide()
            return
        }
        let now = link.targetTimestamp
        let dt = min(0.05, now - glideLastTime)
        glideLastTime = now
        let y = collectionView.contentOffset.y
        // Never back up: a target above the page (it shrank) is the layout
        // pass's to settle.
        guard target > y else {
            stopGlide()
            return
        }
        let step = Self.glideStep(from: y, velocity: glideVelocity, to: target, dt: dt)
        glideVelocity = step.v
        let next = min(maxOffsetY, max(minOffsetY, step.y))
        // Set directly: setOffsetSafely skips moves under half a point,
        // and the last steps of a glide are that small, so through it the
        // page would stall a few points short of the end.
        isProgrammaticScroll = true
        collectionView.contentOffset.y = next
        lastObservedOffsetY = next
        isProgrammaticScroll = false
        if next >= target { stopGlide() }
    }

    private func setOffsetSafely(_ y: CGFloat, animated: Bool) {
        let clamped = min(maxOffsetY, max(minOffsetY, y))
        guard abs(collectionView.contentOffset.y - clamped) > 0.5 else { return }
        isProgrammaticScroll = true
        collectionView.setContentOffset(CGPoint(x: collectionView.contentOffset.x, y: clamped), animated: animated)
        lastObservedOffsetY = clamped
        if !animated {
            isProgrammaticScroll = false
        }
    }

    // MARK: - Prepend Anchor Retention

    private struct PrependAnchor {
        let sendKey: String
        let visualTopDelta: CGFloat
    }

    private func detectPrependAnchor(oldRows: [KeyedMessage], newRows: [KeyedMessage]) -> PrependAnchor? {
        guard isViewLoaded, !oldRows.isEmpty, newRows.count > oldRows.count,
              let oldFirst = oldRows.first?.id,
              newRows.first?.id != oldFirst,
              newRows.contains(where: { $0.id == oldFirst }) else { return nil }

        let visibleMessages: [(String, CGFloat)] = collectionView.indexPathsForVisibleItems.compactMap { ip in
            guard case .message(let key) = dataSource.itemIdentifier(for: ip),
                  let attrs = collectionView.layoutAttributesForItem(at: ip) else { return nil }
            return (key, attrs.frame.minY)
        }
        guard let top = visibleMessages.min(by: { $0.1 < $1.1 }) else { return nil }
        return PrependAnchor(sendKey: top.0, visualTopDelta: top.1 - collectionView.contentOffset.y)
    }

    private func restorePrependAnchor(_ anchor: PrependAnchor) {
        collectionView.layoutIfNeeded()
        guard let ip = dataSource.indexPath(for: .message(anchor.sendKey)),
              let attrs = collectionView.layoutAttributesForItem(at: ip) else { return }
        setOffsetSafely(attrs.frame.minY - anchor.visualTopDelta, animated: false)
    }

    // MARK: - Width Change Place Retention (Duo fold / iPad sidebar)

    private func handleWidthChange(from oldWidth: CGFloat, to newWidth: CGFloat) {
        let now = Date()
        let startInteraction = interactionGen
        ahead.letGoAll()
        widthRound += 1
        let round = widthRound
        let order = Dictionary(rows.enumerated().map { ($1.message.id, $0) }, uniquingKeysWith: { a, _ in a })
        let target = resizeAnchor.beginWidthChange(following: follow, now: now) { order[$0] }
        Log.view.info("width change \(threadId.suffix(8)) \(Int(oldWidth))→\(Int(newWidth)) target=\(String(describing: target)) follow=\(follow)")

        collectionView.collectionViewLayout.invalidateLayout()

        Task { @MainActor [weak self] in
            @MainActor func settle() {
                guard let self, round == self.widthRound, !self.isUserDragging, self.interactionGen == startInteraction else { return }
                self.collectionView.layoutIfNeeded()
                switch target {
                case .row(let msgId):
                    if let key = self.messageIdToSendKey[msgId],
                       let ip = self.dataSource.indexPath(for: .message(key)) {
                        _ = self.safeScrollToItem(ip, at: .top, animated: false)
                    }
                case .end:
                    guard self.follow else { return }
                    self.pinToActiveTarget(animated: false)
                case .none:
                    break
                }
            }
            settle()
            for delay in [30, 90, 180, 300] {
                try? await Task.sleep(for: .milliseconds(delay))
                settle()
            }
        }
    }

    // MARK: - Imperative Commands (from ChatCollectionController)

    func scrollToBottom(animated: Bool, userInitiated: Bool) {
        guard isViewLoaded, !items.isEmpty else { return }
        if userInitiated {
            pinToBubble = false
            userInteracted = false
            setFollow(true)
        }
        let lastIP = IndexPath(item: items.count - 1, section: 0)
        let far = maxOffsetY - collectionView.contentOffset.y > collectionView.bounds.height * 1.5
        if far && !animated {
            if safeScrollToItem(lastIP, at: .bottom, animated: false) {
                collectionView.layoutIfNeeded()
            }
        }
        setOffsetSafely(maxOffsetY, animated: animated)
        if !animated {
            let gen = interactionGen
            Task { @MainActor [weak self] in
                guard let self, self.follow, !self.isUserDragging, self.interactionGen == gen else { return }
                self.collectionView.layoutIfNeeded()
                self.setOffsetSafely(self.maxOffsetY, animated: false)
            }
        }
    }

    func handleSend(holdsExchange: Bool) {
        holdTail = holdsExchange
        holdSpent = false
        pinToBubble = holdsExchange
        pendingHoldAfterSend = holdsExchange
        heldUserSendKey = rows.last(where: { $0.message.role == .user })?.id
        userInteracted = false
        setFollow(true)
        guard isViewLoaded, !items.isEmpty else { return }
        collectionView.layoutIfNeeded()
        updateHoldInsetIfNeeded()
        pinToActiveTarget(animated: !UIAccessibility.isReduceMotionEnabled)
    }

    func handleTurnEnd() {
        holdSpent = holdTail
        guard follow else { return }
        Task { @MainActor [weak self] in
            guard let self else { return }
            for delay in [0, 200] {
                if delay > 0 { try? await Task.sleep(for: .milliseconds(delay)) }
                guard self.follow, !self.isUserDragging else { return }
                self.collectionView.layoutIfNeeded()
                self.pinToActiveTarget(animated: false)
            }
            self.releaseHoldIfReady(animated: !UIAccessibility.isReduceMotionEnabled)
        }
    }

    private func releaseHoldIfReady(animated: Bool) {
        guard holdSpent, holdTail, follow, !isUserDragging, !isGenerating else { return }
        holdSpent = false
        pinToBubble = false
        holdTail = false
        heldUserSendKey = nil
        holdExtraInset = 0
        syncBottomContentInset(animated: animated)
        setOffsetSafely(maxOffsetY, animated: animated)
    }

    func handleThreadSwitched() {
        stopGlide()
        ahead.reset()
        hasInitiallyPositioned = false
        userInteracted = false
        interactionGen &+= 1
        holdTail = false
        holdSpent = false
        pinToBubble = false
        heldUserSendKey = nil
        pendingHoldAfterSend = false
        holdExtraInset = 0
        walkSignature = nil
        lastNonStreamingMutationTick = -1
        lastReportedUserPositions.removeAll()
        cellFooterPayloads.removeAll()
        setFollow(true)
        setAtBottom(true)
        syncBottomContentInset(animated: false)
    }

    func jump(to messageId: String, sendKey: String, top: Bool, animated: Bool) {
        guard isViewLoaded, let ip = dataSource.indexPath(for: .message(sendKey)) else { return }
        pinToBubble = false
        userInteracted = true
        interactionGen &+= 1
        let startGen = interactionGen
        setFollow(false)

        let pos: UICollectionView.ScrollPosition = top ? .top : .centeredVertically
        _ = safeScrollToItem(ip, at: pos, animated: animated)

        Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(animated ? 320 : 60))
            guard let self, !self.isUserDragging, self.interactionGen == startGen,
                  let freshIP = self.dataSource.indexPath(for: .message(sendKey)) else { return }
            _ = self.safeScrollToItem(freshIP, at: pos, animated: false)
            self.reportVisibleRailRows()
        }
    }

    func landOnAnswer(messageId: String, sendKey: String) {
        guard isViewLoaded, !isUserDragging,
              let ip = dataSource.indexPath(for: .message(sendKey)) else { return }
        let startGen = interactionGen
        Log.view.info("landing on answer \(threadId.suffix(8)) message=\(messageId.suffix(8))")
        pinToBubble = false
        setFollow(false)

        if safeScrollToItem(ip, at: .top, animated: false) {
            collectionView.layoutIfNeeded()
            lastObservedOffsetY = collectionView.contentOffset.y
        }

        Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(180))
            guard let self, !self.isUserDragging, self.interactionGen == startGen else { return }
            self.updateAnswerProbeScrollTop()
            if let answerY = AnswerProbe.globalMinY[messageId], let topY = AnswerProbe.scrollTop {
                let delta = answerY - (topY + 8)
                if abs(delta) > 4 {
                    self.setOffsetSafely(self.collectionView.contentOffset.y + delta, animated: false)
                }
            }
            // A short answer whose start shows with the page at its very end:
            // the reader is at the end, and what comes next is followed. Left
            // off, the next message came in under the foot, with no ↓ to it.
            self.setFollow(self.maxOffsetY - self.collectionView.contentOffset.y <= Self.atVeryEndSlack)
            self.logLayout("landed")
        }
    }

    func logLayout(_ why: String) {
        guard isViewLoaded, let model = env?.model else { return }
        let vis = collectionView.indexPathsForVisibleItems.count
        Log.view.info("\(why) \(model.threadId.suffix(8)) messages=\(model.messages.count) loaded=\(model.loaded) generating=\(model.isGenerating) viewport=\(Int(visibleReadingHeight)) insets=\(Int(collectionView.adjustedContentInset.top))/\(Int(collectionView.adjustedContentInset.bottom)) offset=\(Int(collectionView.contentOffset.y)) contentH=\(Int(collectionView.contentSize.height)) visibleCells=\(vis) hold=\(Int(holdExtraInset)) holdTail=\(holdTail) follow=\(follow) atBottom=\(atBottom)")
    }

    // MARK: - UIScrollViewDelegate

    func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
        stopGlide()
        isProgrammaticScroll = false
        isUserDragging = true
        userInteracted = true
        interactionGen &+= 1
        pinToBubble = false
        setDragging(true)
        if follow {
            setFollow(false)
        }
    }

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        let y = scrollView.contentOffset.y
        let dist = maxOffsetY - y
        // Gliding to the end is at the end: the jump-to-latest button must
        // not flash in while a burst of text scrolls by.
        let near = dist <= Self.bottomSlack || glideLink != nil
        setAtBottom(near)

        if !isProgrammaticScroll && !isFitting {
            let movedUp = y < lastObservedOffsetY - 1
            if movedUp && dist > Self.atVeryEndSlack {
                pinToBubble = false
                userInteracted = true
                interactionGen &+= 1
                if follow {
                    setFollow(false)
                }
            }
        }
        lastObservedOffsetY = y
        updateAnswerProbeScrollTop()
        reportVisibleRailRows()
        ahead.moved(to: y, scrolled: !isProgrammaticScroll && !isFitting)
    }

    func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
        if !decelerate {
            finishUserScroll(scrollView)
        }
    }

    func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) {
        finishUserScroll(scrollView)
    }

    func scrollViewDidEndScrollingAnimation(_ scrollView: UIScrollView) {
        isProgrammaticScroll = false
        lastObservedOffsetY = scrollView.contentOffset.y
        if follow && !isUserDragging {
            let dist = maxOffsetY - scrollView.contentOffset.y
            if abs(dist) > 1 && !(holdTail && pinToBubble && holdExtraInset > 0) {
                setOffsetSafely(maxOffsetY, animated: false)
            }
        }
        reportVisibleRailRows()
    }

    private func finishUserScroll(_ scrollView: UIScrollView) {
        ahead.moved(to: scrollView.contentOffset.y, scrolled: true)
        isUserDragging = false
        setDragging(false)
        if railHeld { return }
        let dist = maxOffsetY - scrollView.contentOffset.y
        if dist <= Self.atVeryEndSlack && !follow && resizeAnchor.mayEngageFollow(Date()) {
            setFollow(true)
            if holdSpent {
                releaseHoldIfReady(animated: !UIAccessibility.isReduceMotionEnabled)
            }
        }
    }

    // MARK: - SwiftUI State Sync Helpers (async to never re-enter layout pass)

    private func setFollow(_ value: Bool) {
        guard follow != value else { return }
        follow = value
        let cb = onFollowChanged
        DispatchQueue.main.async { cb?(value) }
    }

    private func setAtBottom(_ value: Bool) {
        guard atBottom != value else { return }
        atBottom = value
        let cb = onAtBottomChanged
        DispatchQueue.main.async { cb?(value) }
    }

    private func setDragging(_ value: Bool) {
        let cb = onDraggingChanged
        DispatchQueue.main.async { cb?(value) }
    }

    private func reportMetricsIfChanged() {
        let v = visibleReadingHeight
        if abs(v - reportedViewport) > 0.5 {
            reportedViewport = v
            let cb = onViewportChanged
            DispatchQueue.main.async { cb?(v) }
        }
        let side = effectiveSideInsets
        let pw = max(0, view.bounds.width - side.leading - side.trailing)
        if abs(pw - reportedPaneWidth) > 0.5 {
            reportedPaneWidth = pw
            let cb = onPaneWidthChanged
            DispatchQueue.main.async { cb?(pw) }
        }
    }

    private func updateAnswerProbeScrollTop() {
        guard let window = view.window else { return }
        let frameInWindow = collectionView.convert(collectionView.bounds, to: window)
        AnswerProbe.scrollTop = frameInWindow.minY + collectionView.adjustedContentInset.top
    }

    private func reportVisibleRailRows() {
        guard isViewLoaded else { return }
        let readingTop = collectionView.contentOffset.y + collectionView.adjustedContentInset.top
        var visibleMessageIds: [String] = []
        var nextUserPositions: [String: CGFloat] = [:]
        var updates: [(String, CGFloat)] = []

        for ip in collectionView.indexPathsForVisibleItems {
            guard case .message(let sendKey) = dataSource.itemIdentifier(for: ip),
                  let idx = sendKeyToIndex[sendKey], idx < rows.count,
                  let attrs = collectionView.layoutAttributesForItem(at: ip) else { continue }
            let msg = rows[idx].message
            visibleMessageIds.append(msg.id)
            if msg.role == .user {
                let minY = (attrs.frame.minY - readingTop).rounded()
                nextUserPositions[msg.id] = minY
                if lastReportedUserPositions[msg.id] != minY {
                    updates.append((msg.id, minY))
                }
            }
        }

        for id in lastReportedUserPositions.keys where nextUserPositions[id] == nil {
            updates.append((id, .nan))
        }
        lastReportedUserPositions = nextUserPositions
        resizeAnchor.headRows(visibleMessageIds, now: Date())

        if !updates.isEmpty, let cb = onRailReport {
            DispatchQueue.main.async {
                for (id, top) in updates {
                    cb(id, top)
                }
            }
        }
    }
}

/// CADisplayLink holds its target strongly: the glide's link points here,
/// not at the controller, so a page closed mid-glide is not kept alive.
@MainActor
private final class GlideTarget: NSObject {
    weak var owner: ChatCollectionViewController?
    init(_ owner: ChatCollectionViewController) { self.owner = owner }

    // The link runs on the main run loop.
    @objc func tick(_ link: CADisplayLink) {
        guard let owner else { link.invalidate(); return }
        owner.glideTick(link)
    }
}
