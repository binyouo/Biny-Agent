// A board: four columns of cards, each card a coding task the Mac runs in
// its own herdr chat. A phone shows one column at a time under a bar of
// columns; an iPad, or any page wide enough, shows them side by side and
// cards drag between them. The Mac moves cards as their chats work and
// stop; this page only shows that and sends the person's edits.

import SwiftUI

struct BoardsView: View {
    @AppEnvironment private var app
    /// The board open, per paired computer.
    @AppStorage(MacScope.active("boards.open")) private var openID = ""
    @AppStorage("boards.column") private var column = BoardColumn.todo
    @State private var width: CGFloat = 0
    @State private var adding = false
    @State private var creatingBoard = false
    @State private var editingBoard = false
    @State private var detail: CardRef?
    @State private var pendingChat: String?
    @State private var moving: BoardCard?
    @State private var deleting: BoardCard?
    @State private var problem: Problem?

    /// Columns side by side from this width up.
    static let wideWidth: CGFloat = 640

    private var store: BoardStore { app.boards }
    private var wide: Bool { width >= Self.wideWidth }
    /// The board shown: the one chosen while it exists, else the first.
    private var shownID: String? {
        store.boards.contains { $0.id == openID } ? openID : store.boards.first?.id
    }

    /// In three steps: as one chain Xcode 26 gives up type-checking it.
    var body: some View {
        alerts(sheets(content))
    }

    private var content: some View {
        let board = store.board
        return Group {
            if wide {
                VStack(spacing: 0) {
                    ForEach(board?.syncErrors ?? [], id: \.self) { BoardIssuesErrorLine(message: $0).padding(.horizontal, Theme.Spacing.gutter) }
                    BoardColumnsView(store: store, open: open, menu: { cardMenu($0) }, add: { adding = true }, move: move)
                }
            } else {
                compact
            }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        .background(Theme.Surface.background.ignoresSafeArea())
        .overlay { emptyState }
        .animation(Motion.snappy, value: store.cards)
        .routeTitle(board?.name ?? String(localized: "Boards"), menuShown: !store.boards.isEmpty) { switcher }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu("More", systemImage: "ellipsis") {
                    Button("Board Settings", systemImage: "slider.horizontal.3") { editingBoard = true }
                        .disabled(board == nil)
                    // Sync from Agents (X: @Orz_C)
                    Button("Sync from Agents", systemImage: "arrow.triangle.2.circlepath") { gather() }
                        .disabled(board == nil)
                    Button("New Board", systemImage: "plus.rectangle.on.rectangle") { creatingBoard = true }
                }
            }
            ToolbarItem(placement: .topBarTrailing) {
                Button("Add Card", systemImage: "plus") { adding = true }
                    .disabled(board == nil)
            }
        }
        .task(id: "\(app.connectionGeneration)|\(store.computer ?? "")") {
            await store.refreshList(api: app.boardsAPI)
            await store.open(shownID, api: app.boardsAPI)
            // Another paired computer's `board_changed` reaches only its own
            // link, which carries no chat events here: it is asked now and then.
            guard let computer = store.computer else { return }
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(15))
                guard !Task.isCancelled else { return }
                store.changed(boardId: nil, api: app.boardsAPI, computer: computer)
            }
        }
        .onChange(of: shownID) { _, id in Task { await store.open(id, api: app.boardsAPI) } }
    }

    private func sheets(_ page: some View) -> some View {
        let board = store.board
        return page
        .sheet(isPresented: $adding) {
            if let board { BoardCardSheet(board: board) { if !wide { column = .todo } } }
        }
        .sheet(isPresented: $creatingBoard) {
            BoardSettingsSheet(board: nil) { openID = $0 }
        }
        .sheet(isPresented: $editingBoard) {
            if let board { BoardSettingsSheet(board: board) { _ in } }
        }
        .sheet(item: $detail, onDismiss: {
            // The card's chat opens once its sheet is gone, over this page.
            if let pane = pendingChat { pendingChat = nil; openChat(pane) }
        }) { ref in BoardCardDetail(cardID: ref.id) { pendingChat = $0 } }
    }

    private func alerts(_ page: some View) -> some View {
        page
        .confirmationDialog("Move to", isPresented: Binding { moving != nil } set: { if !$0 { moving = nil } }, titleVisibility: .visible, presenting: moving) { card in
            ForEach(BoardColumn.allCases.filter { $0 != card.column }) { c in
                Button(c.title) { move(card.id, c, nil) }
            }
        }
        .alert("Delete this card?", isPresented: Binding { deleting != nil } set: { if !$0 { deleting = nil } }, presenting: deleting) { card in
            Button("Delete", role: .destructive) { delete(card) }
            Button("Cancel", role: .cancel) {}
        } message: { card in
            Text(card.chat == nil ? String(localized: "“\(card.title)” is removed from the board.") : String(localized: "“\(card.title)” is removed from the board. Its chat stays open."))
        }
        .alert(problem?.title ?? "", isPresented: Binding { problem != nil } set: { if !$0 { problem = nil } }, presenting: problem) { _ in
            Button("OK", role: .cancel) {}
        } message: { p in
            Text(p.message)
        }
    }

    // MARK: Phone

    private var compact: some View {
        let cards = store.cards(in: column)
        return List {
            ForEach(cards) { card in
                Button { open(card) } label: { BoardCardRow(card: card) }
                    .buttonStyle(.pressableRow)
                    .listRowBackground(Theme.Surface.card)
                    .swipeActions(edge: .leading, allowsFullSwipe: true) { forwardSwipe(card) }
                    .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                        Button("Delete", systemImage: "trash", role: .destructive) { deleting = card }
                        Button("Move", systemImage: "arrow.right.square") { moving = card }
                            .tint(Theme.Swipe.neutral)
                    }
                    .contextMenu { cardMenu(card) }
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        // The list only. On the columns it reached the sideways scroll
        // view, and on an iPhone at a regular width (an opened-out Duo)
        // the columns were then drawn a bar's height below where they take
        // touches: the + and every card did nothing (2026-11-25).
        .refreshable { await reload() }
        .overlay {
            if store.board != nil, store.loadError == nil, cards.isEmpty, !store.cards.isEmpty || store.board?.counts[column] == 0 {
                ContentUnavailableView {
                    Label(String(localized: "Nothing in \(column.title)"), systemImage: column.systemImage)
                } actions: {
                    if column == .todo { Button("Add Card") { adding = true }.buttonStyle(.bordered) }
                }
            }
        }
        .topBand {
            if let board = store.board {
                VStack(spacing: 0) {
                    BoardColumnBar(store: store, selected: $column)
                        .padding(.vertical, 6)
                    ForEach(board.syncErrors, id: \.self) { e in
                        BoardIssuesErrorLine(message: e)
                            .padding(.horizontal, Theme.Spacing.gutter)
                            .padding(.bottom, 6)
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func forwardSwipe(_ card: BoardCard) -> some View {
        switch card.column {
        case .todo:
            Button("Start", systemImage: "play.fill") { run(card) }.tint(Theme.Swipe.neutral)
        case .review:
            Button("Accept", systemImage: "checkmark") { move(card.id, .done, nil) }.tint(Theme.Swipe.done)
        case .doing, .done:
            EmptyView()
        }
    }

    // MARK: Shared

    @ViewBuilder
    private func cardMenu(_ card: BoardCard) -> some View {
        if let chat = card.chat, card.chatState != .closed {
            Button("Open Chat", systemImage: "bubble.left.and.text.bubble.right") { openChat(chat.paneId) }
        }
        if card.column == .todo {
            Button("Start", systemImage: "play") { run(card) }
        }
        if card.column == .review {
            Button("Accept", systemImage: "checkmark.circle") { move(card.id, .done, nil) }
        }
        Menu("Move to", systemImage: "arrow.right.square") {
            ForEach(BoardColumn.allCases.filter { $0 != card.column }) { c in
                Button(c.title) { move(card.id, c, nil) }
            }
        }
        // Board issue sync (X: @JonahFu)
        if let issue = card.issue, let url = issue.url {
            Link(destination: url) { Label(String(localized: "Open Issue \(issue.tag)"), systemImage: "arrow.up.right.square") }
        } else if card.issue == nil, store.board?.issueRemote != nil {
            Button("Create Issue", systemImage: "plus.circle") { createIssue(card) }
        }
        // Board project sync (X: @JonahFu)
        if store.board?.canAddToProject(card) == true {
            Button("Add to Project", systemImage: "rectangle.stack.badge.plus") { addToProject(card) }
        }
        Divider()
        Button("Delete", systemImage: "trash", role: .destructive) { deleting = card }
    }

    @ViewBuilder
    private var switcher: some View {
        Picker("Board", selection: Binding { shownID ?? "" } set: { openID = $0 }) {
            ForEach(store.boards) { b in
                if b.counts.needsYou > 0 {
                    Label(b.name, systemImage: "exclamationmark.circle").tag(b.id)
                } else {
                    Text(b.name).tag(b.id)
                }
            }
        }
        Divider()
        Button("New Board", systemImage: "plus") { creatingBoard = true }
    }

    @ViewBuilder
    private var emptyState: some View {
        if store.available == false {
            ContentUnavailableView("Boards need a newer Biny", systemImage: "rectangle.split.3x1",
                                   description: Text("Update Biny on your computer to use boards."))
        } else if store.listLoaded, store.boards.isEmpty {
            ContentUnavailableView {
                Label("No boards", systemImage: "rectangle.split.3x1")
            } description: {
                Text("Write coding tasks as cards; each one runs in its own chat.")
            } actions: {
                Button("New Board") { creatingBoard = true }.buttonStyle(.borderedProminent).foregroundStyle(Theme.Palette.primaryForeground)
            }
        } else if let error = store.loadError, store.cards.isEmpty {
            ContentUnavailableView {
                Label("Couldn't load the board", systemImage: "exclamationmark.triangle")
            } description: {
                Text(error)
            } actions: {
                Button("Retry") { Task { await store.open(shownID, api: app.boardsAPI) } }.buttonStyle(.bordered)
            }
        } else if store.board == nil || (!store.listLoaded && store.cards.isEmpty) {
            ProgressView()
        }
    }

    // MARK: Actions

    private func reload() async {
        await store.refreshList(api: app.boardsAPI)
        // Board issue sync (X: @JonahFu): new issues come in on a pull.
        await store.syncIssues(shownID, api: app.boardsAPI)
        // Board project sync (X: @JonahFu): and the project's moves.
        await store.syncProject(shownID, api: app.boardsAPI)
        await store.open(shownID, api: app.boardsAPI)
    }

    // Sync from Agents (X: @Orz_C)
    /// Every agent chat no card holds comes onto the board shown.
    private func gather() {
        guard let id = shownID else { return }
        Haptics.impact(.light)
        Task {
            do {
                if let why = try await store.gather(id, api: app.boardsAPI) {
                    Haptics.notify(.error)
                    problem = Problem(title: String(localized: "Couldn't sync from agents"), message: why)
                } else {
                    Haptics.notify(.success)
                }
            } catch {
                Haptics.notify(.error)
                problem = Problem(title: String(localized: "Couldn't sync from agents"), message: error.localizedDescription)
            }
        }
    }

    private func createIssue(_ card: BoardCard) {
        Haptics.impact(.light)
        Task {
            do {
                try await store.createIssue(card.id, api: app.boardsAPI)
                Haptics.notify(.success)
            } catch {
                Haptics.notify(.error)
                problem = Problem(title: String(localized: "Couldn't create the issue"), message: error.localizedDescription)
            }
        }
    }

    private func addToProject(_ card: BoardCard) {
        Haptics.impact(.light)
        Task {
            do {
                try await store.addToProject(card.id, api: app.boardsAPI)
                Haptics.notify(.success)
            } catch {
                Haptics.notify(.error)
                problem = Problem(title: String(localized: "Couldn't add to the project"), message: error.localizedDescription)
            }
        }
    }

    private func open(_ card: BoardCard) {
        Haptics.selection()
        detail = CardRef(id: card.id)
    }

    private func openChat(_ pane: String) {
        app.requestedPush = true
        // The chat is on the boards' own computer.
        app.requestedThreadId = AgentRoute.pane(HerdrScope.scoped(pane, store.computer))
    }

    private func move(_ id: String, _ to: BoardColumn, _ index: Int?) {
        Haptics.impact(.light)
        Task {
            do {
                if let why = try await store.move(id, to: to, index: index, api: app.boardsAPI) {
                    Haptics.notify(.error)
                    problem = Problem(title: String(localized: "Couldn't start the card"), message: why)
                }
            } catch {
                Haptics.notify(.error)
                problem = Problem(title: String(localized: "Couldn't move the card"), message: error.localizedDescription)
            }
        }
    }

    private func run(_ card: BoardCard) {
        Haptics.impact(.light)
        Task {
            do {
                if let why = try await store.run(card.id, api: app.boardsAPI) {
                    Haptics.notify(.error)
                    problem = Problem(title: String(localized: "Couldn't start the card"), message: why)
                }
            } catch {
                Haptics.notify(.error)
                problem = Problem(title: String(localized: "Couldn't start the card"), message: error.localizedDescription)
            }
        }
    }

    private func delete(_ card: BoardCard) {
        Task {
            do {
                try await store.deleteCard(card.id, api: app.boardsAPI)
            } catch {
                problem = Problem(title: String(localized: "Couldn't delete the card"), message: error.localizedDescription)
            }
        }
    }
}

struct CardRef: Identifiable, Hashable {
    let id: String
}

private struct Problem: Identifiable {
    let title: String
    let message: String
    var id: String { title + message }
}


// MARK: - Column bar (phone)

/// The four columns as the agents page's workspace chips: glass, the one
/// shown tinted, each with how many cards it holds.
struct BoardColumnBar: View {
    let store: BoardStore
    @Binding var selected: BoardColumn

    var body: some View {
        // Four chips are wider than a phone: the chosen one scrolls into view.
        ScrollViewReader { reader in
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(BoardColumn.allCases) { c in chip(c).id(c) }
                }
                .padding(.horizontal, Theme.Spacing.gutter)
                .padding(.vertical, 2)
            }
            .noScrollEdges()
            .scrollClipDisabled()
            .onAppear { reader.scrollTo(selected) }
            .onChange(of: selected) { _, c in
                withAnimation(Motion.snappy) { reader.scrollTo(c) }
            }
        }
    }

    private func chip(_ c: BoardColumn) -> some View {
        let on = selected == c
        let cards = store.cards(in: c)
        let count = store.cards.isEmpty ? (store.board?.counts[c] ?? 0) : cards.count
        let waiting = cards.contains { $0.needsYou }
        return Button {
            Haptics.selection()
            selected = c
        } label: {
            HStack(spacing: 6) {
                if waiting { AgentStatusDot(status: .blocked) }
                Text(c.title).lineLimit(1)
                Text("\(count)")
                    .monospacedDigit()
                    .foregroundStyle(on ? Theme.Surface.background.opacity(0.7) : Theme.Text.secondary)
                    .contentTransition(.numericText())
            }
            .font(.subheadline.weight(on ? .semibold : .regular))
            .foregroundStyle(on ? Theme.Surface.background : Theme.Text.primary)
            .padding(.horizontal, 14)
            .padding(.vertical, 7)
            .floatingChrome(Capsule(), tint: on ? Theme.Text.primary : nil, interactive: false)
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .animation(Motion.snappy, value: count)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

// MARK: - Columns side by side (iPad)

private struct BoardColumnsView<CardMenu: View>: View {
    let store: BoardStore
    let open: (BoardCard) -> Void
    @ViewBuilder let menu: (BoardCard) -> CardMenu
    let add: () -> Void
    let move: (String, BoardColumn, Int?) -> Void
    @State private var target: BoardColumn?
    @State private var width: CGFloat = 0

    private static var spacing: CGFloat { 12 }
    private static var minColumn: CGFloat { 240 }

    var body: some View {
        let pad = Theme.Spacing.gutter
        let fit = (width - pad * 2 - Self.spacing * 3) / 4
        let column = max(Self.minColumn, fit)
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(alignment: .top, spacing: Self.spacing) {
                ForEach(BoardColumn.allCases) { c in
                    stack(c).frame(width: column)
                }
            }
            .padding(.horizontal, pad)
            .padding(.top, 8)
            .frame(maxHeight: .infinity, alignment: .top)
        }
        .scrollDisabled(fit >= Self.minColumn)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
    }

    private func stack(_ c: BoardColumn) -> some View {
        let cards = store.cards(in: c)
        return VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 6) {
                Text(c.title).font(.headline).foregroundStyle(Theme.Text.primary)
                Text("\(cards.count)")
                    .font(.subheadline.monospacedDigit())
                    .foregroundStyle(Theme.Text.secondary)
                    .contentTransition(.numericText())
                Spacer(minLength: 0)
                if c == .todo {
                    Button("Add Card", systemImage: "plus", action: add)
                        .labelStyle(.iconOnly)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Theme.Text.secondary)
                }
            }
            .padding(.horizontal, 6)
            .frame(height: 28)
            ScrollView(.vertical, showsIndicators: false) {
                LazyVStack(spacing: 8) {
                    ForEach(cards) { card in
                        tile(card, in: c, others: cards.filter { $0.id != card.id })
                    }
                }
                .padding(.bottom, 40)
                .frame(maxWidth: .infinity, minHeight: 120, alignment: .top)
            }
            .scrollDisabled(false)
            .scrollClipDisabled()
        }
        .padding(6)
        .frame(maxHeight: .infinity, alignment: .top)
        .background {
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .fill(Theme.Text.primary.opacity(target == c ? 0.06 : 0))
                .animation(.timingCurve(0.25, 0.1, 0.25, 1, duration: 0.15), value: target)
        }
        // Dropped on the column (not on a card): to its bottom.
        .dropDestination(for: String.self) { ids, _ in
            guard let id = ids.first else { return false }
            move(id, c, nil)
            return true
        } isTargeted: { on in
            if on { target = c } else if target == c { target = nil }
        }
    }

    private func tile(_ card: BoardCard, in c: BoardColumn, others: [BoardCard]) -> some View {
        Button { open(card) } label: {
            BoardCardRow(card: card)
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Theme.Surface.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                .contentShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        }
        .buttonStyle(.pressableRow)
        .contextMenu { menu(card) }
        .draggable(card.id) {
            BoardCardRow(card: card)
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .frame(width: 240, alignment: .leading)
                .background(Theme.Surface.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        }
        // Dropped on a card: into its place, the card moving down.
        .dropDestination(for: String.self) { ids, _ in
            guard let id = ids.first, id != card.id else { return false }
            let rest = store.cards(in: c).filter { $0.id != id }
            move(id, c, rest.firstIndex { $0.id == card.id })
            return true
        }
    }
}

// MARK: - Card row

/// A card: its title, what its chat is doing, and a badge when the chat
/// waits on you.
struct BoardCardRow: View {
    let card: BoardCard

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(card.title.isEmpty ? String(localized: "Untitled") : card.title)
                    .font(.body)
                    .foregroundStyle(card.column == .done ? Theme.Text.secondary : Theme.Text.primary)
                    .lineLimit(3)
                    .multilineTextAlignment(.leading)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if let issue = card.issue {
                    // Board issue sync (X: @JonahFu)
                    Text(verbatim: issue.tag)
                        .font(.footnote.monospacedDigit())
                        .foregroundStyle(Theme.Text.tertiary)
                        .strikethrough(issue.closed, color: Theme.Text.tertiary)
                        .fixedSize()
                }
                if !card.attachments.isEmpty {
                    HStack(spacing: 2) {
                        Image(systemName: "paperclip")
                        Text(card.attachments.count, format: .number)
                    }
                    .font(.footnote)
                    .foregroundStyle(Theme.Text.tertiary)
                    .fixedSize()
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(Text("\(card.attachments.count) files"))
                }
                if card.needsYou { NeedsYouBadge() }
            }
            if let error = card.error {
                // Not a Label: a list row gives a Label's icon a wide column.
                HStack(alignment: .firstTextBaseline, spacing: 5) {
                    Image(systemName: "exclamationmark.triangle.fill").imageScale(.small)
                    Text(error)
                }
                .font(.footnote)
                .foregroundStyle(Theme.Text.destructive)
                .lineLimit(2)
                .multilineTextAlignment(.leading)
            }
            BoardChatLine(card: card)
            if card.column == .review, let reply = card.lastReply {
                Text(verbatim: BoardText.plain(reply))
                    .font(.footnote)
                    .foregroundStyle(Theme.Text.secondary)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)
            }
        }
        .padding(.vertical, 2)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

/// Why the board's issues couldn't sync (the CLI missing or logged out):
/// one quiet line above the cards (Board issue sync, X: @JonahFu).
struct BoardIssuesErrorLine: View {
    let message: String

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 5) {
            Image(systemName: "exclamationmark.circle").imageScale(.small)
            Text(message)
                .textSelection(.enabled)
        }
        .font(.footnote)
        .foregroundStyle(Theme.Text.secondary)
        .lineLimit(2)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// What a card's chat is doing, and its turn's title: one quiet line.
/// Nothing for a card no chat has been opened for.
struct BoardChatLine: View {
    let card: BoardCard
    /// The turn's title in place of "Working" (a page showing it apart says false).
    var detailed = true
    var font: Font = .footnote

    var body: some View {
        let state = card.chatState
        if state != .none, let label = state.label {
            HStack(spacing: 6) {
                indicator(state)
                Text(detail(state) ?? label)
                    .lineLimit(1)
            }
            .font(font)
            .foregroundStyle(Theme.Text.secondary)
        }
    }

    /// The turn's title says more than "Working"; the state says it for a stop.
    private func detail(_ state: BoardChatState) -> String? {
        detailed && state == .working ? card.chat?.title : nil
    }

    @ViewBuilder
    private func indicator(_ state: BoardChatState) -> some View {
        switch state {
        case .working: AgentWorkingIndicator(size: 12)
        case .waiting: AgentStatusDot(status: .blocked)
        case .stopped: AgentStatusDot(status: .done)
        case .closed: Image(systemName: "xmark.circle").font(.caption)
        case .none: EmptyView()
        }
    }
}

/// The card's chat waits on you: said loudly, it is the one thing to do.
struct NeedsYouBadge: View {
    var body: some View {
        Text("Needs You")
            .font(.caption.weight(.semibold))
            .foregroundStyle(.white)
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background(Theme.Status.waiting, in: Capsule())
            .fixedSize()
    }
}
