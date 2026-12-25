import SwiftUI
import UIKit

// The rows of an agent's conversation, on a UICollectionView as Biny's own
// chats are (Chat/ChatCollectionView.swift). They used to sit in a
// `LazyVStack`, which decides for itself which rows are worth building, and
// with the keyboard up, the reading area resized or the app back from the
// background it could settle on none: the rows were there and the page was
// blank until something scrolled it (postmortems 366, 399). A collection
// view builds every row that crosses its bounds in the same layout pass that
// moved them, so there is no such state to end up in.

// MARK: - What the list shows

/// One row, with everything it is drawn from.
struct AgentRowPayload: Equatable, Identifiable {
    enum Kind: Equatable {
        case loadEarlier(loading: Bool)
        /// A message or a run of steps, the footer of a turn it ends, and
        /// where the agent's process started again after it.
        case group(AgentChatGroup, held: Bool, liveThought: Bool, end: AgentTurnEnd?, restarted: Date?)
        case sending(HerdrChatItem)
        case failure(ScreenFailure)
    }

    static let loadEarlierID = "\u{0}load-earlier"
    static let failureID = "\u{0}failure"

    let id: String
    var kind: Kind
    var citeMark: CiteMark?
    var findMark: AgentFindMark?
    /// Set while the row is the one a jump landed on.
    var impact: Int?
    /// The Christmas stocking hangs under it (Christmas.swift).
    var stocking = false

    /// A message of the reader's own: what the rail marks.
    var isUserMessage: Bool {
        switch kind {
        case .group(let group, _, _, _, _): group.items.first?.kind == .user
        case .sending: true
        case .loadEarlier, .failure: false
        }
    }

    /// Part of the conversation, not the button above it or the error under it.
    var isMessage: Bool {
        switch kind {
        case .group, .sending: true
        case .loadEarlier, .failure: false
        }
    }
}

/// The conversation as the page has it. Compared before anything else is
/// done: the page is drawn again on every letter typed, and arrays that
/// share their storage compare at once.
struct AgentListContent: Equatable {
    var paneID = ""
    var older: [AgentChatGroup] = []
    var live: [AgentChatGroup] = []
    var ends: [String: AgentTurnEnd] = [:]
    var held: Set<String> = []
    var liveThoughtID: String?
    /// The agent is at work: the last of the live rows is still written.
    var working = false
    var sending: [HerdrChatItem] = []
    var hasOlder = false
    var loadingOlder = false
    var failure: ScreenFailure?
    /// The item the agent's process was started again after, and when.
    var restartAfter: String?
    var restartedAt: Date?
    /// The reply the Christmas stocking hangs under.
    var stockingRow: String?
    var markedRow: String?
    var citeMark: CiteMark?
    var flashedRow: String?
    var impactToken = 0
    /// Every match of the find bar's query, and the row with the current one.
    var find: AgentFindMark?
    var findRow: String?
    var findCurrent: AgentFindMark?

    /// The rows, top to bottom. An id met twice is drawn once: a diffable
    /// snapshot traps on a second one.
    func rows() -> [AgentRowPayload] {
        var seen = Set<String>()
        var out: [AgentRowPayload] = []
        out.reserveCapacity(older.count + live.count + sending.count + 2)
        if hasOlder {
            out.append(AgentRowPayload(id: AgentRowPayload.loadEarlierID, kind: .loadEarlier(loading: loadingOlder)))
        }
        func add(_ id: String, _ kind: AgentRowPayload.Kind) {
            guard seen.insert(id).inserted else { return }
            out.append(AgentRowPayload(
                id: id,
                kind: kind,
                citeMark: markedRow == id ? citeMark : nil,
                findMark: findRow == id ? findCurrent : find,
                impact: flashedRow == id ? impactToken : nil,
                stocking: stockingRow == id))
        }
        for groups in [older, live] {
            for group in groups where !group.items.isEmpty {
                let restarted = restartAfter.map { after in group.items.contains { $0.id == after } } ?? false
                add(group.id, .group(
                    group,
                    held: group.isSteps && held.contains(group.id),
                    liveThought: group.isSteps && liveThoughtID != nil && group.items.last?.id == liveThoughtID,
                    end: ends[group.id],
                    restarted: restarted ? restartedAt : nil))
            }
        }
        for item in sending { add(item.id, .sending(item)) }
        if let failure {
            out.append(AgentRowPayload(id: AgentRowPayload.failureID, kind: .failure(failure)))
        }
        return out
    }
}

/// What the rows read from the environment, handed to each cell: a cell's
/// SwiftUI starts from nothing, whatever is set above the list.
struct AgentRowEnvironment {
    var app: AppModel
    var lightbox: Lightbox?
    var flight: SendFlight
    var arrivals: HerdrArrivals
    var paneID: String
    var computer: String?
    var openURL: OpenURLAction
    var openOnComputer: OpenOnComputer?
    var runs: CommandRuns
    var cites: [String: [Cite]]
    var turnUsers: [String: String]
    var quote: (AgentQuote) -> Void
    var rewind: ((String) -> Void)?
    var edit: ((String) -> Void)?
    var retry: ((String) -> Void)?
    var branch: ((String, HerdrRewind.BranchMode) -> Void)?
    var branching: Bool
    var jumper: CiteJumper
    var openSubagent: (HerdrToolCall) -> Void
    var sendPrompt: (String) -> Void

    /// Whether the rows would draw differently. The callbacks call the
    /// page's latest (TranscriptActions), so only their being there counts.
    func differs(from other: Self) -> Bool {
        paneID != other.paneID
            || app !== other.app
            || lightbox !== other.lightbox
            || flight !== other.flight
            || arrivals !== other.arrivals
            || computer != other.computer
            || openOnComputer != other.openOnComputer
            || runs != other.runs
            || cites != other.cites
            || turnUsers != other.turnUsers
            || (rewind == nil) != (other.rewind == nil)
            || (edit == nil) != (other.edit == nil)
            || (retry == nil) != (other.retry == nil)
            || (branch == nil) != (other.branch == nil)
            || branching != other.branching
    }
}

// MARK: - A row in its cell

/// A cell's row, changed in place while the cell goes on showing it: a reply
/// being written redraws its own words, never its cell.
@MainActor
@Observable
final class AgentRowBox {
    var payload: AgentRowPayload
    var env: AgentRowEnvironment
    var touchRipples: TouchRipples?
    /// A message just sent moves in; every other row is simply there.
    @ObservationIgnored let enters: Bool
    /// Built ahead, a block at a time.
    @ObservationIgnored let slices: RowSlices?

    init(payload: AgentRowPayload, env: AgentRowEnvironment, touchRipples: TouchRipples?, enters: Bool, slices: RowSlices? = nil) {
        self.slices = slices
        self.payload = payload
        self.env = env
        self.touchRipples = touchRipples
        self.enters = enters
    }
}

private struct AgentRowHost: View {
    let box: AgentRowBox
    let rippleBox: SendRippleBox
    let folds: RowFolds
    let loadEarlier: () -> Void

    var body: some View {
        let payload = box.payload
        let env = box.env
        AgentRowContent(payload: payload, loadEarlier: loadEarlier)
            .modifier(AgentRowEntrance(enters: box.enters))
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, Theme.Spacing.gutter)
            .modifier(RippleReader(box: rippleBox))
            .environment(\.sendRippleLeaves, true)
            .environment(\.touchRipples, box.touchRipples)
            .environment(\.citeMark, payload.citeMark)
            .environment(\.agentFindMark, payload.findMark)
            .environment(\.rowFolds, folds)
            .environment(\.rowSlices, box.slices)
            .modifier(AgentRowEnvironmentReader(env: env))
            .hoverEffectDisabled()
            .modifier(CellTopAnchored())
            .id(payload.id)
    }

    /// Read here and not in the host, so a send redraws the water alone.
    private struct RippleReader: ViewModifier {
        let box: SendRippleBox
        func body(content: Content) -> some View { content.environment(\.sendRipple, box.value) }
    }
}

private struct AgentRowEnvironmentReader: ViewModifier {
    let env: AgentRowEnvironment

    func body(content: Content) -> some View {
        content
            .environment(\.commandRuns, env.runs)
            .environment(\.herdrCites, env.cites)
            .environment(\.herdrTurnUsers, env.turnUsers)
            .environment(\.herdrQuote, env.quote)
            .environment(\.herdrRewind, env.rewind)
            .environment(\.herdrEdit, env.edit)
            .environment(\.herdrRetry, env.retry)
            .environment(\.herdrBranch, env.branch)
            .environment(\.herdrBranching, env.branching)
            .environment(\.citeJumper, env.jumper)
            .environment(\.herdrPaneID, env.paneID)
            .environment(\.herdrArrivals, env.arrivals)
            .environment(\.openHerdrSubagent, env.openSubagent)
            .environment(\.herdrSendPrompt, env.sendPrompt)
            .environment(\.herdrComputer, env.computer)
            .environment(\.openOnComputer, env.openOnComputer)
            .environment(\.openURL, env.openURL)
            .environment(env.flight)
            .environment(env.lightbox)
            .environment(env.app)
    }
}

private struct AgentRowContent: View {
    let payload: AgentRowPayload
    let loadEarlier: () -> Void

    var body: some View {
        switch payload.kind {
        case .loadEarlier(let loading):
            Button(action: loadEarlier) {
                if loading { ProgressView() } else { Text("Load earlier messages").font(.footnote) }
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 6)
        case .group(let group, let held, let liveThought, let end, let restarted):
            VStack(alignment: .leading, spacing: AgentChatListController.rowSpacing) {
                AgentChatGroupView(group: group, held: held, liveThought: liveThought)
                    .equatable()
                    .background { impact }
                if payload.stocking { ChristmasStocking() }
                if let end { BuiltLast { AgentTurnFooter(end: end) } }
                if let restarted { AgentRestartLine(at: restarted) }
            }
        case .sending(let item):
            AgentChatItemView(item: item).equatable().background { impact }
        case .failure(let failure):
            AgentFailureRow(failure: failure)
        }
    }

    @ViewBuilder
    private var impact: some View {
        if let token = payload.impact {
            ImpactFrame(token: token, cornerRadius: 16).padding(.horizontal, -10)
        }
    }
}

/// Where the new process starts: "Restarted · 18:32".
private struct AgentRestartLine: View {
    let at: Date

    var body: some View {
        HStack(spacing: 8) {
            VStack { Divider() }
            Label("Restarted · \(at.formatted(date: .omitted, time: .shortened))", systemImage: "arrow.clockwise")
                .font(.caption.weight(.medium))
                .foregroundStyle(Theme.Text.tertiary)
                .fixedSize()
            VStack { Divider() }
        }
        .padding(.vertical, 2)
    }
}

private struct AgentRowEntrance: ViewModifier {
    let enters: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var arrived = false

    func body(content: Content) -> some View {
        let waiting = enters && !arrived
        content
            .opacity(waiting ? 0 : 1)
            .offset(y: waiting && !reduceMotion ? 10 : 0)
            .onAppear {
                guard waiting else { return }
                withAnimation(Motion.snappy) { arrived = true }
            }
    }
}

// MARK: - The list in the page

/// What the page tells the list to do.
@MainActor
final class AgentListHandle {
    fileprivate(set) weak var list: AgentChatListController? {
        didSet { if list !== oldValue { list?.takeSafeArea(safeArea) } }
    }

    /// The page's whole safe area (header, composer band, keyboard, side
    /// bars), nil until SwiftUI has measured it. Handed straight to the list:
    /// through the page's state it came in three steps as a page opened, and
    /// each ran the whole page and its composer again (PM-409).
    var safeArea: EdgeInsets? {
        didSet { if safeArea != oldValue { list?.takeSafeArea(safeArea) } }
    }

    func stopFollowing() { list?.setFollow(false) }
    func scrollToEnd() { list?.scrollToEnd(animated: true) }
    func has(_ id: String) -> Bool { list?.ids.contains(id) ?? false }
    /// Brings a row to `fraction` of the way down the reading area, the same
    /// fraction of the row's own height there. False when it isn't listed.
    @discardableResult
    func scroll(to id: String, fraction: CGFloat, animated: Bool) -> Bool {
        list?.scroll(to: id, fraction: fraction, animated: animated) ?? false
    }
}

struct AgentChatList: UIViewControllerRepresentable {
    let handle: AgentListHandle
    let content: AgentListContent
    let env: AgentRowEnvironment
    /// Counts the reader's own sends: only a row that came with one moves in.
    let sendSeq: Int
    let ripple: SendRipple
    let touchRipples: TouchRipples
    let stillWater: Bool
    let railGrip: TurnRailGrip
    let railHeld: Bool
    let showsIndicator: Bool
    let onLoadEarlier: () -> Void
    let onFollowChanged: (Bool) -> Void
    let onAtBottomChanged: (Bool) -> Void
    let onDragBegan: () -> Void
    let onViewportChanged: (CGFloat) -> Void
    let onRailReport: (String, CGFloat) -> Void

    func makeUIViewController(context: Context) -> AgentChatListController {
        let vc = AgentChatListController()
        handle.list = vc
        vc.apply(self)
        // A new list starts at the end, whatever the one before it left.
        DispatchQueue.main.async {
            onFollowChanged(vc.follow)
            onAtBottomChanged(vc.atBottom)
        }
        return vc
    }

    func updateUIViewController(_ vc: AgentChatListController, context: Context) {
        handle.list = vc
        vc.apply(self)
    }

    static func dismantleUIViewController(_ vc: AgentChatListController, coordinator: ()) {
        vc.teardown()
    }
}

// MARK: - The controller

final class AgentChatListController: UIViewController, UICollectionViewDelegate, UIGestureRecognizerDelegate {
    private enum Section { case main }

    static let rowSpacing: CGFloat = 14
    private static let edge: CGFloat = 12
    /// Nearer the end than this, the ↓ isn't shown.
    static let bottomSlack: CGFloat = 60
    private static let atVeryEndSlack: CGFloat = 4

    private(set) var collectionView: ChatListCollectionView!
    private var dataSource: UICollectionViewDiffableDataSource<Section, String>!

    private var content = AgentListContent()
    private var env: AgentRowEnvironment?
    private(set) var ids: [String] = []
    private var payloads: [String: AgentRowPayload] = [:]
    /// Sent, and not yet drawn: these move in when their cell is made.
    private var entering: Set<String> = []
    private var sendSeq: Int?
    let boxes = NSMapTable<UICollectionViewCell, AgentRowBox>.weakToStrongObjects()
    private let rippleBox = SendRippleBox()
    private let folds = RowFolds()

    /// The next screen's rows, built while the page is still.
    let ahead = RowsAhead()
    /// Shown, and not on its way in or out: a page being pushed has enough to do.
    private var hasAppeared = false

    private var onLoadEarlier: (() -> Void)?
    private var onFollowChanged: ((Bool) -> Void)?
    private var onAtBottomChanged: ((Bool) -> Void)?
    private var onDragBegan: (() -> Void)?
    private var onViewportChanged: ((CGFloat) -> Void)?
    private var onRailReport: ((String, CGFloat) -> Void)?
    private weak var railGrip: TurnRailGrip?
    private weak var touchRipples: TouchRipples?
    private var stillWater = true
    private var panStirsWater = false
    private var railHeld = false
    private var showsIndicator = true

    /// Whether the page stays at its end as the conversation grows. Only the
    /// reader changes it; growth and resizes never do.
    private(set) var follow = true
    private(set) var atBottom = true
    private var hasPositioned = false
    /// Our own moves of the offset, told from the reader's.
    private var isProgrammaticScroll = false
    private var isAdjustingLayout = false
    /// Other rows are being put in.
    private var isTakingRows = false
    private var interactionGen = 0
    private var lastOffsetY: CGFloat = 0
    private var lastContentHeight: CGFloat = 0
    private var lastBoundsHeight: CGFloat = 0
    private var lastTop: CGFloat = 0
    private var lastBottom: CGFloat = 0
    private var reportedViewport: CGFloat = 0
    private var reportedTops: [String: CGFloat] = [:]
    /// The row an animated scroll is on its way to. Rows on the way are
    /// measured as they come in, so where it is only settles on arrival.
    private var landing: (id: String, fraction: CGFloat, gen: Int)?

    private var safeArea: EdgeInsets?
    private var appliedSide = ChatView.SideInsets()
    private var resizeAnchor = ResizeAnchor()
    private var widthRound = 0

    private var glideLink: CADisplayLink?
    private var glideLastTime: CFTimeInterval = 0
    private var glideVelocity: CGFloat = 0

    private var tapToHideKeyboard: UITapGestureRecognizer?
    private var lastHeal = Date.distantPast

    override func loadView() {
        let root = UIView()
        root.backgroundColor = .clear
        view = root
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        let cv = ChatListCollectionView(frame: view.bounds, collectionViewLayout: makeLayout())
        cv.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        cv.backgroundColor = .clear
        cv.alwaysBounceVertical = true
        cv.alwaysBounceHorizontal = false
        cv.showsHorizontalScrollIndicator = false
        cv.showsVerticalScrollIndicator = showsIndicator
        cv.keyboardDismissMode = .interactive
        cv.contentInsetAdjustmentBehavior = .scrollableAxes
        cv.selfSizingInvalidation = .enabledIncludingConstraints
        cv.panGestureRecognizer.allowedScrollTypesMask = .all
        cv.accessibilityIdentifier = "agentChatList"
        cv.delegate = self
        if #available(iOS 26.0, *) {
            cv.topEdgeEffect.style = .soft
            cv.bottomEdgeEffect.style = .soft
            cv.bottomEdgeEffect.isHidden = true
        }
        cv.onLayoutPass = { [weak self] in self?.handleLayoutPass() }
        cv.onWidthWillChange = { [weak self] _, _ in self?.handleWidthChange() }
        view.addSubview(cv)
        collectionView = cv

        // A tap on the conversation puts the keyboard away.
        let tap = UITapGestureRecognizer(target: self, action: #selector(handleBackgroundTap))
        tap.cancelsTouchesInView = false
        tap.delaysTouchesBegan = false
        tap.delaysTouchesEnded = false
        tap.delegate = self
        cv.addGestureRecognizer(tap)
        tapToHideKeyboard = tap

        let registration = UICollectionView.CellRegistration<UICollectionViewCell, String> { [weak self] cell, _, id in
            self?.configure(cell, id: id)
        }
        dataSource = UICollectionViewDiffableDataSource<Section, String>(collectionView: cv) { cv, indexPath, id in
            cv.dequeueConfiguredReusableCell(using: registration, for: indexPath, item: id)
        }

        ahead.attach(to: view, list: cv) { [weak self, weak cv] in
            guard let self, let cv, let source = self.dataSource else { return [] }
            return Set(cv.indexPathsForVisibleItems.compactMap { source.itemIdentifier(for: $0) })
        }
        ahead.step = { [weak self] moving in self?.buildAhead(moving: moving) ?? false }
        for gone in [UIApplication.didReceiveMemoryWarningNotification, UIApplication.didEnterBackgroundNotification] {
            NotificationCenter.default.addObserver(self, selector: #selector(letGoOfRowsAhead), name: gone, object: nil)
        }
        NotificationCenter.default.addObserver(self, selector: #selector(shownAgain), name: UIApplication.didBecomeActiveNotification, object: nil)

        railGrip?.attach(cv)
        syncWater()
        applyAdditionalSafeArea()
        if !ids.isEmpty { applySnapshot(reload: true) }
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        hasAppeared = true
        shownAgain()
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        hasAppeared = false
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        letGoOfRowsAhead()
    }

    override func viewWillLayoutSubviews() {
        super.viewWillLayoutSubviews()
        // At the end before the first pass, which would otherwise build the
        // oldest rows only to scroll away from them.
        positionInitially()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        applyAdditionalSafeArea()
        syncSides()
        reportViewport()
    }

    override func viewSafeAreaInsetsDidChange() {
        super.viewSafeAreaInsetsDidChange()
        applyAdditionalSafeArea()
        syncSides()
    }

    func teardown() {
        stopGlide()
        ahead.step = nil
        ahead.letGoAll()
        if panStirsWater {
            collectionView?.panGestureRecognizer.removeTarget(self, action: #selector(stirWater(_:)))
            panStirsWater = false
        }
        boxes.removeAllObjects()
    }

    private func makeLayout() -> UICollectionViewCompositionalLayout {
        UICollectionViewCompositionalLayout { [weak self] _, environment in
            let size = NSCollectionLayoutSize(widthDimension: .fractionalWidth(1), heightDimension: .estimated(ChatListCollectionView.rowEstimate))
            let group = NSCollectionLayoutGroup.vertical(layoutSize: size, subitems: [NSCollectionLayoutItem(layoutSize: size)])
            let section = NSCollectionLayoutSection(group: group)
            section.interGroupSpacing = Self.rowSpacing
            section.contentInsetsReference = .none
            let side = ChatCollectionViewController.sectionHorizontalInsets(
                totalWidth: environment.container.contentSize.width,
                side: self?.sides ?? ChatView.SideInsets())
            section.contentInsets = NSDirectionalEdgeInsets(top: Self.edge, leading: side.leading, bottom: Self.edge, trailing: side.trailing)
            return section
        }
    }

    // MARK: Taking in what the page has

    func apply(_ view: AgentChatList) {
        onLoadEarlier = view.onLoadEarlier
        onFollowChanged = view.onFollowChanged
        onAtBottomChanged = view.onAtBottomChanged
        onDragBegan = view.onDragBegan
        onViewportChanged = view.onViewportChanged
        onRailReport = view.onRailReport
        railHeld = view.railHeld
        if railGrip !== view.railGrip {
            railGrip = view.railGrip
            if isViewLoaded { view.railGrip.attach(collectionView) }
        }
        if showsIndicator != view.showsIndicator {
            showsIndicator = view.showsIndicator
            if isViewLoaded { collectionView.showsVerticalScrollIndicator = showsIndicator }
        }
        if rippleBox.value.id != view.ripple.id { rippleBox.value = view.ripple }
        let waterChanged = touchRipples !== view.touchRipples || stillWater != view.stillWater
        touchRipples = view.touchRipples
        stillWater = view.stillWater
        if waterChanged, isViewLoaded { syncWater() }

        let envChanged = env.map { view.env.differs(from: $0) } ?? true
        env = view.env
        let sent = sendSeq != nil && sendSeq != view.sendSeq
        sendSeq = view.sendSeq
        guard view.content != content || envChanged || waterChanged || (ids.isEmpty && view.content.hasOlder) else { return }
        take(view.content, sent: sent)
    }

    private func take(_ next: AgentListContent, sent: Bool) {
        let switched = !content.paneID.isEmpty && content.paneID != next.paneID
        let rows = next.rows()
        let nextIDs = rows.map(\.id)
        let old = ids
        // What the rows out of sight are drawn from, or whether one of them
        // is still written; the rest of a reply's growth is on the screen.
        let changedElsewhere = old != nextIDs || content.working != next.working || content.find != next.find || content.findRow != next.findRow
        content = next
        if sent, !switched, !old.isEmpty {
            for item in next.sending where payloads[item.id] == nil { entering.insert(item.id) }
        }
        payloads = Dictionary(rows.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        entering.formIntersection(nextIDs)

        if switched {
            stopGlide()
            landing = nil
            entering = []
            folds.open = [:]
            resizeAnchor = ResizeAnchor()
            widthRound += 1
            interactionGen &+= 1
            reportedTops = [:]
            isProgrammaticScroll = false
            ahead.reset()
            setFollow(true)
        }
        if changedElsewhere { ahead.wake(after: RowsAhead.settled) }
        guard isViewLoaded else {
            ids = nextIDs
            return
        }
        guard old != nextIDs else {
            updateVisibleCells()
            return
        }
        // Everything new, or everything gone: the page starts over at its end.
        let fresh = switched || old.isEmpty || nextIDs.isEmpty
        let place = fresh || follow ? nil : readingPlace(keptIn: payloads)
        let grewAbove = !fresh && Self.grewAbove(old: old, new: nextIDs)
        ids = nextIDs
        if fresh { hasPositioned = false }
        applySnapshot(reload: fresh)
        if fresh {
            if switched || old.isEmpty { setFollow(true) }
            view.setNeedsLayout()
            collectionView.setNeedsLayout()
            return
        }
        updateVisibleCells()
        if let place {
            restore(place)
        } else if follow, grewAbove, !isMoving {
            // Rows came in over the page's end: hold it there, with no glide
            // past everything that landed above.
            collectionView.layoutIfNeeded()
            pinToEnd()
        }
        reportRail()
    }

    /// Whether rows were put in over the first message the list had.
    nonisolated static func grewAbove(old: [String], new: [String]) -> Bool {
        let had = Set(old)
        let isMessage = { (id: String) in id != AgentRowPayload.loadEarlierID }
        guard let first = new.first(where: isMessage) else { return false }
        return !had.contains(first)
    }

    private func applySnapshot(reload: Bool) {
        isTakingRows = true
        defer { isTakingRows = false }
        var snapshot = NSDiffableDataSourceSnapshot<Section, String>()
        snapshot.appendSections([.main])
        snapshot.appendItems(ids, toSection: .main)
        if reload {
            dataSource.applySnapshotUsingReloadData(snapshot)
        } else {
            dataSource.apply(snapshot, animatingDifferences: false)
        }
    }

    // MARK: Cells

    private func configure(_ cell: UICollectionViewCell, id: String) {
        guard let env, let payload = payloads[id] else { return }
        let ripples = stillWater ? nil : touchRipples
        if let box = boxes.object(forKey: cell), box.payload.id == id, cell.contentConfiguration != nil, RowsAhead.row(in: cell)?.spent != true {
            if box.payload != payload { box.payload = payload }
            hand(env, to: box)
            RowsAhead.takeBack(cell)
            return
        }
        cell.backgroundConfiguration = .clear()
        if let row = ahead.rowToShow(id, in: cell, isCurrent: isCurrent, make: { makeRow(id, from: $0) }), let box = row.box as? AgentRowBox {
            boxes.setObject(box, forKey: cell)
            cell.contentConfiguration = BuiltRowConfiguration(row: row)
            return
        }
        let box = AgentRowBox(payload: payload, env: env, touchRipples: ripples, enters: entering.remove(id) != nil)
        boxes.setObject(box, forKey: cell)
        cell.contentConfiguration = configuration(of: box)
    }

    private func configuration(of box: AgentRowBox) -> some UIContentConfiguration {
        UIHostingConfiguration {
            AgentRowHost(box: box, rippleBox: rippleBox, folds: folds) { [weak self] in self?.onLoadEarlier?() }
                .environment(\.pageRest, ahead.rest.row(box.payload.id))
        }
        .margins(.all, 0)
    }

    private func hand(_ env: AgentRowEnvironment, to box: AgentRowBox) {
        if env.differs(from: box.env) { box.env = env }
        let ripples = stillWater ? nil : touchRipples
        if box.touchRipples !== ripples { box.touchRipples = ripples }
    }

    // MARK: Rows built ahead (RowsAhead)

    @objc private func letGoOfRowsAhead() { ahead.letGoAll() }

    @objc private func shownAgain() { ahead.wake(after: RowsAhead.settled) }

    /// Builds a row of the next screen, or a slice of one; whether there was
    /// anything to build.
    private func buildAhead(moving: Bool) -> Bool {
        guard isViewLoaded, view.window != nil, hasAppeared, hasPositioned, env != nil,
              UIApplication.shared.applicationState == .active,
              // cameToRest and the last scrolled frame wake it again.
              moving || !collectionView.isTracking && !isMoving, glideLink == nil, landing == nil,
              // A page that follows an agent at work goes nowhere else.
              !(follow && content.working),
              collectionView.numberOfItems(inSection: 0) == ids.count else { return false }
        return ahead.buildNext(in: collectionView, items: ids.count, atBottom: atBottom) { self.ids[$0] } row: { i in
            let id = self.ids[i]
            return self.ahead.rows[id].flatMap { self.isCurrent($0) ? $0 : nil } ?? self.makeRow(id, slices: RowSlices())
        }
    }

    /// Whether a row built before can be shown: it says what it said. The
    /// rest of what it reads it is handed, as a cell on screen is.
    private func isCurrent(_ row: BuiltRow) -> Bool {
        guard let env, let id = row.item as? String, let box = row.box as? AgentRowBox, box.payload == payloads[id] else { return false }
        hand(env, to: box)
        return true
    }

    /// Nil for a row that is not built ahead: the page's own few, one that
    /// moves in once it is seen, and what the agent is writing.
    private func makeRow(_ id: String, from last: BuiltRow? = nil, slices: RowSlices? = nil) -> BuiltRow? {
        guard let env, let payload = payloads[id], !entering.contains(id),
              case .group(let group, held: false, liveThought: false, _, _) = payload.kind,
              !(content.working && group.id == content.live.last?.id),
              !group.items.contains(where: { env.arrivals.isNew($0.id) }) else { return nil }
        let box = AgentRowBox(payload: payload, env: env, touchRipples: stillWater ? nil : touchRipples, enters: false, slices: slices)
        return BuiltRow(item: id, box: box, content: BuiltRow.view(of: configuration(of: box), from: last), slices: slices)
    }

    private func updateVisibleCells() {
        for indexPath in collectionView.indexPathsForVisibleItems {
            guard let id = dataSource.itemIdentifier(for: indexPath),
                  let cell = collectionView.cellForItem(at: indexPath) else { continue }
            configure(cell, id: id)
        }
    }

    /// A cell made ahead of time may have been made from an older row.
    func collectionView(_ collectionView: UICollectionView, willDisplay cell: UICollectionViewCell, forItemAt indexPath: IndexPath) {
        guard let id = dataSource.itemIdentifier(for: indexPath) else { return }
        configure(cell, id: id)
    }

    // MARK: Insets

    fileprivate func takeSafeArea(_ insets: EdgeInsets?) {
        safeArea = insets
        guard isViewLoaded else { return }
        applyAdditionalSafeArea()
        syncSides()
    }

    private func applyAdditionalSafeArea() {
        guard let safeArea else { return }
        let existing = additionalSafeAreaInsets
        let systemTop = max(0, view.safeAreaInsets.top - existing.top)
        let systemBottom = max(0, view.safeAreaInsets.bottom - existing.bottom)
        let top = max(0, safeArea.top - systemTop)
        let bottom = max(0, safeArea.bottom - systemBottom)
        if abs(top - existing.top) > 0.5 || abs(bottom - existing.bottom) > 0.5 {
            additionalSafeAreaInsets = UIEdgeInsets(top: top, left: 0, bottom: bottom, right: 0)
        }
    }

    /// What the side bars take, as SwiftUI has it, or UIKit's own until then.
    private var sides: ChatView.SideInsets {
        if let safeArea { return ChatView.SideInsets(leading: safeArea.leading, trailing: safeArea.trailing) }
        guard isViewLoaded else { return ChatView.SideInsets() }
        let insets = view.safeAreaInsets
        let rtl = view.effectiveUserInterfaceLayoutDirection == .rightToLeft
        return ChatView.SideInsets(leading: rtl ? insets.right : insets.left, trailing: rtl ? insets.left : insets.right)
    }

    private func syncSides() {
        let now = sides
        guard now != appliedSide else { return }
        appliedSide = now
        collectionView?.collectionViewLayout.invalidateLayout()
    }

    // MARK: Where the page is

    private var minOffsetY: CGFloat { -collectionView.adjustedContentInset.top }

    private var maxOffsetY: CGFloat {
        max(minOffsetY, collectionView.contentSize.height + collectionView.adjustedContentInset.bottom - collectionView.bounds.height)
    }

    /// The reading area: the window less the header, the composer and the keyboard.
    private var viewport: CGFloat {
        let inset = collectionView.adjustedContentInset
        return max(0, collectionView.bounds.height - inset.top - inset.bottom)
    }

    /// Under the reader's finger, or still running from it. Asked of the
    /// scroll view each time: a flag of our own would stay set after a drag
    /// whose end was never told, and with it nothing puts the page right.
    private var isMoving: Bool { collectionView.isDragging || collectionView.isDecelerating }

    private func setOffset(_ y: CGFloat, animated: Bool = false) {
        let clamped = min(maxOffsetY, max(minOffsetY, y))
        guard abs(collectionView.contentOffset.y - clamped) > 0.5 else { return }
        isProgrammaticScroll = true
        collectionView.setContentOffset(CGPoint(x: collectionView.contentOffset.x, y: clamped), animated: animated)
        lastOffsetY = clamped
        if !animated { isProgrammaticScroll = false }
    }

    private func indexPath(of id: String) -> IndexPath? {
        guard isViewLoaded, let ip = dataSource.indexPath(for: id),
              ip.section < collectionView.numberOfSections,
              ip.item < collectionView.numberOfItems(inSection: ip.section) else { return nil }
        return ip
    }

    private func bring(_ ip: IndexPath, _ position: UICollectionView.ScrollPosition) {
        isProgrammaticScroll = true
        collectionView.scrollToItem(at: ip, at: position, animated: false)
        lastOffsetY = collectionView.contentOffset.y
        isProgrammaticScroll = false
    }

    private func positionInitially() {
        guard isViewLoaded, !hasPositioned, !ids.isEmpty, collectionView.bounds.height > 0 else { return }
        hasPositioned = true
        guard follow else { return }
        // None of it is the reader scrolling, nor for a pass in the middle
        // to put right: pinToEnd does, once the page stands there.
        let nested = isAdjustingLayout
        isAdjustingLayout = true
        defer { isAdjustingLayout = nested }
        collectionView.startAtEnd()
        lastOffsetY = collectionView.contentOffset.y
        pinToEnd()
    }

    /// At the end, and still there once the rows that came into sight have
    /// their real heights: in one go, so no frame shows the page short of it.
    private func pinToEnd() {
        stopGlide()
        guard !ids.isEmpty else { return }
        let nested = isAdjustingLayout
        isAdjustingLayout = true
        defer { isAdjustingLayout = nested }
        for _ in 0..<8 {
            setOffset(maxOffsetY)
            collectionView.layoutIfNeeded()
            if abs(maxOffsetY - collectionView.contentOffset.y) <= 0.5 { break }
        }
        noteGeometry()
    }

    private func noteGeometry() {
        let inset = collectionView.adjustedContentInset
        lastContentHeight = collectionView.contentSize.height
        lastBoundsHeight = collectionView.bounds.height
        lastTop = inset.top
        lastBottom = inset.bottom
    }

    /// The page has another size than at the last pass, or is taking one:
    /// UIKit moves the offset itself to fit it (content gone, the window
    /// folded, the keyboard), which is not the reader scrolling.
    private var isFitting: Bool {
        if isAdjustingLayout || isTakingRows || collectionView.isLayingOut { return true }
        let inset = collectionView.adjustedContentInset
        return abs(collectionView.contentSize.height - lastContentHeight) > 0.5
            || abs(collectionView.bounds.height - lastBoundsHeight) > 0.5
            || abs(inset.top - lastTop) > 0.5
            || abs(inset.bottom - lastBottom) > 0.5
    }

    /// Runs at the end of every layout pass of the list: the page is put
    /// right in the same frame that changed it.
    private func handleLayoutPass() {
        guard !isAdjustingLayout else { return }
        isAdjustingLayout = true
        defer { isAdjustingLayout = false }

        let contentHeight = collectionView.contentSize.height
        let boundsHeight = collectionView.bounds.height
        let inset = collectionView.adjustedContentInset
        let frameChanged = abs(boundsHeight - lastBoundsHeight) > 0.5
            || abs(inset.top - lastTop) > 0.5
            || abs(inset.bottom - lastBottom) > 0.5
        let grew = contentHeight > lastContentHeight + 0.5
        let changed = frameChanged || abs(contentHeight - lastContentHeight) > 0.5
        noteGeometry()

        if !hasPositioned { positionInitially() }
        if !isMoving, hasPositioned, landing == nil {
            if follow {
                let y = collectionView.contentOffset.y
                let glides = !frameChanged && hasAppeared && ChatCollectionViewController.shouldGlide(
                    from: y, to: maxOffsetY, viewport: boundsHeight, reduceMotion: UIAccessibility.isReduceMotionEnabled)
                if glides, glideLink != nil {
                    // Under way: it reads where the end is at every frame.
                } else if glides, grew {
                    startGlide()
                } else if changed || abs(maxOffsetY - y) > 0.5 {
                    pinToEnd()
                }
            } else {
                // Never past either end: content that shrank, or an area
                // that grew, leaves the offset beyond the last row.
                let y = collectionView.contentOffset.y
                if y > maxOffsetY + 1 { setOffset(maxOffsetY) } else if y < minOffsetY - 1 { setOffset(minOffsetY) }
            }
        }
        if changed {
            setAtBottom(maxOffsetY - collectionView.contentOffset.y <= Self.bottomSlack || glideLink != nil)
            reportViewport()
            reportRail()
        }
        if frameChanged { ahead.wake(after: RowsAhead.settled) }
        if changed || collectionView.visibleCells.isEmpty {
            DispatchQueue.main.async { [weak self] in self?.healIfBlank() }
        }
    }

    /// Rows and none on screen, at rest. Nothing is known to lead here; if
    /// something does, the reader sees the conversation and the log says so.
    func healIfBlank() {
        guard isViewLoaded, view.window != nil, !ids.isEmpty, viewport > 40, !isMoving, glideLink == nil,
              Date().timeIntervalSince(lastHeal) > 1 else { return }
        collectionView.layoutIfNeeded()
        // A cell on screen whose row is elsewhere is as blank as none.
        let bare = collectionView.visibleCells.filter { RowsAhead.takeBack($0) }.count
        if bare > 0 { Log.view.error("herdr chat \(self.content.paneID): \(bare) cells on screen without their rows; put back") }
        guard collectionView.indexPathsForVisibleItems.isEmpty else { return }
        lastHeal = Date()
        Log.view.error("herdr chat \(self.content.paneID): no row on screen rows=\(self.ids.count) offset=\(Int(self.collectionView.contentOffset.y)) content=\(Int(self.collectionView.contentSize.height)) bounds=\(Int(self.collectionView.bounds.height)) follow=\(self.follow); laying out again")
        hasPositioned = false
        ahead.letGoAll()
        setFollow(true)
        applySnapshot(reload: true)
        view.setNeedsLayout()
        view.layoutIfNeeded()
    }

    // MARK: Glide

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
        guard isViewLoaded, follow, !isMoving, !ids.isEmpty else { return stopGlide() }
        let now = link.targetTimestamp
        let dt = min(0.05, now - glideLastTime)
        glideLastTime = now
        let y = collectionView.contentOffset.y
        let target = maxOffsetY
        guard target > y else { return stopGlide() }
        let step = ChatCollectionViewController.glideStep(from: y, velocity: glideVelocity, to: target, dt: dt)
        glideVelocity = step.v
        let next = min(maxOffsetY, max(minOffsetY, step.y))
        isProgrammaticScroll = true
        collectionView.contentOffset.y = next
        lastOffsetY = next
        isProgrammaticScroll = false
        if next >= target { stopGlide() }
    }

    // MARK: Moves the page asks for

    func scrollToEnd(animated: Bool) {
        landing = nil
        interactionGen &+= 1
        setFollow(true)
        guard isViewLoaded, !ids.isEmpty, let last = indexPath(of: ids[ids.count - 1]) else { return }
        // Lets go of a fling still running.
        if collectionView.isDecelerating { collectionView.setContentOffset(collectionView.contentOffset, animated: false) }
        collectionView.layoutIfNeeded()
        let height = collectionView.bounds.height
        if maxOffsetY - collectionView.contentOffset.y > height * 1.5 {
            // Far up a long conversation: the rows between are only
            // estimated, and gliding past them all would build every one.
            bring(last, .bottom)
            collectionView.layoutIfNeeded()
            setOffset(maxOffsetY)
            collectionView.layoutIfNeeded()
            if animated, !UIAccessibility.isReduceMotionEnabled {
                // The glide first: a page at rest is put back at its end.
                startGlide()
                setOffset(maxOffsetY - height * 0.4)
            } else {
                setOffset(maxOffsetY)
            }
        } else if animated, !UIAccessibility.isReduceMotionEnabled, maxOffsetY > collectionView.contentOffset.y + 0.5 {
            startGlide()
        } else {
            pinToEnd()
        }
    }

    @discardableResult
    func scroll(to id: String, fraction: CGFloat, animated: Bool) -> Bool {
        guard let ip = indexPath(of: id) else { return false }
        stopGlide()
        interactionGen &+= 1
        landing = nil
        setFollow(false)
        if collectionView.isDecelerating { collectionView.setContentOffset(collectionView.contentOffset, animated: false) }
        collectionView.layoutIfNeeded()
        guard let target = offset(of: ip, fraction: fraction) else { return false }
        let far = abs(target - collectionView.contentOffset.y) > collectionView.bounds.height * 3
        if animated, !far, abs(min(maxOffsetY, max(minOffsetY, target)) - collectionView.contentOffset.y) > 0.5 {
            landing = (id, fraction, interactionGen)
            setOffset(target, animated: true)
        } else {
            land(id, fraction: fraction)
        }
        return true
    }

    private func offset(of ip: IndexPath, fraction: CGFloat) -> CGFloat? {
        guard let frame = collectionView.layoutAttributesForItem(at: ip)?.frame else { return nil }
        return frame.minY + frame.height * fraction - collectionView.adjustedContentInset.top - viewport * fraction
    }

    /// Straight there, again as the rows around it take their real heights.
    private func land(_ id: String, fraction: CGFloat) {
        landing = nil
        for _ in 0..<6 {
            guard let ip = indexPath(of: id), let target = offset(of: ip, fraction: fraction) else { return }
            let before = collectionView.contentOffset.y
            setOffset(target)
            collectionView.layoutIfNeeded()
            if abs(collectionView.contentOffset.y - before) <= 0.5 { break }
        }
        setAtBottom(maxOffsetY - collectionView.contentOffset.y <= Self.bottomSlack)
        reportRail()
    }

    // MARK: Keeping the reader's place

    private struct Place {
        /// Rows on screen, top first, and how far under the window's top each was.
        var rows: [(id: String, y: CGFloat)]
        /// How far the content's end was, for when none of them is left.
        var toEnd: CGFloat
    }

    private func readingPlace(keptIn next: [String: AgentRowPayload]) -> Place {
        let y = collectionView.contentOffset.y
        let rows = visibleRows().filter { next[$0.id]?.isMessage == true }.map { (id: $0.id, y: $0.frame.minY - y) }
        return Place(rows: rows, toEnd: collectionView.contentSize.height - y)
    }

    private func restore(_ place: Place) {
        for _ in 0..<3 {
            collectionView.layoutIfNeeded()
            var target = collectionView.contentSize.height - place.toEnd
            if let row = place.rows.first(where: { indexPath(of: $0.id) != nil }),
               let ip = indexPath(of: row.id), let frame = collectionView.layoutAttributesForItem(at: ip)?.frame {
                target = frame.minY - row.y
            }
            guard abs(target - collectionView.contentOffset.y) > 0.5 else { return }
            if isMoving {
                // Mid-drag the finger keeps its hold: only the origin moves.
                isProgrammaticScroll = true
                collectionView.contentOffset.y = target
                lastOffsetY = target
                isProgrammaticScroll = false
            } else {
                setOffset(target)
            }
        }
    }

    private func visibleRows() -> [(id: String, frame: CGRect)] {
        collectionView.indexPathsForVisibleItems.sorted().compactMap { ip in
            guard let id = dataSource.itemIdentifier(for: ip),
                  let frame = collectionView.layoutAttributesForItem(at: ip)?.frame else { return nil }
            return (id, frame)
        }
    }

    /// The rows with a cell on screen, top first.
    var visibleIDs: [String] {
        guard isViewLoaded else { return [] }
        return collectionView.indexPathsForVisibleItems.sorted().compactMap { dataSource.itemIdentifier(for: $0) }
    }

    /// An iPhone Duo folded or opened, a side bar shown: every row wraps
    /// again, and the reader's place goes by its row, not its offset.
    private func handleWidthChange() {
        let order = Dictionary(ids.enumerated().map { ($1, $0) }, uniquingKeysWith: { a, _ in a })
        let target = resizeAnchor.beginWidthChange(following: follow, now: Date()) { order[$0] }
        widthRound += 1
        let round = widthRound
        let gen = interactionGen
        ahead.letGoAll()
        // After the passes below.
        ahead.wake(after: RowsAhead.settled + 0.2)
        collectionView.collectionViewLayout.invalidateLayout()
        Task { @MainActor [weak self] in
            for delay in [0, 30, 90, 180, 300] {
                if delay > 0 { try? await Task.sleep(for: .milliseconds(delay)) }
                guard let self, self.widthRound == round, self.interactionGen == gen, !self.isMoving else { return }
                self.collectionView.layoutIfNeeded()
                switch target {
                case .row(let id): self.land(id, fraction: 0)
                case .end: if self.follow { self.pinToEnd() }
                case .none: break
                }
            }
        }
    }

    // MARK: Scrolling

    func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
        stopGlide()
        landing = nil
        isProgrammaticScroll = false
        interactionGen &+= 1
        setFollow(false)
        let began = onDragBegan
        DispatchQueue.main.async { began?() }
    }

    /// A tap on the status bar.
    func scrollViewShouldScrollToTop(_ scrollView: UIScrollView) -> Bool {
        interactionGen &+= 1
        setFollow(false)
        return true
    }

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        let y = scrollView.contentOffset.y
        if !isProgrammaticScroll, !isMoving, isFitting {
            // Nobody scrolled: the pass that comes with it puts the page right.
            lastOffsetY = y
            return
        }
        let toEnd = maxOffsetY - y
        // On its way to the end is at the end: the ↓ must not flash in.
        setAtBottom(toEnd <= Self.bottomSlack || glideLink != nil)
        if !isProgrammaticScroll, y < lastOffsetY - 1, toEnd > Self.atVeryEndSlack {
            // Up without a drag: a trackpad, a mouse wheel, the status bar.
            interactionGen &+= 1
            setFollow(false)
        }
        lastOffsetY = y
        reportRail()
        ahead.moved(to: y, scrolled: !isProgrammaticScroll && !isAdjustingLayout)
    }

    func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
        if !decelerate { cameToRest() }
    }

    func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) { cameToRest() }

    func scrollViewDidEndScrollingAnimation(_ scrollView: UIScrollView) {
        isProgrammaticScroll = false
        lastOffsetY = scrollView.contentOffset.y
        if let landing {
            if landing.gen == interactionGen { land(landing.id, fraction: landing.fraction) } else { self.landing = nil }
        } else if follow, !isMoving {
            pinToEnd()
        }
        reportRail()
        healIfBlank()
        ahead.moved(to: scrollView.contentOffset.y, scrolled: false)
    }

    /// Resting at the very end follows again, however it got there; within
    /// the ↓'s slack a short pull up is left where it is.
    private func cameToRest() {
        if !railHeld, maxOffsetY - collectionView.contentOffset.y <= Self.atVeryEndSlack, resizeAnchor.mayEngageFollow(Date()) {
            setFollow(true)
        }
        // What changed under the finger is put right now that it is gone.
        collectionView.setNeedsLayout()
        healIfBlank()
        ahead.moved(to: collectionView.contentOffset.y, scrolled: true)
    }

    // MARK: Telling the page

    // On the next turn of the run loop: a layout pass may be under way, and
    // SwiftUI state set inside one is dropped or loops.

    func setFollow(_ on: Bool) {
        guard follow != on else { return }
        follow = on
        if on { landing = nil } else { stopGlide() }
        let changed = onFollowChanged
        DispatchQueue.main.async { changed?(on) }
    }

    private func setAtBottom(_ on: Bool) {
        guard atBottom != on else { return }
        atBottom = on
        let changed = onAtBottomChanged
        DispatchQueue.main.async { changed?(on) }
    }

    private func reportViewport() {
        let now = viewport
        guard abs(now - reportedViewport) > 0.5 else { return }
        reportedViewport = now
        let changed = onViewportChanged
        DispatchQueue.main.async { changed?(now) }
    }

    /// Where the reader's own messages are, for the rail.
    private func reportRail() {
        guard isViewLoaded else { return }
        let top = collectionView.contentOffset.y + collectionView.adjustedContentInset.top
        var onScreen: [String] = []
        var tops: [String: CGFloat] = [:]
        var updates: [(String, CGFloat)] = []
        for row in visibleRows() {
            guard let payload = payloads[row.id], payload.isMessage else { continue }
            onScreen.append(row.id)
            guard payload.isUserMessage else { continue }
            let y = (row.frame.minY - top).rounded()
            tops[row.id] = y
            if reportedTops[row.id] != y { updates.append((row.id, y)) }
        }
        for id in reportedTops.keys where tops[id] == nil { updates.append((id, .nan)) }
        reportedTops = tops
        resizeAnchor.headRows(onScreen, now: Date())
        guard !updates.isEmpty, let report = onRailReport else { return }
        DispatchQueue.main.async { for (id, y) in updates { report(id, y) } }
    }

    // MARK: Fingers

    private func syncWater() {
        let stirs = !stillWater && touchRipples != nil
        guard stirs != panStirsWater else { return }
        panStirsWater = stirs
        if stirs {
            collectionView.panGestureRecognizer.addTarget(self, action: #selector(stirWater(_:)))
            #if DEBUG
            TouchRipples.devLatest = touchRipples
            #endif
        } else {
            collectionView.panGestureRecognizer.removeTarget(self, action: #selector(stirWater(_:)))
        }
    }

    @objc private func stirWater(_ pan: UIPanGestureRecognizer) {
        guard !stillWater, let ripples = touchRipples else { return }
        if pan.state == .began, let window = view.window { ripples.cover(window.bounds.size) }
        ripples.track(pan)
    }

    @objc private func handleBackgroundTap() { hideKeyboard() }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        guard gestureRecognizer === tapToHideKeyboard else { return true }
        guard KeyboardPresence.shared.visible else { return false }
        var at = touch.view
        while let view = at, view !== collectionView {
            if view is UIControl { return false }
            at = view.superview
        }
        return true
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
        gestureRecognizer === tapToHideKeyboard
    }
}

/// A display link holds its target: this one lets a page closed mid-glide go.
@MainActor
private final class GlideTarget: NSObject {
    weak var owner: AgentChatListController?
    init(_ owner: AgentChatListController) { self.owner = owner }

    @objc func tick(_ link: CADisplayLink) {
        guard let owner else { return link.invalidate() }
        owner.glideTick(link)
    }
}
