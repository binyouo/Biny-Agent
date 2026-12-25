// What a chat shows of its lead links (docs/lead.md, Clients): the strip
// over the composer of a chat that leads threads, the sheet it opens (the
// goal, Lead mode, a card per thread), and the one-line banners at the top
// of a conversation that is led or was handed off. Monochrome: the accent
// only for what waits on the person.

import SwiftUI

/// A thread's state: a dot (breathing while it works), a check once done,
/// a fainter one once its work is in.
struct LeadDot: View {
    let state: LeadState
    var size: CGFloat = 6.5
    var phase: Double = 0
    /// Visual effects off (or Reduce Motion): no breathing.
    @PlainEffects private var plain

    var body: some View {
        ZStack {
            switch state {
            case .done, .settled:
                Image(systemName: "checkmark")
                    .font(.system(size: size + 1.5, weight: .bold))
                    .foregroundStyle(Self.color(state))
            case .error:
                Circle().strokeBorder(Theme.Text.primary, lineWidth: 1.5).frame(width: size + 1, height: size + 1)
            default:
                if state == .working && !plain {
                    HaloPulse(color: Theme.Text.primary, size: size, phase: phase)
                }
                Circle().fill(Self.color(state)).frame(width: size, height: size)
            }
        }
        .frame(width: size + 6, height: size + 6)
        .accessibilityHidden(true)
    }

    static func color(_ s: LeadState) -> Color {
        switch s {
        case .working: Theme.Text.primary
        case .needsYou: Theme.accent
        case .starting, .done, .review: Theme.Text.secondary
        case .merging: PRBadge.merged
        case .stopped, .missing, .settled: Theme.Text.secondary.opacity(0.35)
        default: Theme.Text.secondary.opacity(0.55)
        }
    }
}

/// An agent's mark: Biny's sparkle, or the coding agent's own.
struct LeadAgentMark: View {
    let agent: String
    var size: CGFloat = 13

    var body: some View {
        Group {
            if let kind = AgentKind(rawValue: agent) {
                Image(kind.image).resizable().scaledToFit()
            } else {
                Image(systemName: agent == "biny" ? "sparkle" : "terminal")
                    .resizable().scaledToFit()
                    .fontWeight(.medium)
                    .padding(size * 0.06)
            }
        }
        .foregroundStyle(Theme.Text.primary)
        .frame(width: size, height: size)
        .accessibilityLabel(Lead.agentTitle(agent))
    }
}

// MARK: - Strip

struct LeadStrip: View {
    let links: LeadLinks
    let open: () -> Void
    @AppStorage(LeadThreadSort.defaultsKey) private var sort = LeadThreadSort.default

    var body: some View {
        let shown = links.shown(sortedBy: sort)
        let waits = Lead.waits(links)
        HStack(spacing: 8) {
            HStack(spacing: -1) {
                ForEach(Array(shown.prefix(8).enumerated()), id: \.element.ref) { i, c in
                    LeadDot(state: c.stands, size: 6, phase: Double(i) * 0.17)
                }
                if shown.count > 8 {
                    Text("+\(shown.count - 8)")
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(Theme.Text.secondary)
                        .padding(.leading, 2)
                }
            }
            .fixedSize()
            if shown.isEmpty {
                // Lead mode on, no thread started yet.
                Image(systemName: "point.3.connected.trianglepath.dotted")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.Text.secondary)
            }
            Text(shown.isEmpty ? String(localized: "lead.mode", defaultValue: "Lead mode") : Lead.threads(shown.count))
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Theme.Text.primary)
                .lineLimit(1)
                .contentTransition(.numericText())
            if let waits {
                Text("· " + waits.words)
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(waits.onPerson ? Theme.accent : Theme.Text.secondary)
                    .lineLimit(1)
                    .transition(.opacity)
            }
            Spacer(minLength: 0)
            Image(systemName: "chevron.up")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(Theme.Text.tertiary)
        }
        .padding(.leading, 12)
        .padding(.trailing, 14)
        .frame(height: 38)
        .floatingChrome(Capsule(), interactive: false)
        // The dots animate every frame; inside a Button's label that churn
        // can cancel the press (SubagentPill), so the tap is the strip's own.
        .contentShape(Capsule())
        .onTapGesture {
            Haptics.selection()
            open()
        }
        .animation(Lead.enter, value: waits?.words)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(shown.isEmpty ? String(localized: "lead.mode", defaultValue: "Lead mode") : Lead.summary(links))
        .accessibilityAddTraits(.isButton)
        .accessibilityHint(String(localized: "lead.open", defaultValue: "Show the threads"))
        .accessibilityAction { open() }
        .accessibilityIdentifier("leadStrip")
    }
}

// MARK: - Banners

/// `Led by …`, `Continued from …`, `Continued in …`: one muted line each,
/// at the top of the conversation.
struct LeadBanners: View {
    let links: LeadLinks
    let open: (LeadOpen) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let lead = links.ledBy {
                line(Lead.ledBy(lead), symbol: "arrow.up.left") { open(lead.open) }
            }
            if let from = links.handoffFrom {
                line(Lead.continuedFrom(from), symbol: "arrow.turn.left.up") { open(from.open) }
            }
            if let to = links.latestHandoff {
                line(Lead.continuedIn(to), symbol: "arrow.turn.right.down") { open(to.open) }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, Theme.Spacing.gutter)
    }

    private func line(_ text: String, symbol: String, action: @escaping () -> Void) -> some View {
        Button {
            Haptics.selection()
            action()
        } label: {
            HStack(spacing: 6) {
                Image(systemName: symbol)
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(Theme.Text.tertiary)
                Text(text)
                    .font(.footnote)
                    .foregroundStyle(Theme.Text.secondary)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }
            .padding(.horizontal, 12)
            .frame(height: 30)
            .floatingChrome(Capsule(), interactive: false)
            .contentShape(Capsule())
        }
        .buttonStyle(.pressable)
        .accessibilityIdentifier("leadBanner")
    }
}

// MARK: - Sheet

struct LeadSheet: View {
    let model: LeadModel
    /// Lead mode: Biny chats and herdr chats.
    let allowsLeadMode: Bool
    /// Opens a thread's chat; the sheet goes first.
    let open: (LeadChild) -> Void
    /// The thread open over the list, by its ref.
    @State private var path: [String]
    @Environment(\.dismiss) private var dismiss
    @AppStorage(LeadThreadSort.defaultsKey) private var sort = LeadThreadSort.default
    @State private var goal = ""
    @State private var goalLoaded = false
    @FocusState private var goalFocused: Bool
    @State private var archivedShown = false
    /// Lead mode as last switched here, until the server agrees.
    @State private var modeOverride: Bool?

    init(model: LeadModel, allowsLeadMode: Bool, thread: String? = nil, open: @escaping (LeadChild) -> Void) {
        self.model = model
        self.allowsLeadMode = allowsLeadMode
        self.open = open
        _path = State(initialValue: thread.map { [$0] } ?? [])
    }

    var body: some View {
        NavigationStack(path: $path) {
            List {
                goalSection
                if allowsLeadMode, model.links?.lead != nil || modeOverride != nil {
                    Section {
                        Toggle(String(localized: "lead.mode", defaultValue: "Lead mode"), isOn: modeBinding)
                            .toggleStyle(.binySwitch)
                            .listRowBackground(Theme.Surface.background)
                    }
                }
                if let links = model.links, !links.children.isEmpty {
                    let shown = links.shown(sortedBy: sort)
                    let archived = links.archived(sortedBy: sort)
                    Section {
                        ForEach(shown) { c in card(c) }
                    } header: {
                        HStack(spacing: 8) {
                            Text(shown.isEmpty
                                 ? String(localized: "lead.threadsHeader", defaultValue: "Threads")
                                 : Lead.threads(shown.count))
                                .font(.footnote.weight(.semibold))
                                .foregroundStyle(Theme.Text.secondary)
                                .lineLimit(1)
                            Spacer(minLength: 8)
                            sortMenu
                        }
                        .textCase(nil)
                    }
                    if !archived.isEmpty {
                        Section {
                            Button {
                                Haptics.selection()
                                withAnimation(Lead.enter) { archivedShown.toggle() }
                            } label: {
                                HStack(spacing: 6) {
                                    Text(String(localized: "lead.archived", defaultValue: "Archived (\(archived.count))"))
                                        .font(.footnote.weight(.semibold))
                                        .foregroundStyle(Theme.Text.secondary)
                                    Image(systemName: "chevron.right")
                                        .font(.caption2.weight(.semibold))
                                        .foregroundStyle(Theme.Text.tertiary)
                                        .rotationEffect(.degrees(archivedShown ? 90 : 0))
                                    Spacer(minLength: 0)
                                }
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .listRowBackground(Theme.Surface.background)
                            .listRowSeparator(.hidden, edges: .top)
                            if archivedShown {
                                ForEach(archived) { c in card(c).opacity(0.6) }
                            }
                        }
                    }
                }
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .background(Theme.Surface.background)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    Text(Lead.untitled(model.links?.lead?.title ?? ""))
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Theme.Text.primary)
                        .lineLimit(1)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(String(localized: "Done")) { saveGoal(); dismiss() }
                }
            }
            .alert(String(localized: "lead.failed", defaultValue: "Couldn't change the lead"),
                   isPresented: Binding(get: { model.error != nil }, set: { if !$0 { model.error = nil } })) {
                Button(String(localized: "OK"), role: .cancel) { model.error = nil }
            } message: {
                Text(model.error ?? "")
            }
            .navigationDestination(for: String.self) { ref in
                LeadDetailPage(model: model, ref: ref, open: open) { path.removeAll() }
            }
        }
        .onAppear { loadGoal() }
        .onChange(of: model.links?.lead?.goal) { _, _ in if !goalFocused { loadGoal(force: true) } }
        .onChange(of: goalFocused) { _, focused in if !focused { saveGoal() } }
        .onDisappear { saveGoal() }
        .onChange(of: model.links?.lead?.active) { _, _ in modeOverride = nil }
    }

    private var sortMenu: some View {
        Menu {
            Picker(String(localized: "lead.sort", defaultValue: "Sort"), selection: sortBinding) {
                ForEach(LeadThreadSort.allCases) { mode in
                    Label(mode.title, systemImage: mode.symbol).tag(mode)
                }
            }
        } label: {
            HStack(spacing: 5) {
                Image(systemName: "arrow.up.arrow.down")
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(Theme.Text.secondary)
                Text(sort.title)
                    .font(.caption.weight(.medium))
                    .foregroundStyle(Theme.Text.primary)
                    .lineLimit(1)
            }
            .padding(.horizontal, 10)
            .frame(height: 26)
            .background(Theme.Palette.muted, in: Capsule())
            .overlay(Capsule().strokeBorder(Theme.Palette.border, lineWidth: 0.5))
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .tint(Theme.Text.primary)
        .fixedSize()
        .accessibilityLabel(String(localized: "lead.sort", defaultValue: "Sort"))
        .accessibilityValue(sort.title)
        .accessibilityIdentifier("leadSortMenu")
    }

    private var sortBinding: Binding<LeadThreadSort> {
        Binding(get: { sort }, set: { next in
            guard next != sort else { return }
            Haptics.selection()
            withAnimation(Lead.enter) { sort = next }
        })
    }

    private var goalSection: some View {
        Section {
            TextField(String(localized: "lead.goalPlaceholder", defaultValue: "What should the threads get done?"),
                      text: $goal, axis: .vertical)
                .font(.body)
                .lineLimit(1...8)
                .focused($goalFocused)
                .listRowBackground(Theme.Surface.background)
        } header: {
            Text(String(localized: "lead.goal", defaultValue: "Goal"))
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Theme.Text.secondary)
                .textCase(nil)
        }
    }

    private var modeBinding: Binding<Bool> {
        Binding(get: { modeOverride ?? model.links?.lead?.active ?? false }, set: { on in
            Haptics.selection()
            modeOverride = on
            Task {
                if await !model.setLeadMode(on) { modeOverride = nil }
            }
        })
    }

    private func loadGoal(force: Bool = false) {
        guard force || !goalLoaded, let lead = model.links?.lead else { return }
        goal = lead.goal
        goalLoaded = true
    }

    private func saveGoal() {
        let trimmed = goal.trimmingCharacters(in: .whitespacesAndNewlines)
        guard goalLoaded, let lead = model.links?.lead, trimmed != lead.goal.trimmingCharacters(in: .whitespacesAndNewlines) else { return }
        Task { await model.setGoal(trimmed) }
    }

    private func card(_ c: LeadChild) -> some View {
        Button {
            Haptics.selection()
            if model.noDetail { open(c) } else { path.append(c.ref) }
        } label: {
            LeadCard(child: c, ask: model.ask(of: c))
        }
        .buttonStyle(.plain)
        .listRowBackground(Theme.Surface.background)
        .listRowInsets(EdgeInsets(top: 12, leading: 20, bottom: 12, trailing: 20))
        .swipeActions(edge: .trailing) {
            Button {
                Task { await model.archive(c, !c.archived) }
            } label: {
                c.archived
                    ? Label(String(localized: "lead.unarchive", defaultValue: "Unarchive"), systemImage: "tray.and.arrow.up")
                    : Label(String(localized: "Archive"), systemImage: "archivebox")
            }
            .tint(Theme.Text.secondary)
        }
        .contextMenu {
            Button { open(c) } label: { Label(String(localized: "Open"), systemImage: "arrow.up.right") }
            Button { Task { await model.archive(c, !c.archived) } } label: {
                c.archived
                    ? Label(String(localized: "lead.unarchive", defaultValue: "Unarchive"), systemImage: "tray.and.arrow.up")
                    : Label(String(localized: "Archive"), systemImage: "archivebox")
            }
        }
    }
}

/// A thread: its agent and title; `agent · computer · state · 3m` and its
/// pull request; why it waits, else its last reply, in two lines.
struct LeadCard: View {
    let child: LeadChild
    var ask: LeadAsk?

    var body: some View {
        let why = ask?.line ?? (child.ciFailed ? Lead.ciFailed : nil)
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            LeadAgentMark(agent: child.agent, size: 14)
                .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + 4 }
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(Lead.untitled(child.title))
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Theme.Text.primary)
                        .lineLimit(1)
                    Spacer(minLength: 0)
                    LeadDot(state: child.stands, size: 6)
                        .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + 4 }
                }
                HStack(spacing: 6) {
                    LeadMeta(child: child)
                    if let pr = child.pr { PRBadge(pr: pr).fixedSize() }
                }
                if let line = why ?? child.lastReply {
                    Text(line)
                        .font(.footnote)
                        .foregroundStyle(why == nil ? Theme.Text.tertiary : Theme.Text.primary.opacity(0.82))
                        .lineLimit(2)
                        .padding(.top, 1)
                }
            }
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

// MARK: - Hosting

extension View {
    /// A chat's lead links: polled while it is on screen, the banners at its
    /// top, and the sheet the strip opens (`sheetShown`). The strip itself
    /// sits with the composer, where each chat puts it.
    func leadLinks(_ model: LeadModel, context: LeadContext?, allowsLeadMode: Bool, sheetShown: Binding<Bool>) -> some View {
        modifier(LeadLinksHost(model: model, context: context, allowsLeadMode: allowsLeadMode, sheetShown: sheetShown))
    }
}

private struct LeadLinksHost: ViewModifier {
    @AppEnvironment private var app
    let model: LeadModel
    let context: LeadContext?
    let allowsLeadMode: Bool
    @Binding var sheetShown: Bool
    @State private var picked: LeadChild?
    @State private var openError: String?

    func body(content: Content) -> some View {
        content
            // A bar, not an overlay: the conversation starts below the
            // lines and blurs out under them, as under the header.
            .topBand {
                if let links = model.links, context != nil,
                   links.ledBy != nil || links.handoffFrom != nil || !links.handoffTo.isEmpty {
                    LeadBanners(links: links, open: go)
                        .readableColumn()
                        .padding(.top, 6)
                        .padding(.bottom, 4)
                        .transition(.opacity)
                }
            }
            .animation(Lead.enter, value: model.links?.ledBy?.ref)
            .task(id: taskKey) {
                guard let context, let backend = app.backend(on: context.scope) else { return }
                await model.run(backend, ref: context.ref)
            }
            .sheet(isPresented: $sheetShown, onDismiss: {
                guard let c = picked else { return }
                picked = nil
                go(c.open)
            }) {
                LeadSheet(model: model, allowsLeadMode: allowsLeadMode, thread: thread) { c in
                    picked = c
                    sheetShown = false
                }
                .presentationDetents([.large])
                .swarmFormSizing()
            }
            // Lead mode switched from a menu: the sheet has its own alert,
            // and without this one a failure there was silent.
            .alert(String(localized: "lead.failed", defaultValue: "Couldn't change the lead"),
                   isPresented: Binding(get: { model.error != nil && !sheetShown }, set: { if !$0 { model.error = nil } })) {
                Button(String(localized: "OK"), role: .cancel) { model.error = nil }
            } message: {
                Text(model.error ?? "")
            }
            .alert(String(localized: "lead.cantOpen", defaultValue: "Couldn't open it"),
                   isPresented: Binding(get: { openError != nil }, set: { if !$0 { openError = nil } })) {
                Button(String(localized: "OK"), role: .cancel) { openError = nil }
            } message: {
                Text(openError ?? "")
            }
            #if DEBUG
            .onChange(of: model.showsStrip) { _, shows in
                if shows, ["lead", "thread"].contains(DevLeadFixture.autoOpen) { sheetShown = true }
            }
            #endif
    }

    /// The thread the sheet opens on; the list without one.
    private var thread: String? {
        #if DEBUG
        if DevLeadFixture.autoOpen == "thread" { return model.links?.shown.first { $0.state == .needsYou }?.ref }
        #endif
        return nil
    }

    private var taskKey: String { "\(app.connectionGeneration)|\(context?.ref ?? "")|\(context?.scope ?? "")" }

    private func go(_ open: LeadOpen) {
        if let reason = Lead.open(open, context: context?.scope, app: app) { openError = reason }
    }
}
