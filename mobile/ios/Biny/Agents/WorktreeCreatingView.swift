import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// A step the computer took making a worktree, as its worktree_progress
/// said it: repo, fetch, base, dir, branch, then open (electron/herdr/worktree.ts);
/// a deferred chat adds agent (starting it) and send (its first message).
struct WorktreeStep: Equatable, Sendable {
    let step: String
    let detail: String

    /// The step as the page's log says it; nil for one this app doesn't know.
    var text: String? {
        let d = detail
        switch step {
        case "repo": return String(localized: "Checking repository \(d)")
        case "fetch": return String(localized: "Pulling the latest from \(d)")
        case "base": return String(localized: "Starting from \(d)")
        case "dir": return String(localized: "Creating folder \(d)")
        case "branch": return String(localized: "Checking out branch \(d)")
        case "open": return String(localized: "Opening the tab")
        case "agent": return String(localized: "Starting \(d)")
        case "send": return String(localized: "Sending message")
        default: return nil
        }
    }
}

/// A new worktree tab before its real herdr pane takes over. Chat-capable
/// agents open lazily (`lazy == true`) with a ready-to-type chat page and wait
/// to make the worktree, start the agent, and send the prompt until the first
/// message is sent; bare terminals start creating immediately (desktop:
/// hds_worktree.go, Android: AgentPendingTab.kt).
@MainActor @Observable
final class WorktreeCreation: Identifiable {
    struct LogLine: Identifiable, Equatable {
        let index: Int
        let step: WorktreeStep
        /// When it was reported: the step before it took until then.
        var at = Date()
        var id: Int { index }
    }

    struct Attachment: Identifiable {
        let id = UUID()
        var thumbnail: UIImage?
        var name: String?
        var isVideo = false
        var path: String?
    }

    static let maxAttachments = 6

    let id: String
    /// The workspace's name, for the page's title.
    let title: String
    /// Short name of the chat agent when known ("Claude", "Codex", …).
    let agentName: String?
    /// The branch it starts from; empty: the repository's default.
    let base: String
    /// True for chat-capable agents: wait for the first message before creating.
    let lazy: Bool
    /// The tab goes in a worktree of its own (the workspace's switch); a
    /// lazy chat without one is made in the workspace's folder.
    let inWorktree: Bool
    /// The agent it starts, when known.
    let agent: AgentKind?
    /// The model and level the agent starts on, picked before the first
    /// message; nil where the page offers none.
    let picker: AgentLaunchPicker?
    fileprivate(set) var worktree: Bool
    fileprivate(set) var busy = false
    fileprivate(set) var startedAt: Date?
    /// Why the last try failed, shown with Try Again.
    fileprivate(set) var error: String?
    /// Full wire prompt (quoted attachment paths + trimmed text) queued on a lazy page.
    fileprivate(set) var pendingPrompt: String?
    /// Display-only parts of the queued first message so thumbnails render instead of raw paths.
    fileprivate(set) var pendingText = ""
    fileprivate(set) var pendingImages: [UIImage] = []
    fileprivate(set) var pendingFileNames: [String] = []
    /// Live draft in the composer (the first prompt before submit, or follow-up text while preparing).
    var draft = ""
    /// Pending uploads attached in the lazy composer.
    var attachments: [Attachment] = []
    /// Last upload failure message shown above the lazy composer.
    var uploadError: String?
    /// Progress lines emitted during the current attempt, oldest first.
    fileprivate(set) var steps: [LogLine] = []
    fileprivate var attempt = 0
    /// Its page is on screen (it opens with it): the chat takes its place once made.
    var shown = true
    /// Makes the tab (true: in a worktree); when `prompt` is non-nil also starts the agent and sends it.
    /// Returns the scoped pane id and whether delivering the prompt failed (in which case follow-up draft is not written over it).
    fileprivate let make: (Bool, String?, @escaping @MainActor (WorktreeStep) -> Void) async throws -> (paneID: String, promptError: String?)?
    fileprivate let open: (String, String?) -> Void
    /// A failure after the page was left: told the way a failed start is.
    fileprivate let failedAway: (String) -> Void
    fileprivate let uploadData: ((Data, String, String?) async throws -> String)?
    fileprivate let uploadFile: ((URL, String, String) async throws -> String)?
    fileprivate let loadCommands: (() async -> [AgentCommand])?
    fileprivate let loadMentions: (() async -> [AgentCommand])?
    fileprivate(set) var ownCommands: [AgentCommand]?
    fileprivate(set) var mentions: [AgentCommand]?

    var canUpload: Bool { uploadData != nil }

    var canSend: Bool {
        !busy && attachments.allSatisfy { $0.path != nil } &&
            (!draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !attachments.isEmpty)
    }

    fileprivate init(
        id: String,
        title: String,
        agentName: String?,
        base: String,
        lazy: Bool,
        inWorktree: Bool,
        agent: AgentKind?,
        picker: AgentLaunchPicker?,
        make: @escaping (Bool, String?, @escaping @MainActor (WorktreeStep) -> Void) async throws -> (paneID: String, promptError: String?)?,
        open: @escaping (String, String?) -> Void,
        failedAway: @escaping (String) -> Void,
        uploadData: ((Data, String, String?) async throws -> String)?,
        uploadFile: ((URL, String, String) async throws -> String)?,
        loadCommands: (() async -> [AgentCommand])?,
        loadMentions: (() async -> [AgentCommand])?
    ) {
        self.id = id
        self.title = title
        self.agentName = agentName
        self.base = base
        self.lazy = lazy
        self.inWorktree = inWorktree
        self.agent = agent
        self.picker = picker
        worktree = inWorktree
        self.make = make
        self.open = open
        self.failedAway = failedAway
        self.uploadData = uploadData
        self.uploadFile = uploadFile
        self.loadCommands = loadCommands
        self.loadMentions = loadMentions
    }
}

/// The worktrees awaiting creation or being made, by their pages' ids.
@MainActor @Observable
final class WorktreeCreations {
    static let shared = WorktreeCreations()

    private(set) var items: [String: WorktreeCreation] = [:]
    private var seq = 0

    /// Opens a pending worktree page and returns its route. When `lazy` is
    /// false (bare terminals / non-chat agents), creation begins immediately.
    /// `worktree` false: a lazy chat made in the workspace's own folder.
    @discardableResult
    func begin(
        title: String,
        agentName: String? = nil,
        base: String,
        lazy: Bool = false,
        worktree: Bool = true,
        agent: AgentKind? = nil,
        picker: AgentLaunchPicker? = nil,
        make: @escaping (Bool, String?, @escaping @MainActor (WorktreeStep) -> Void) async throws -> (paneID: String, promptError: String?)?,
        open: @escaping (String, String?) -> Void,
        failedAway: @escaping (String) -> Void,
        uploadData: ((Data, String, String?) async throws -> String)? = nil,
        uploadFile: ((URL, String, String) async throws -> String)? = nil,
        loadCommands: (() async -> [AgentCommand])? = nil,
        loadMentions: (() async -> [AgentCommand])? = nil
    ) -> String {
        seq += 1
        let c = WorktreeCreation(
            id: "\(seq)-\(Int(Date().timeIntervalSince1970 * 1000))",
            title: title,
            agentName: agentName,
            base: base.trimmingCharacters(in: .whitespaces),
            lazy: lazy,
            inWorktree: worktree || !lazy,
            agent: agent,
            picker: lazy ? picker : nil,
            make: make,
            open: open,
            failedAway: failedAway,
            uploadData: uploadData,
            uploadFile: uploadFile,
            loadCommands: loadCommands,
            loadMentions: loadMentions
        )
        items[c.id] = c
        if !lazy {
            run(c, worktree: true)
        } else {
            c.picker?.start()
            if let loadCommands {
                Task { c.ownCommands = await loadCommands() }
            }
            if let loadMentions {
                Task { c.mentions = await loadMentions() }
            }
        }
        return AgentRoute.creating(c.id)
    }

    static func composeMessage(paths: [String], text: String) -> String {
        let quoted = paths.map { $0.contains(" ") ? "\"\($0)\"" : $0 }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return (quoted + [trimmed]).filter { !$0.isEmpty }.joined(separator: " ")
    }

    /// Uploads raw bytes to the workspace's computer for a lazy worktree chat.
    func upload(_ c: WorktreeCreation, thumbnail: UIImage?, data: Data, mimeType: String, name: String? = nil) async {
        guard let uploader = c.uploadData, c.attachments.count < WorktreeCreation.maxAttachments else { return }
        c.uploadError = nil
        let attachment = WorktreeCreation.Attachment(thumbnail: thumbnail, name: name)
        c.attachments.append(attachment)
        Haptics.selection()
        do {
            let path = try await uploader(data, mimeType, name)
            if let i = c.attachments.firstIndex(where: { $0.id == attachment.id }) {
                c.attachments[i].path = path
            }
        } catch {
            c.attachments.removeAll { $0.id == attachment.id }
            c.uploadError = error.localizedDescription
        }
    }

    /// Exports and uploads a picked video as a 720p MP4 for a lazy worktree chat.
    func uploadVideo(_ c: WorktreeCreation, item: PhotosPickerItem) async {
        guard let uploader = c.uploadFile, c.attachments.count < WorktreeCreation.maxAttachments else { return }
        c.uploadError = nil
        let attachment = WorktreeCreation.Attachment(isVideo: true)
        c.attachments.append(attachment)
        Haptics.selection()
        do {
            let video = try await VideoExport.mp4(from: item)
            defer { video.discard() }
            guard video.bytes <= 200_000_000 else {
                throw AgentError(message: String(localized: "\(video.name) is over 200 MB."))
            }
            guard let i = c.attachments.firstIndex(where: { $0.id == attachment.id }) else { return }
            c.attachments[i].thumbnail = video.thumbnail
            c.attachments[i].name = video.name
            let path = try await uploader(video.url, "video/mp4", video.name)
            if let j = c.attachments.firstIndex(where: { $0.id == attachment.id }) {
                c.attachments[j].path = path
            }
        } catch {
            c.attachments.removeAll { $0.id == attachment.id }
            c.uploadError = error.localizedDescription
        }
    }

    /// Submits `text` (default: `c.draft`) and uploaded attachments on a lazy page and starts creating the worktree.
    @discardableResult
    func submit(_ c: WorktreeCreation, text: String? = nil) -> Task<Void, Never>? {
        guard !c.busy, c.attachments.allSatisfy({ $0.path != nil }) else { return nil }
        let raw = text ?? c.draft
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        let message = Self.composeMessage(paths: c.attachments.compactMap(\.path), text: trimmed)
        guard !message.isEmpty else { return nil }
        c.pendingPrompt = message
        c.pendingText = trimmed
        c.pendingImages = c.attachments.compactMap(\.thumbnail)
        c.pendingFileNames = c.attachments.compactMap { $0.thumbnail == nil ? ($0.name ?? String(localized: "File")) : nil }
        c.draft = ""
        c.attachments = []
        c.uploadError = nil
        return run(c, worktree: c.inWorktree)
    }

    /// Tries again (true), or opens the chat in the workspace's own folder.
    @discardableResult
    func run(_ c: WorktreeCreation, worktree: Bool) -> Task<Void, Never>? {
        guard !c.busy else { return nil }
        c.attempt += 1
        let attempt = c.attempt
        c.worktree = worktree
        c.busy = true
        c.error = nil
        c.steps = []
        c.startedAt = Date()
        let prompt = c.lazy ? c.pendingPrompt : nil
        return Task { @MainActor in
            do {
                let out = try await c.make(worktree, prompt) { step in
                    guard c.busy, c.attempt == attempt, c.steps.count < 16 else { return }
                    guard !Self.stepText(step).isEmpty else { return }
                    withAnimation(Motion.snappy) {
                        c.steps.append(.init(index: c.steps.count, step: step))
                    }
                }
                c.busy = false
                guard let out else {
                    finish(c, failed: String(localized: "The computer didn't open the tab."))
                    return
                }
                let followUp = out.promptError == nil
                    ? Self.composeMessage(paths: c.attachments.compactMap(\.path), text: c.draft)
                    : ""
                items[c.id] = nil
                if c.shown {
                    c.open(out.paneID, followUp.isEmpty ? nil : followUp)
                } else if let err = out.promptError {
                    c.failedAway(err)
                }
            } catch {
                c.busy = false
                finish(c, failed: error.localizedDescription)
            }
        }
    }

    /// Its page left: once nothing runs, it is forgotten.
    func left(_ c: WorktreeCreation) {
        c.shown = false
        if !c.busy { items[c.id] = nil }
    }

    private func finish(_ c: WorktreeCreation, failed message: String) {
        if c.shown {
            c.error = message
            Haptics.notify(.error)
        } else {
            items[c.id] = nil
            c.failedAway(message)
        }
    }

    static func stepText(_ st: WorktreeStep) -> String { st.text ?? "" }
}

/// The page of a chat awaiting deferred worktree creation or while its worktree is made.
struct WorktreeCreatingView: View {
    let id: String
    @Environment(\.chatHeaderInPage) private var headerInPage
    @State private var focusRequest = 0
    @State private var choosingPhotos = false
    @State private var takingPhoto = false
    @State private var choosingFiles = false
    @State private var picks: [PhotosPickerItem] = []
    @State private var slashClosed = false
    /// The composer ends where the running chat's will (BottomLine), so it
    /// stays put as the page gives way to it.
    @Environment(\.horizontalSizeClass) private var sizeClass
    @State private var rail = OrientationLock.isDuo && RailProbe.windowHasRail
    @State private var keyboardDocked = false
    private var sink: CGFloat { BottomLine.sink(sizeClass, rail: rail, keyboard: keyboardDocked) }
    private var creations: WorktreeCreations { .shared }

    var body: some View {
        let c = creations.items[id]
        ZStack {
            Theme.Surface.background.ignoresSafeArea()
            if let c {
                if c.lazy {
                    lazyContent(c)
                } else {
                    centeredContent(c)
                        .frame(maxWidth: 340)
                        .padding(.horizontal, Theme.Spacing.gutter)
                }
            }
        }
        .navigationTitle(c?.title ?? "")
        .navigationBarTitleDisplayMode(.inline)
        .headerInPage(headerInPage) {
            HStack(spacing: 8) {
                PageHeaderBack()
                VStack(alignment: .leading, spacing: 1) {
                    Text(c?.title ?? "")
                        .font(.headline)
                        .foregroundStyle(Theme.Text.primary)
                        .lineLimit(1)
                        .accessibilityAddTraits(.isHeader)
                    if let c, c.lazy, c.inWorktree {
                        HStack(spacing: 4) {
                            Image(systemName: "arrow.triangle.branch")
                                .font(.caption2)
                            Text(headerSubtitle(c))
                                .font(.caption)
                                .lineLimit(1)
                        }
                        .foregroundStyle(Theme.Text.secondary)
                    } else if let c, c.lazy, let agent = c.agentName {
                        Text(agent)
                            .font(.caption)
                            .lineLimit(1)
                            .foregroundStyle(Theme.Text.secondary)
                    }
                }
                .padding(.leading, 4)
                Spacer(minLength: 0)
            }
        }
        .onAppear {
            guard let c else { return }
            c.shown = true
            if c.lazy && c.pendingPrompt == nil { focusRequest += 1 }
        }
        .onDisappear { if let c { creations.left(c) } }
    }

    private func headerSubtitle(_ c: WorktreeCreation) -> String {
        let branch = c.base.isEmpty ? String(localized: "worktree") : c.base
        if let agent = c.agentName, !agent.isEmpty { return "\(agent) · \(branch)" }
        return branch
    }

    private func fromText(_ c: WorktreeCreation) -> String {
        c.base.isEmpty ? String(localized: "From the default branch") : String(localized: "From \(c.base)")
    }

    private func readyDetail(_ c: WorktreeCreation) -> String {
        c.base.isEmpty
            ? String(localized: "A fresh worktree from the default branch will be created when you send your first message.")
            : String(localized: "A fresh worktree from \(c.base) will be created when you send your first message.")
    }

    private func cardTitle(_ c: WorktreeCreation) -> String {
        if let last = c.steps.last?.step.step {
            if last == "send" { return String(localized: "Sending message…") }
            if last == "agent", let name = c.agentName, !name.isEmpty {
                return String(localized: "Starting \(name)…")
            }
        }
        return c.worktree ? String(localized: "Creating worktree…") : String(localized: "Opening chat…")
    }

    @ViewBuilder
    private func lazyContent(_ c: WorktreeCreation) -> some View {
        Group {
            if c.pendingPrompt != nil {
                ScrollViewReader { proxy in
                    ScrollView {
                        VStack(alignment: .leading, spacing: 18) {
                            HStack {
                                Spacer(minLength: 48)
                                VStack(alignment: .trailing, spacing: 6) {
                                    ForEach(Array(c.pendingImages.enumerated()), id: \.offset) { _, img in
                                        Image(uiImage: img)
                                            .resizable()
                                            .scaledToFit()
                                            .frame(maxWidth: 220, maxHeight: 220)
                                            .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.bubble, style: .continuous))
                                    }
                                    ForEach(Array(c.pendingFileNames.enumerated()), id: \.offset) { _, name in
                                        HStack(spacing: 5) {
                                            Image(systemName: "doc")
                                                .font(.caption)
                                                .foregroundStyle(Theme.Text.secondary)
                                            Text(name)
                                                .font(.footnote)
                                                .foregroundStyle(Theme.Text.primary)
                                                .lineLimit(1)
                                                .truncationMode(.middle)
                                        }
                                        .padding(.horizontal, 10)
                                        .padding(.vertical, 6)
                                        .background(Theme.Text.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                                    }
                                    if !c.pendingText.isEmpty {
                                        Text(c.pendingText)
                                            .font(.message)
                                            .foregroundStyle(Theme.Bubble.userText)
                                            .padding(.horizontal, 14)
                                            .padding(.vertical, 10)
                                            .background(Theme.Bubble.user, in: RoundedRectangle(cornerRadius: Theme.Radius.bubble, style: .continuous))
                                    }
                                }
                                .opacity(0.6)
                            }
                            .transition(.move(edge: .bottom).combined(with: .opacity))

                            inlineCard(c)
                                .id("wt-card")
                                .transition(.move(edge: .bottom).combined(with: .opacity))
                        }
                        .padding(.horizontal, Theme.Spacing.gutter)
                        .padding(.vertical, 16)
                    }
                    .scrollDismissesKeyboard(.interactively)
                    .onChange(of: c.steps.count) { _, _ in
                        withAnimation(Motion.snappy) { proxy.scrollTo("wt-card", anchor: .bottom) }
                    }
                    .onChange(of: c.error) { _, _ in
                        withAnimation(Motion.snappy) { proxy.scrollTo("wt-card", anchor: .bottom) }
                    }
                }
            } else {
                // The words give their room up to the composer: iPhone Duo's
                // outer screen has little left with the keyboard up and a
                // photo attached.
                ViewThatFits(in: .vertical) {
                    hint(c)
                    hintTitle(c)
                    Color.clear
                }
                .padding(.horizontal, Theme.Spacing.gutter)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .contentShape(Rectangle())
                .onTapGesture { focusRequest += 1 }
            }
        }
        .animation(Motion.snappy, value: c.pendingPrompt != nil)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            composerBar(c)
        }
        // As the running chat's band sinks (AgentPaneView).
        .safeAreaPadding(.bottom, sink > 0 ? max(0, BottomLine.homeInset - sink) : 0)
        .ignoresSafeArea(.container, edges: sink > 0 ? .bottom : [])
        .animation(Motion.snappy, value: sink)
        .modifier(KeyboardDocked(docked: $keyboardDocked))
        .background { if OrientationLock.isDuo { RailProbe(rail: $rail) } }
    }

    private func hintTitle(_ c: WorktreeCreation) -> some View {
        Text(c.inWorktree ? "New worktree chat" : "New chat")
            .font(.headline)
            .foregroundStyle(Theme.Text.primary)
    }

    @ViewBuilder
    private func hint(_ c: WorktreeCreation) -> some View {
        if c.inWorktree {
            VStack(spacing: 8) {
                Image(systemName: "arrow.triangle.branch")
                    .font(.title3)
                    .foregroundStyle(Theme.Text.secondary.opacity(0.75))
                hintTitle(c)
                Text(readyDetail(c))
                    .font(.subheadline)
                    .foregroundStyle(Theme.Text.secondary)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: 320)
            }
        } else {
            // A chat in the workspace's own folder: nothing to explain, the
            // agent's mark and the composer say it.
            VStack(spacing: 10) {
                if let agent = c.agent {
                    Image(agent.image)
                        .renderingMode(.template)
                        .resizable()
                        .scaledToFit()
                        .frame(width: 28, height: 28)
                        .foregroundStyle(Theme.Text.secondary.opacity(0.75))
                }
                hintTitle(c)
            }
        }
    }

    /// The steps under the queued first message: no box and no progress
    /// bar, a title with the time so far and the steps strung on a hairline,
    /// each done one keeping how long it took (desktop: hdsLazyCard).
    @ViewBuilder
    private func inlineCard(_ c: WorktreeCreation) -> some View {
        let failed = c.error != nil
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(failed ? (c.worktree ? String(localized: "Couldn't create the worktree") : String(localized: "Couldn't start the chat")) : cardTitle(c))
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(Theme.Text.primary)
                    .lineLimit(1)
                    .layoutPriority(1)
                if c.worktree {
                    Text(fromText(c))
                        .font(.caption)
                        .foregroundStyle(Theme.Text.secondary.opacity(0.7))
                        .lineLimit(1)
                }
                Spacer(minLength: 6)
                if !failed, let started = c.startedAt {
                    ElapsedLabel(since: started)
                }
            }
            if !c.steps.isEmpty {
                StepTimeline(lines: c.steps, failed: failed)
                    .padding(.top, 6)
            }
            if let error = c.error {
                VStack(alignment: .leading, spacing: 0) {
                    if !error.isEmpty {
                        Text(error)
                            .font(.footnote)
                            .foregroundStyle(Theme.Text.secondary)
                            .lineLimit(6)
                            .textSelection(.enabled)
                            .padding(.top, 8)
                    }
                    HStack(spacing: 10) {
                        if c.inWorktree {
                            Button("Open without worktree") { creations.run(c, worktree: false) }
                                .buttonStyle(.bordered)
                        }
                        Button("Try Again") { creations.run(c, worktree: c.inWorktree) }
                            .buttonStyle(.borderedProminent)
                            .foregroundStyle(Theme.Palette.primaryForeground)
                    }
                    .controlSize(.small)
                    .disabled(c.busy)
                    .padding(.top, 12)
                }
                .padding(.leading, StepTimeline.textInset)
            }
        }
        .frame(maxWidth: 420, alignment: .leading)
        .animation(Motion.snappy, value: c.error)
    }

    @ViewBuilder
    private func attachmentPreview(_ a: WorktreeCreation.Attachment) -> some View {
        if let thumbnail = a.thumbnail {
            Image(uiImage: thumbnail)
                .resizable()
                .scaledToFill()
                .frame(width: 64, height: 64)
                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                .overlay { if a.isVideo && a.path != nil { VideoBadge() } }
        } else if a.isVideo {
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .fill(Theme.Text.primary.opacity(0.06))
                .frame(width: 64, height: 64)
        } else {
            VStack(spacing: 4) {
                Image(systemName: "doc").font(.title3).foregroundStyle(Theme.Text.secondary)
                Text(a.name ?? String(localized: "File"))
                    .font(.caption2)
                    .foregroundStyle(Theme.Text.primary)
                    .lineLimit(2)
                    .multilineTextAlignment(.center)
                    .truncationMode(.middle)
            }
            .padding(6)
            .frame(width: 88, height: 64)
            .background(Theme.Text.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        }
    }

    private func attachPhoto(_ c: WorktreeCreation, item: PhotosPickerItem) async {
        if VideoExport.isVideo(item) {
            await creations.uploadVideo(c, item: item)
            return
        }
        guard let data = try? await item.loadTransferable(type: Data.self),
              let picture = await AgentPicture.photo(data, png: item.supportedContentTypes.contains(.png)) else { return }
        await creations.upload(c, thumbnail: picture.thumbnail, data: picture.data, mimeType: picture.mimeType)
    }

    private func attachImage(_ c: WorktreeCreation, image: UIImage) async {
        guard let picture = await AgentPicture.pasted(image) else { return }
        await creations.upload(c, thumbnail: picture.thumbnail, data: picture.data, mimeType: picture.mimeType)
    }

    private func attachFile(_ c: WorktreeCreation, url: URL) async {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        guard let data = await pickedFile(url) else {
            c.uploadError = String(localized: "Couldn't read \(url.lastPathComponent).")
            return
        }
        guard data.count <= 30_000_000 else {
            c.uploadError = String(localized: "\(url.lastPathComponent) is over 30 MB.")
            return
        }
        let mime = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
        await creations.upload(c, thumbnail: nil, data: data, mimeType: mime, name: url.lastPathComponent)
    }

    private func permissionItems(_ picker: AgentLaunchPicker) -> [AttachMenuItem] {
        let cur = picker.effectivePermissionMode
        func row(_ title: String, _ mode: String) -> AttachMenuItem {
            AttachMenuItem(title: title, checked: cur == mode) {
                Haptics.selection()
                picker.choose(permissionMode: mode)
            }
        }
        var rows = [row(String(localized: "Ask every time"), "ask"), row(String(localized: "Full access"), "bypass")]
        rows[0].startsGroup = true
        rows[0].groupTitle = String(localized: "Permission mode")
        return rows
    }

    @ViewBuilder
    private func composerBar(_ c: WorktreeCreation) -> some View {
        @Bindable var bindable = c
        let canSend = c.canSend
        let placeholder = c.agentName.map { String(localized: "Message \($0)") } ?? String(localized: "Message")
        let submit = {
            guard c.canSend else { return }
            Haptics.impact(.light)
            creations.submit(c)
        }
        let agentRaw = c.agent?.rawValue
        let slashQuery = slashClosed ? nil : AgentCommand.slashQuery(c.draft)
        let mentionSigil = AgentCommand.mentionSigil(agentRaw)
        let mention = (slashClosed || slashQuery != nil) ? nil : mentionSigil.flatMap { AgentCommand.mentionQuery(c.draft, sigil: $0) }
        let matchedSlash: [AgentCommand] = slashQuery.map { q in
            let own = c.ownCommands ?? []
            let ownNames = Set(own.map(\.name))
            let all = AgentCommand.builtIn(agentRaw).filter { !ownNames.contains($0.name) } + own
            return AgentCommand.matching(q, in: all)
        } ?? []
        let matchedMentions: [AgentCommand] = (mention != nil && mentionSigil != nil)
            ? AgentCommand.matchingMentions(mention!.query, in: c.mentions ?? [], sigil: mentionSigil!)
            : []
        let listShown = !matchedSlash.isEmpty || !matchedMentions.isEmpty
        VStack(spacing: 6) {
            if !matchedSlash.isEmpty {
                SlashCommandList(commands: matchedSlash) { cmd in
                    Haptics.selection()
                    c.draft = "/\(cmd.name) "
                }
                .padding(.horizontal, Theme.Spacing.gutter)
                .transition(.move(edge: .bottom).combined(with: .opacity))
            } else if let mention, let sigil = mentionSigil, !matchedMentions.isEmpty {
                SlashCommandList(commands: matchedMentions, sigil: String(sigil)) { cmd in
                    Haptics.selection()
                    c.draft = String(c.draft[..<mention.start]) + AgentCommand.mentionText(cmd.name, sigil: sigil) + " "
                }
                .padding(.horizontal, Theme.Spacing.gutter)
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }
            if let uploadError = c.uploadError {
                Text(uploadError)
                    .font(.caption)
                    .foregroundStyle(Theme.Text.destructive)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, Theme.Spacing.gutter)
            }
            if !c.attachments.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack {
                        ForEach(c.attachments) { a in
                            attachmentPreview(a)
                                .transition(.scale(scale: 0.7).combined(with: .opacity))
                                .overlay { if a.path == nil { ProgressView() } }
                                .overlay(alignment: .topTrailing) {
                                    Button { c.attachments.removeAll { $0.id == a.id } } label: {
                                        Image(systemName: "xmark.circle.fill")
                                            .symbolRenderingMode(.palette)
                                            .foregroundStyle(.white, .black.opacity(0.6))
                                    }
                                    .offset(x: 6, y: -6)
                                    .accessibilityLabel(a.isVideo ? "Remove video" : a.thumbnail == nil ? "Remove file" : "Remove photo")
                                }
                        }
                    }
                    .padding(.horizontal, Theme.Spacing.gutter)
                    .padding(.vertical, 6)
                }
                .animation(Motion.snappy, value: c.attachments.count)
            }
            // The page opens with the keyboard up, and its middle raises
            // the keyboard when tapped: nothing on it puts the keyboard
            // away but this, over the send button's corner.
            if HideKeyboardButton.shows {
                HideKeyboardButton(identifier: "agentHideKeyboard")
                    .frame(maxWidth: .infinity, alignment: .trailing)
                    .padding(.horizontal, Theme.Spacing.gutter)
            }
            AgentComposerCard(onTap: { focusRequest += 1 }) {
                AgentComposerField(
                    text: $bindable.draft,
                    placeholder: placeholder,
                    focusRequest: focusRequest,
                    onReturn: submit,
                    onEscape: {
                        guard listShown else { return false }
                        slashClosed = true
                        return true
                    },
                    onEndEditing: { if listShown { slashClosed = true } },
                    pieces: {
                        ComposerMarks.agentPieces($0, commands: AgentCommand.builtIn(agentRaw) + (c.ownCommands ?? []),
                                                  sigil: mentionSigil, mentions: c.mentions ?? [])
                    },
                    onPasteImages: { images in
                        guard c.canUpload else { return }
                        let room = max(0, WorktreeCreation.maxAttachments - c.attachments.count)
                        for image in images.prefix(room) {
                            Task { await attachImage(c, image: image) }
                        }
                    }
                )
                .padding(.horizontal, 12)
                .padding(.vertical, 7)
                .frame(minHeight: 36)
                .background {
                    Color.clear
                        .contentShape(Rectangle())
                        .onTapGesture { focusRequest += 1 }
                }
                if c.canUpload {
                    AgentAttachButton(disabled: c.attachments.count >= WorktreeCreation.maxAttachments) {
                        var rows = [AttachMenuItem(title: String(localized: "Photos & Videos"), image: "photo.on.rectangle") { choosingPhotos = true }]
                        if UIImagePickerController.isSourceTypeAvailable(.camera) {
                            rows.append(AttachMenuItem(title: String(localized: "Take Photo"), image: "camera") { takingPhoto = true })
                        }
                        rows.append(AttachMenuItem(title: String(localized: "Files"), image: "folder") { choosingFiles = true })
                        return rows
                    }
                }
                // The permission mode, level and model the agent starts on,
                // until the first message goes, where a running chat has them.
                if c.pendingPrompt == nil, let picker = c.picker, picker.shown {
                    if picker.supportsPermissionMode { AgentMoreButton { permissionItems(picker) } }
                    if !picker.state.efforts.isEmpty {
                        AgentEffortButton(state: picker.state) { level in
                            Haptics.selection()
                            picker.choose(effort: level)
                        }
                    }
                    AgentModelButton(state: picker.state) { model, custom in
                        Haptics.selection()
                        picker.choose(model: model, custom: custom)
                    }
                }
                AgentSendButton(canSend: canSend, sending: c.busy, action: submit)
                    .animation(Motion.snappy, value: canSend)
            }
        }
        .padding(.top, 8)
        .padding(.bottom, 8)
        .animation(Motion.snappy, value: HideKeyboardButton.shows)
        .onChange(of: c.draft) { _, now in
            if slashClosed, AgentCommand.slashQuery(now) == nil,
               AgentCommand.mentionSigil(c.agent?.rawValue).flatMap({ AgentCommand.mentionQuery(now, sigil: $0) }) == nil {
                slashClosed = false
            }
        }
        .photosPicker(isPresented: $choosingPhotos, selection: $picks, maxSelectionCount: max(1, WorktreeCreation.maxAttachments - c.attachments.count), matching: .any(of: [.images, .videos]))
        .onChange(of: picks) { _, items in
            guard !items.isEmpty else { return }
            picks = []
            let room = max(0, WorktreeCreation.maxAttachments - c.attachments.count)
            for item in items.prefix(room) {
                Task { await attachPhoto(c, item: item) }
            }
        }
        .fileImporter(isPresented: $choosingFiles, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
            guard case .success(let urls) = result else { return }
            let room = max(0, WorktreeCreation.maxAttachments - c.attachments.count)
            for url in urls.prefix(room) {
                Task { await attachFile(c, url: url) }
            }
        }
        .fullScreenCover(isPresented: $takingPhoto) {
            CameraPicker { ui in
                guard let ui else { return }
                Task {
                    guard let picture = await AgentPicture.taken(ui) else { return }
                    await creations.upload(c, thumbnail: picture.thumbnail, data: picture.data, mimeType: picture.mimeType)
                }
            }
            .ignoresSafeArea()
        }
    }

    @ViewBuilder
    private func centeredContent(_ c: WorktreeCreation) -> some View {
        VStack(spacing: 10) {
            if let error = c.error {
                Image(systemName: "exclamationmark.triangle")
                    .font(.title2)
                    .foregroundStyle(Theme.Text.destructive)
                Text("Couldn't create the worktree")
                    .font(.headline)
                    .foregroundStyle(Theme.Text.primary)
                if !error.isEmpty {
                    Text(error)
                        .font(.footnote)
                        .foregroundStyle(Theme.Text.secondary)
                        .multilineTextAlignment(.center)
                        .lineLimit(8)
                        .textSelection(.enabled)
                }
                HStack(spacing: 10) {
                    Button("Open without worktree") { creations.run(c, worktree: false) }
                        .buttonStyle(.bordered)
                    Button("Try Again") { creations.run(c, worktree: true) }
                        .buttonStyle(.borderedProminent).foregroundStyle(Theme.Palette.primaryForeground)
                }
                .controlSize(.regular)
                .disabled(c.busy)
                .padding(.top, 8)
            } else {
                Image(systemName: "arrow.triangle.branch")
                    .font(.title2)
                    .foregroundStyle(Theme.Text.secondary)
                Text("Creating worktree…")
                    .font(.headline)
                    .foregroundStyle(Theme.Text.primary)
                Text(fromText(c))
                    .font(.subheadline)
                    .foregroundStyle(Theme.Text.secondary)
                    .lineLimit(1)
                SweepBar()
                    .frame(width: 160, height: 2)
                    .padding(.top, 10)
                    .accessibilityHidden(true)
                StepLog(lines: c.steps, maxRows: 6, reserveHeight: true, failed: false)
                    .frame(maxWidth: 320, alignment: .leading)
                    .padding(.top, 14)
            }
        }
        .animation(Motion.snappy, value: c.error)
    }
}

private struct ElapsedLabel: View {
    let since: Date

    var body: some View {
        TimelineView(.periodic(from: since, by: 1)) { tl in
            let sec = Int(tl.date.timeIntervalSince(since))
            if sec >= 1 {
                Text(sec < 60 ? "\(sec)s" : String(format: "%dm %02ds", sec / 60, sec % 60))
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(Theme.Text.secondary.opacity(0.75))
            }
        }
    }
}

private struct StepLog: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let lines: [WorktreeCreation.LogLine]
    let maxRows: Int
    let reserveHeight: Bool
    let failed: Bool
    private static let rowHeight: CGFloat = 20

    var body: some View {
        let shown = Array(lines.suffix(maxRows))
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(shown.enumerated()), id: \.element.id) { idx, line in
                let last = idx == shown.count - 1
                HStack(spacing: 7) {
                    ZStack {
                        if last && failed {
                            Image(systemName: "xmark")
                                .font(.system(size: 8.5, weight: .bold))
                                .foregroundStyle(Theme.Text.destructive.opacity(0.85))
                        } else if last {
                            BreathingDot(color: Theme.Text.primary, size: 4.5, breathing: !reduceMotion, low: 0.35, high: 0.7, period: 0.7)
                                .frame(width: 4.5, height: 4.5)
                        } else {
                            Image(systemName: "checkmark")
                                .font(.system(size: 9.5, weight: .semibold))
                                .foregroundStyle(Theme.Text.secondary.opacity(0.65))
                        }
                    }
                    .frame(width: 12, height: 12)
                    Text(WorktreeCreations.stepText(line.step))
                        .font(.caption)
                        .foregroundStyle(
                            last && failed ? Theme.Text.destructive.opacity(0.85)
                            : last ? Theme.Text.primary.opacity(0.85)
                            : Theme.Text.secondary.opacity(0.65)
                        )
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
                .frame(height: Self.rowHeight, alignment: .center)
                .transition(.asymmetric(
                    insertion: .opacity.combined(with: .offset(y: 4)),
                    removal: .opacity
                ))
            }
        }
        .frame(maxWidth: .infinity, minHeight: reserveHeight ? Self.rowHeight * CGFloat(maxRows) : nil, alignment: .topLeading)
    }
}

/// The steps on a hairline: a check on each done one with how long it
/// took on the right, a breathing dot on the one in hand, or a cross when
/// it failed (desktop: hdsWtTimeline, Android: StepTimeline).
private struct StepTimeline: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let lines: [WorktreeCreation.LogLine]
    let failed: Bool
    private static let rowHeight: CGFloat = 24
    private static let mark: CGFloat = 12
    static let textInset: CGFloat = mark + 10

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(lines.enumerated()), id: \.element.id) { idx, line in
                let last = idx == lines.count - 1
                HStack(spacing: 10) {
                    ZStack {
                        if last && failed {
                            Image(systemName: "xmark")
                                .font(.system(size: 8.5, weight: .bold))
                                .foregroundStyle(Theme.Text.destructive.opacity(0.85))
                        } else if last {
                            BreathingDot(color: Theme.Text.primary, size: 4.5, breathing: !reduceMotion, low: 0.35, high: 0.9, period: 0.7)
                                .frame(width: 4.5, height: 4.5)
                        } else {
                            Image(systemName: "checkmark")
                                .font(.system(size: 9.5, weight: .semibold))
                                .foregroundStyle(Theme.Text.secondary.opacity(0.65))
                        }
                    }
                    .frame(width: Self.mark, height: Self.mark)
                    Text(WorktreeCreations.stepText(line.step))
                        .font(.caption)
                        .foregroundStyle(
                            last && failed ? Theme.Text.destructive.opacity(0.85)
                            : last ? Theme.Text.primary.opacity(0.9)
                            : Theme.Text.secondary
                        )
                        .lineLimit(1)
                        .truncationMode(.tail)
                    Spacer(minLength: 8)
                    if !last {
                        Text(Self.duration(lines[idx + 1].at.timeIntervalSince(line.at)))
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(Theme.Text.secondary.opacity(0.6))
                            .transition(.opacity)
                    }
                }
                .frame(height: Self.rowHeight, alignment: .center)
                .overlay(alignment: .topLeading) {
                    if idx > 0 {
                        // The hairline from the mark above, stopping short of both.
                        Rectangle()
                            .fill(Theme.Text.primary.opacity(0.13))
                            .frame(width: 1, height: Self.rowHeight - Self.mark - 6)
                            .offset(x: Self.mark / 2 - 0.5, y: -(Self.rowHeight - Self.mark - 6) / 2)
                            .accessibilityHidden(true)
                    }
                }
                .transition(.asymmetric(
                    insertion: .opacity.combined(with: .offset(y: 4)),
                    removal: .opacity
                ))
            }
        }
        .frame(maxWidth: .infinity, alignment: .topLeading)
    }

    /// How long a step took: tenths of a second under a minute, then
    /// minutes and seconds.
    static func duration(_ t: TimeInterval) -> String {
        let t = max(0, t)
        if t < 60 { return String(format: "%.1fs", t) }
        let sec = Int(t)
        return String(format: "%dm %02ds", sec / 60, sec % 60)
    }
}

/// A hairline with a third of it sweeping across, linearly, while
/// something takes the time it takes. Reduced motion: it breathes instead.
private struct SweepBar: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack {
            Theme.Text.primary.opacity(0.08)
            if reduceMotion {
                Theme.Text.primary.opacity(0.45).breathing(low: 1 / 3, period: 0.6)
            } else {
                SweepLine(color: Theme.Text.primary.opacity(0.5), share: 1 / 3, from: -1 / 3, to: 1, period: 1.2)
            }
        }
        .clipShape(Capsule())
    }
}
