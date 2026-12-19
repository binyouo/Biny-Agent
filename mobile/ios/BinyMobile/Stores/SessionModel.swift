import CryptoKit
import Foundation
import Observation
import UIKit

/// 结果未知的一次发送：请求发出后没收到回复。发送时用的请求 ID 同时是主机上的消息 ID 和运行 ID，
/// 据此在时间线和排队消息里核对；同一 ID 重发时主机不会再执行一遍。
/// 记录同时存进本机待发队列（LocalState），App 被关掉后再打开仍会核对、自动重发或交给用户处理。
struct UnconfirmedSend: Identifiable, Equatable {
    enum State: Equatable { case checking, notSent }
    var item: OutboxItem
    var state: State
    var id: String { item.id }
    var text: String { item.text }
    var attachments: [AttachmentRef] { item.attachments }
}

/// 输入框上方的待发附件：选好后立即依次上传到电脑的项目附件存储，上传完成才能随消息发送。
struct PendingAttachment: Identifiable, Equatable {
    enum State: Equatable { case waiting, uploading(Double), ready(AttachmentRef), failed(String) }
    let id = UUID()
    let name: String
    let mimeType: String
    let data: Data
    let thumbnail: UIImage?
    var state: State

    static func == (left: PendingAttachment, right: PendingAttachment) -> Bool { left.id == right.id && left.state == right.state }
}

/// 写操作没收到回复时不让用户自己去确认：发送按消息 ID 核对，其余操作重新读取状态，已生效就不再提示。
struct DraftRequest: Equatable {
    enum Kind: Equatable {
        /// 回复一条消息；fromUser 表示引用的是自己说的话。
        case quote(fromUser: Bool)
        /// 修改一条已发出的消息，作为新消息重发。
        case edit
        /// 直接替换输入框内容。
        case fill
        /// 接在正在写的内容后面。
        case append
        /// 修改一条还在排队的消息，改完替换原来那条。
        case queued(messageId: String)
    }
    let id = UUID()
    let text: String
    let kind: Kind
}

@MainActor
@Observable
final class SessionModel {
    let route: ChatRoute
    var projectId: String { route.projectId }
    var sessionId: String { route.sessionId }
    private(set) var turns: [TimelineTurn]?
    /// 已加载的最早一轮之前还有记录；滚到顶部时再读一页。
    private(set) var hasEarlier = false
    private(set) var loadingEarlier = false
    private(set) var attachments: [PendingAttachment] = []
    private(set) var view: RemoteView?
    private(set) var busy = false
    var error: String?
    /// 思考强度和上下文用量；电脑不支持或还没读到时为 nil。
    private(set) var context: SessionContext?
    /// 在手机上改过的名字；路由里的标题是打开时的。
    private(set) var renamed: String?
    /// 每次在电脑上重新选中本会话后递增；附件缩略图据此在重连后重新读取。
    private(set) var openGeneration = 0
    /// 每次发出消息递增（含结果未知的）；时间线据此回到底部。
    private(set) var sentCount = 0
    /// 最近发出的那条消息的 ID；时间线据此把这一轮停在顶部。
    private(set) var lastSentId: String?
    private(set) var unconfirmed: [UnconfirmedSend] = []
    /// 发送结果和预期不同时的一句说明；输入框短暂显示。
    private(set) var note: String?
    /// 长按消息「引用」或「编辑后重发」时交给输入框的草稿；输入框按 ID 取用一次。
    private(set) var draftRequest: DraftRequest?
    @ObservationIgnored private weak var app: AppModel?
    @ObservationIgnored private var refreshTask: Task<Void, Never>?
    @ObservationIgnored private var uploadTask: Task<Void, Never>?

    /// 与桌面输入框相同的附件数量和单个大小上限。
    nonisolated static let maxAttachments = 8
    nonisolated static let maxAttachmentBytes = 50 * 1024 * 1024

    private static let terminalEvents: Set<String> = ["run.completed", "run.blocked", "run.incomplete", "run.cancelled", "run.aborted", "run.failed"]

    private let remembersProject: Bool
    /// 会话属于哪台电脑；草稿、待发队列和已读位置按电脑分开保存。
    let computerId: String
    /// 核对后仍没送达时自动用同一 ID 重发的次数上限；用完后交给用户重发、编辑或移除。
    private static let autoResends = 2

    init(route: ChatRoute, app: AppModel, remembersProject: Bool = true) {
        self.route = route
        self.app = app
        self.remembersProject = remembersProject
        computerId = app.currentId ?? ""
        unconfirmed = LocalState.outbox(computerId: computerId, sessionId: route.sessionId).map { UnconfirmedSend(item: $0, state: .checking) }
    }

    /// 上次离开时输入框里没发出的文字。
    var savedDraft: String? { LocalState.draft(computerId: computerId, sessionId: sessionId) }

    func saveDraft(_ text: String) {
        LocalState.setDraft(text, computerId: computerId, sessionId: sessionId)
    }

    var runningRunId: String? { view?.runningRunId }

    func requestDraft(_ text: String, _ kind: DraftRequest.Kind) {
        draftRequest = DraftRequest(text: text, kind: kind)
    }

    /// 这台电脑能把消息插进正在进行的一轮，也能改排队的消息。
    var canSteer: Bool { app?.supports(.steer) == true }

    func load() async {
        guard let app else { return }
        app.activeSession = self
        if remembersProject { app.remember(projectId: projectId) }
        do {
            try await reread()
            // 重连后整页重新读取过，之前「等重连后刷新」之类的提示随之失效。
            error = nil
            confirmSends()
            pumpUploads()
            await loadContext()
        } catch { self.error = error.localizedDescription }
    }

    private func reread() async throws {
        guard let app else { return }
        view = try await app.request(["method": "open", "projectId": projectId, "sessionId": sessionId], as: RemoteView.self)
        openGeneration += 1
        try await refresh()
    }

    func detach() {
        if app?.activeSession === self { app?.activeSession = nil }
        markSeen()
        refreshTask?.cancel()
        uploadTask?.cancel()
        uploadTask = nil
        // 离开页面时中断的上传回到等待，再次打开会话后重新上传。
        for index in attachments.indices { if case .uploading = attachments[index].state { attachments[index].state = .waiting } }
    }

    /// 离开时记下看到了哪里：会话列表据此去掉新回复标记，下次打开时从没看过的回复开头读起。
    private func markSeen() {
        guard turns != nil else { return }
        LocalState.markRead(computerId: computerId, sessionId: sessionId)
        if app?.currentId == computerId { app?.syncRead(projectId: projectId, sessionId: sessionId) }
        if let last = turns?.last(where: { !$0.assistant.isEmpty && !$0.isRunning }) { LocalState.setSeenReply(last.id, computerId: computerId, sessionId: sessionId) }
    }

    /// 打开时上次看过之后新完成的第一条回复；时间线停在它的开头而不是底部。没看过记录或没有新回复时为 nil。
    var unseenReplyTurnId: String? {
        guard let turns, let seen = LocalState.seenReply(computerId: computerId, sessionId: sessionId),
              let index = turns.firstIndex(where: { $0.id == seen }) else { return nil }
        return turns[(index + 1)...].first { !$0.assistant.isEmpty }?.id
    }

    /// 读取最近一页并按 TimelineMerge.latest 与已加载的更早轮次合并；接不上时整体替换。
    func refresh() async throws {
        guard let app else { return }
        let page = try await app.request(["method": "timeline", "sessionId": sessionId, "turns": 20], as: TimelinePage.self)
        if let merged = TimelineMerge.latest(page.turns, onto: turns) {
            turns = merged
        } else {
            turns = page.turns
            hasEarlier = page.hasEarlier ?? false
        }
    }

    /// 读取已加载的最早一轮之前的一页，插到时间线前面。
    func loadEarlier(_ count: Int = 20) async {
        guard let app, hasEarlier, !loadingEarlier, let oldest = turns?.first else { return }
        loadingEarlier = true
        defer { loadingEarlier = false }
        do {
            let page = try await app.request(["method": "timeline", "sessionId": sessionId, "turns": count, "before": oldest.userMessageId ?? oldest.id], as: TimelinePage.self)
            // 等待期间时间线被整体替换过，这一页已经接不上了。
            guard let current = turns, current.first?.id == oldest.id else { return }
            turns = TimelineMerge.earlier(page.turns, before: current)
            hasEarlier = page.hasEarlier ?? false
        } catch where error.localizedDescription.contains("Earlier turns changed") {
            // 电脑上的记录已经改变（例如回滚），已加载的轮次接不上，整页重读最近一页。
            turns = nil
            try? await refresh()
        } catch {
            self.error = error.localizedDescription
        }
    }

    func apply(view next: RemoteView, event: String?) {
        guard next.sessionId == sessionId else { return }
        let finishedRun = view?.runningRunId
        view = next
        if let pending = next.state.pendingPermission {
            app?.sessionNeedsYou(self, key: "permission:\(pending.requestId)", body: ["等你授权", pending.request?.title].compactMap { $0 }.joined(separator: " · "),
                                 prompt: pending.request.map { .permission(requestId: pending.requestId, fullYes: $0.requireFullYes) })
        }
        if event == "context.updated" || event == "compact.completed" { Task { await loadContext() } }
        // 回合结束后以落盘结果为准重读一次，合并实时投影与历史的身份差异；读完再提醒，通知里带上最终回复。
        guard let event, Self.terminalEvents.contains(event) else { return }
        guard refreshTask == nil else {
            if let finishedRun { app?.turnFinished(in: self, runId: finishedRun) }
            return
        }
        refreshTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(300))
            try? await self?.refresh()
            guard let self else { return }
            self.refreshTask = nil
            Task { await self.loadContext() }
            if let finishedRun { self.app?.turnFinished(in: self, runId: finishedRun) }
        }
    }

    func apply(turn: TimelineTurn, sessionId: String) {
        guard sessionId == self.sessionId else { return }
        turns = TimelineMerge.upsert(turn, into: turns ?? [])
        func questions(_ tools: [TimelineTool]) -> [TimelineTool] { tools.flatMap { ($0.tool == "AskUserQuestion" && $0.isActive ? [$0] : []) + questions($0.children ?? []) } }
        for tool in questions(turn.tools) {
            let asked = (try? tool.args?["questions"]?.decode([UserInputQuestion].self)) ?? []
            // 通知上只能写一句话，几个问题一起问时点开回答。
            let only = asked.count == 1 ? asked[0] : nil
            app?.sessionNeedsYou(self, key: "question:\(tool.id)", body: ["等你回答", only?.question].compactMap { $0 }.joined(separator: " · "),
                                 prompt: only.flatMap { question in tool.runId.map { .question(runId: $0, toolCallId: tool.id, questionId: question.id) } })
        }
    }

    /// 主机推来的表情变化：找到这条消息所在的轮次就地更新。
    func apply(reactions: [MessageReaction], messageId: String, sessionId: String) {
        guard sessionId == self.sessionId, var turns else { return }
        for index in turns.indices {
            if turns[index].userMessageId == messageId { turns[index].userReactions = reactions }
            if turns[index].assistantMessageId == messageId { turns[index].assistantReactions = reactions }
        }
        self.turns = turns
    }

    /// 你给一条消息加或删表情；点一下已有的表情就是删掉它（Biny 加的也能删）。
    func react(messageId: String, emoji: String, remove: Bool) async {
        guard let app else { return }
        do {
            struct Result: Decodable { let reactions: [MessageReaction]? }
            let result = try await app.request(["method": "react", "sessionId": sessionId, "messageId": messageId, "emoji": emoji, "remove": remove], as: Result.self)
            apply(reactions: result.reactions ?? [], messageId: messageId, sessionId: sessionId)
        } catch {
            self.error = error.localizedDescription
        }
    }

    /// 空闲时直接发送；运行中默认插进正在进行的一轮，`queue` 时排在它之后、回合结束后依次发送（旧版电脑只能排队）。
    /// 没收到回复时草稿照样清掉，这条消息进入待核对列表，由下方核对流程确认送达或给出重发。
    /// 输入框发送时带上已上传完的附件（`includeAttachments`）；长按「再发一次」只重发文字。
    func send(_ text: String, includeAttachments: Bool = false, queue: Bool = false) async -> Bool {
        let item = OutboxItem(id: UUID().uuidString.lowercased(), text: text, attachments: includeAttachments ? readyAttachments : [], at: .now, attempts: 0)
        let sent = {
            self.attachments.removeAll { pending in if case .ready(let ref) = pending.state { return item.attachments.contains(ref) } else { return false } }
            LocalState.remember(text)
        }
        // 先记进待发队列再发：发送途中 App 被关掉，下次打开仍能核对这一条。
        LocalState.upsertOutbox(item, computerId: computerId, sessionId: sessionId)
        switch await deliver(item.text, attachments: item.attachments, id: item.id, steering: queue ? nil : runningRunId) {
        case .sent:
            forgetSend(item.id)
            sent()
            lastSentId = item.id
            sentCount += 1
            return true
        case .unknown:
            sent()
            unconfirmed.append(UnconfirmedSend(item: item, state: .checking))
            lastSentId = item.id
            sentCount += 1
            await checkSends()
            return true
        case .failed:
            // 电脑明确拒绝：文字留在输入框里，不进待发队列。
            forgetSend(item.id)
            return false
        }
    }

    /// 用原来的 ID 重发：主机已经执行过时不会再执行，被拒绝也先核对一次再下结论。
    func resend(_ item: UnconfirmedSend) async {
        guard let index = unconfirmed.firstIndex(where: { $0.id == item.id }) else { return }
        unconfirmed[index].state = .checking
        switch await deliver(item.text, attachments: item.attachments, id: item.id) {
        case .sent:
            forgetSend(item.id)
            lastSentId = item.id
            sentCount += 1
        case .unknown:
            await checkSends()
        case .failed:
            let message = error
            await checkSends()
            if let index = unconfirmed.firstIndex(where: { $0.id == item.id }) {
                unconfirmed[index].state = .notSent
                error = message
            } else {
                error = nil
            }
        }
    }

    func discard(_ item: UnconfirmedSend) {
        forgetSend(item.id)
    }

    /// 把没发出去的消息放回输入框修改；原记录移除，改完作为新消息发送。
    func edit(_ item: UnconfirmedSend) {
        forgetSend(item.id)
        requestDraft(item.text, .fill)
    }

    private func forgetSend(_ id: String) {
        unconfirmed.removeAll { $0.id == id }
        LocalState.removeOutbox(id: id, computerId: computerId, sessionId: sessionId)
    }

    private enum Delivery { case sent, unknown, failed }

    /// steering 是要插进去的那一轮；重发时不带，排在后面最稳妥。
    private func deliver(_ text: String, attachments: [AttachmentRef], id: String, steering runId: String? = nil) async -> Delivery {
        guard let app else { return .failed }
        busy = true
        error = nil
        defer { busy = false }
        var body: [String: Any] = ["method": "send", "sessionId": sessionId, "text": text]
        if !attachments.isEmpty { body["attachments"] = attachments.map(\.body) }
        let steering = canSteer ? runId : nil
        if let steering { body.merge(["delivery": "steer", "runId": steering]) { $1 } }
        note = nil
        do {
            let receipt = try await app.request(body, as: SendReceipt.self, id: id)
            if steering != nil, receipt.delivery == "queue" { note = "没赶上这一轮，已排在它之后" }
            return .sent
        } catch let failure as EngineError where failure.outcomeUnknown {
            return .unknown
        } catch {
            self.error = error.localizedDescription.isEmpty ? "发送失败。" : error.localizedDescription
            return .failed
        }
    }

    /// 连接可用时重新读取会话并核对；断线时保持「正在确认」，重连后的 load 会再核对。
    private func checkSends() async {
        guard !unconfirmed.isEmpty, app?.phase == .connected else { return }
        do {
            try await reread()
            confirmSends()
        } catch {}
    }

    /// 刚读到的时间线或排队消息里有这个 ID 就是送达了；都没有就是没发出去，交给用户重发或移除。
    /// 没送达的先用同一 ID 自动重发，次数用完才标成「没有发出去」。
    private func confirmSends() {
        guard !unconfirmed.isEmpty else { return }
        let delivered = Set((turns ?? []).flatMap(\.sentIds)).union((view?.queued ?? []).map(\.messageId))
        for item in unconfirmed where delivered.contains(item.id) { forgetSend(item.id) }
        var retry: [UnconfirmedSend] = []
        for index in unconfirmed.indices {
            if unconfirmed[index].state == .checking, unconfirmed[index].item.attempts < Self.autoResends, app?.phase == .connected {
                unconfirmed[index].item.attempts += 1
                LocalState.upsertOutbox(unconfirmed[index].item, computerId: computerId, sessionId: sessionId)
                retry.append(unconfirmed[index])
            } else {
                unconfirmed[index].state = .notSent
            }
        }
        guard !retry.isEmpty else { return }
        Task { for item in retry { await resend(item) } }
    }

    // MARK: - 排队的消息

    private func isQueued(_ id: String) -> Bool { view?.queued?.contains { $0.messageId == id } == true }

    /// 立即发送：插进正在进行的一轮；已经停下时直接开始。
    func sendQueuedNow(_ item: QueuedMessage) async {
        await updateQueued(item.messageId, ["action": "send"]) { !self.isQueued(item.messageId) }
    }

    func removeQueued(_ item: QueuedMessage) async {
        await updateQueued(item.messageId, ["action": "remove"]) { !self.isQueued(item.messageId) }
    }

    enum QueuedEdit { case saved, failed, started }

    /// 改一条排队的消息；改的时候它已经开始处理就返回 started，由输入框改为作为新消息发送。
    func editQueued(_ id: String, _ text: String) async -> QueuedEdit {
        if await updateQueued(id, ["action": "edit", "text": text], applied: { self.view?.queued?.first { $0.messageId == id }?.content == text }) { return .saved }
        return isQueued(id) || app?.phase != .connected ? .failed : .started
    }

    @discardableResult
    private func updateQueued(_ id: String, _ change: [String: Any], applied: @escaping () -> Bool) async -> Bool {
        let body = change.merging(["method": "queue.update", "sessionId": sessionId, "messageId": id]) { $1 }
        return await act("没能修改排队的消息。", applied: applied) { app in try await app.perform(body) }
    }

    // MARK: - 查找

    /// 在整条对话里查找，从新到旧；电脑上的完整记录都会查到，不限于手机已经读到的部分。
    func find(_ query: String) async throws -> TimelineHits {
        guard let app else { return TimelineHits(hits: [], total: 0) }
        return try await app.request(["method": "search", "sessionId": sessionId, "query": query], as: TimelineHits.self)
    }

    // MARK: - 这条对话

    func rename(to title: String) async -> Bool {
        let done = await act("改名失败。") { app in try await app.rename(projectId: self.projectId, sessionId: self.sessionId, to: title) }
        if done { renamed = title }
        return done
    }

    /// 电脑正在整理这条对话（压缩上下文），这期间不能发消息。
    var tidying: Bool { view?.state.kind == "maintenance" }

    /// 压缩上下文。摘要写得久时先返回 false，完成由会话状态的变化体现；失败时抛出电脑给的原因。
    func compact() async throws -> Bool {
        guard let app else { throw CancellationError() }
        return try await app.request(["method": "compact", "sessionId": sessionId], as: CompactReply.self).done
    }

    // MARK: - 文件与改动

    // 内容只留在打开它的页面里，不缓存也不写到手机上；关掉面板就没有了。
    private func files<T: Decodable>(_ method: String, _ path: String? = nil, as type: T.Type) async throws -> T {
        guard let app else { throw CancellationError() }
        var body: [String: Any] = ["method": method, "sessionId": sessionId]
        if let path { body["path"] = path }
        return try await app.request(body, as: type)
    }

    func changes() async throws -> FileChanges { try await files("changes", as: FileChanges.self) }
    func diff(of path: String) async throws -> String { try await files("changes.diff", path, as: FileDiff.self).diff }
    func directory(_ path: String, showHidden: Bool) async throws -> RemoteDirectory {
        guard let app, app.supports(.fileDetails) else { return try await files("files.list", path, as: RemoteDirectory.self) }
        return try await app.request(["method": "files.list", "sessionId": sessionId, "path": path, "showHidden": showHidden], as: RemoteDirectory.self)
    }
    func file(_ path: String) async throws -> RemoteFile { try await files("files.read", path, as: RemoteFile.self) }

    var canRevealFiles: Bool { app?.supports(.revealFile) == true }
    func revealFile(_ path: String) async throws {
        try await app?.perform(["method": "files.reveal", "sessionId": sessionId, "path": path])
    }

    /// 读取失败时保留上一次的结果：它只是附带信息，不打断对话。
    private func loadContext() async {
        guard let app, app.supports(.thinking), let next = try? await app.request(["method": "context", "sessionId": sessionId], as: SessionContext.self) else { return }
        context = next
    }

    /// 只影响这条对话，从下一次回复开始生效。
    func setThinking(_ level: String) async {
        guard let alias = view?.modelAlias, level != context?.thinking else { return }
        _ = await act("没能调整思考强度。") { app in
            _ = try await app.request(["method": "model", "sessionId": self.sessionId, "alias": alias, "thinking": level], as: ModelSwitch.self)
        }
        await loadContext()
    }

    func switchModel(to choice: ModelChoice) async {
        let switched = await act("切换模型失败。", applied: { self.view?.modelAlias == choice.alias }) { app in
            _ = try await app.request(["method": "model", "sessionId": self.sessionId, "alias": choice.alias], as: ModelSwitch.self)
        }
        if let app, switched { view = try? await app.request(["method": "open", "projectId": projectId, "sessionId": sessionId], as: RemoteView.self) }
        if switched { await loadContext() }
    }

    // MARK: - 附件

    var readyAttachments: [AttachmentRef] { attachments.compactMap { if case .ready(let ref) = $0.state { return ref } else { return nil } } }
    /// 还有没传完或失败的附件；这时不能发送，避免用户以为附件随消息发出去了。
    var attachmentsBlocked: Bool { attachments.contains { if case .ready = $0.state { return false } else { return true } } }

    /// 加入一个待发附件并开始上传；不能加入时返回原因。
    func attach(name: String, mimeType: String, data: Data, thumbnail: UIImage?) -> String? {
        if attachments.count >= Self.maxAttachments { return "最多添加 \(Self.maxAttachments) 个附件。" }
        if data.count > Self.maxAttachmentBytes { return "\(name) 超过 50 MB。" }
        if data.isEmpty { return "\(name) 是空文件。" }
        if attachments.contains(where: { $0.name == name && $0.data.count == data.count }) { return "\(name) 已经添加。" }
        // 复制一份从 0 开始索引的数据，分块时按偏移量切片。
        attachments.append(PendingAttachment(name: name, mimeType: mimeType, data: Data(data), thumbnail: thumbnail, state: .waiting))
        pumpUploads()
        return nil
    }

    /// 移除待发附件；正在上传的会取消，并请电脑丢弃已收到的部分。已上传的文件和桌面端一样留在附件存储里。
    func removeAttachment(_ id: UUID) {
        guard let item = attachments.first(where: { $0.id == id }) else { return }
        attachments.removeAll { $0.id == id }
        if case .uploading = item.state {
            uploadTask?.cancel()
            uploadTask = nil
            pumpUploads()
        }
    }

    /// 已缓存的缩略图；首帧直接显示，不先闪一下文件名。
    func cachedThumbnail(for attachment: AttachmentRef) -> UIImage? {
        app?.thumbnails.cached(ThumbnailStore.key(projectId: projectId, path: attachment.path))
    }

    /// 用户消息里图片附件的缩略图；电脑不支持或读不到时返回 nil，界面显示文件名。
    func thumbnail(for attachment: AttachmentRef) async -> UIImage? {
        guard let app, attachment.isImage else { return nil }
        let key = ThumbnailStore.key(projectId: projectId, path: attachment.path)
        if let hit = app.thumbnails.cached(key) { return hit }
        guard app.hostThumbnails, app.phase == .connected else { return nil }
        let sessionId = sessionId
        return await app.thumbnails.image(for: key) {
            do {
                let reply = try await app.request(["method": "attachment.thumbnail", "sessionId": sessionId, "path": attachment.path], as: AttachmentThumbnail.self)
                guard let data = Data(base64Encoded: reply.data) else { throw ThumbnailUnavailable() }
                return data
            } catch let failure as EngineError where !failure.outcomeUnknown && app.phase == .connected && !failure.message.contains("Session selection changed") {
                // 电脑明确拒绝（不是图片、文件已删除、无法解码）；断线、重连中尚未重新选中会话时下次再试。
                throw ThumbnailUnavailable()
            }
        }
    }

    var canOpenOriginals: Bool { app?.supports(.fullImages) == true }

    /// 分块读取图片原图；progress 是已读到的比例。只留在内存里，不写到手机上。
    func original(for attachment: AttachmentRef, progress: (Double) -> Void) async throws -> Data {
        guard let app else { throw CancellationError() }
        var data = Data()
        while true {
            try Task.checkCancellation()
            let chunk = try await app.request(["method": "attachment.read", "sessionId": sessionId, "path": attachment.path, "offset": data.count], as: ImageChunk.self)
            guard let bytes = Data(base64Encoded: chunk.data), !bytes.isEmpty else { throw EngineError(message: "没能读取原图。") }
            data.append(bytes)
            if data.count >= chunk.size { return data }
            progress(Double(data.count) / Double(chunk.size))
        }
    }

    /// 把按住说话录下的原声作为附件上传，等它传完再返回；失败时返回原因。录音临时文件随后删除。
    func attachVoiceNote(_ url: URL) async -> String? {
        defer { try? FileManager.default.removeItem(at: url) }
        guard let data = try? Data(contentsOf: url) else { return "无法读取这段录音。" }
        let stamp = DateFormatter()
        stamp.dateFormat = "yyyyMMdd-HHmmss"
        let name = "语音-\(stamp.string(from: .now)).m4a"
        if let problem = attach(name: name, mimeType: "audio/mp4", data: data, thumbnail: nil) { return problem }
        while let item = attachments.first(where: { $0.name == name }) {
            switch item.state {
            case .ready: return nil
            case .failed(let message): return "语音上传失败：\(message)"
            case .waiting, .uploading:
                try? await Task.sleep(for: .milliseconds(150))
                if Task.isCancelled { return "语音上传已取消。" }
            }
        }
        return "语音上传已取消。"
    }

    func retryAttachment(_ id: UUID) {
        guard let index = attachments.firstIndex(where: { $0.id == id }), case .failed = attachments[index].state else { return }
        attachments[index].state = .waiting
        pumpUploads()
    }

    /// 主机同一时间只接收一个上传，这里按加入顺序逐个上传。
    private func pumpUploads() {
        guard uploadTask == nil, attachments.contains(where: { $0.state == .waiting }) else { return }
        uploadTask = Task { [weak self] in
            while let self, !Task.isCancelled, let next = self.attachments.first(where: { $0.state == .waiting }) {
                await self.upload(next)
            }
            if !Task.isCancelled { self?.uploadTask = nil }
        }
    }

    private func setAttachment(_ id: UUID, _ state: PendingAttachment.State) {
        if let index = attachments.firstIndex(where: { $0.id == id }) { attachments[index].state = state }
    }

    private func upload(_ item: PendingAttachment) async {
        guard let app else { return }
        setAttachment(item.id, .uploading(0))
        var uploadId: String?
        do {
            let start = try await app.request(["method": "upload.begin", "sessionId": sessionId, "name": item.name, "mimeType": item.mimeType, "size": item.data.count], as: UploadStart.self)
            uploadId = start.uploadId
            var offset = 0
            var index = 0
            while offset < item.data.count {
                try Task.checkCancellation()
                let end = min(offset + start.chunkBytes, item.data.count)
                try await app.perform(["method": "upload.chunk", "sessionId": sessionId, "uploadId": start.uploadId, "index": index,
                                       "data": item.data.subdata(in: offset..<end).base64EncodedString()])
                offset = end
                index += 1
                setAttachment(item.id, .uploading(Double(offset) / Double(item.data.count)))
            }
            try Task.checkCancellation()
            let digest = SHA256.hash(data: item.data).map { String(format: "%02x", $0) }.joined()
            let ref = try await app.request(["method": "upload.commit", "sessionId": sessionId, "uploadId": start.uploadId, "sha256": digest], as: AttachmentRef.self)
            if let thumbnail = item.thumbnail { app.thumbnails.insert(thumbnail, for: ThumbnailStore.key(projectId: projectId, path: ref.path)) }
            setAttachment(item.id, .ready(ref))
        } catch {
            // 取消或失败都请电脑丢弃没传完的部分；电脑在换会话、断线和下一次上传开始时也会丢弃。
            if let uploadId { try? await app.perform(["method": "upload.cancel", "sessionId": sessionId, "uploadId": uploadId]) }
            if !(error is CancellationError) {
                let message = error.localizedDescription.isEmpty ? "上传失败。" : error.localizedDescription
                setAttachment(item.id, .failed(message))
                self.error = "\(item.name) 上传失败：\(message)"
            }
        }
    }

    func cancel() async {
        guard let runId = runningRunId else { return }
        _ = await act("停止失败。", applied: { self.runningRunId != runId }) { app in
            try await app.perform(["method": "cancel", "sessionId": self.sessionId, "runId": runId])
        }
    }

    func answerPermission(requestId: String, approved: Bool, action: String, scope: String?, message: String?, confirmation: String?) async {
        var body: [String: Any] = ["method": "permission", "sessionId": sessionId, "requestId": requestId, "approved": approved, "action": action]
        if let scope { body["scope"] = scope }
        if let message { body["message"] = message }
        if let confirmation { body["confirmation"] = confirmation }
        let pending = { self.allTools.contains { $0.permission?.requestId == requestId && $0.permission?.resolved == false } }
        _ = await act("授权提交失败。", applied: { !pending() }) { app in try await app.perform(body) }
    }

    func answerUserInput(tool: TimelineTool, answers: [UserInputAnswer]?) async {
        guard let runId = tool.runId else { error = "这个提问已经结束。"; return }
        let response: [String: Any]
        if let answers {
            response = ["status": "answered", "answers": answers.map { answer -> [String: Any] in
                var entry: [String: Any] = ["id": answer.id, "selected": answer.selected]
                if let text = answer.text, !text.isEmpty { entry["text"] = text }
                return entry
            }]
        } else {
            response = ["status": "skipped"]
        }
        _ = await act("回答提交失败。", applied: { !(self.allTools.first { $0.id == tool.id }?.isActive ?? false) }) { app in
            try await app.perform(["method": "answer", "sessionId": self.sessionId, "runId": runId, "toolCallId": tool.id, "response": response])
        }
    }

    /// 时间线里的全部工具，含子代理里的嵌套工具；授权卡和提问卡可能在任何一层。
    private var allTools: [TimelineTool] {
        func flatten(_ tools: [TimelineTool]) -> [TimelineTool] { tools.flatMap { [$0] + flatten($0.children ?? []) } }
        return flatten((turns ?? []).flatMap(\.tools))
    }

    /// 执行一个写操作。没收到回复时重新读取状态，`applied` 判断已经生效就当作成功、不打扰；
    /// 仍未生效才请用户再试一次。断线时等重连后的 load 刷新状态，这期间连接胶囊已在说明情况。
    private func act(_ fallback: String, applied: (() -> Bool)? = nil, _ work: (AppModel) async throws -> Void) async -> Bool {
        guard let app else { return false }
        busy = true
        error = nil
        defer { busy = false }
        do {
            try await work(app)
            return true
        } catch let failure as EngineError where failure.outcomeUnknown {
            guard app.phase == .connected else { error = "连接中断，重新连接后会刷新状态。"; return false }
            if (try? await reread()) != nil, applied?() == true { return true }
            error = "没收到电脑的确认，请再试一次。"
            return false
        } catch {
            self.error = error.localizedDescription.isEmpty ? fallback : error.localizedDescription
            return false
        }
    }
}
