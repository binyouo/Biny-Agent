import CryptoKit
import Foundation
import Observation
import UIKit

struct UnconfirmedSend: Identifiable, Equatable {
    enum State: Equatable { case checking, notSent }
    var item: OutboxItem
    var state: State
    var id: String { item.id }
    var text: String { item.text }
    var attachments: [AttachmentRef] { item.attachments }
}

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

struct DraftRequest: Equatable {
    let id = UUID()
    let text: String
    let quoting: Bool
}

@MainActor
@Observable
final class SessionModel {
    let route: ChatRoute
    var projectId: String { route.projectId }
    var sessionId: String { route.sessionId }
    private(set) var turns: [TimelineTurn]?
    private(set) var hasEarlier = false
    private(set) var loadingEarlier = false
    private(set) var attachments: [PendingAttachment] = []
    private(set) var view: RemoteView?
    private(set) var busy = false
    var error: String?
    private(set) var openGeneration = 0
    private(set) var sentCount = 0
    private(set) var unconfirmed: [UnconfirmedSend] = []
    private(set) var draftRequest: DraftRequest?
    @ObservationIgnored private weak var app: AppModel?
    @ObservationIgnored private var refreshTask: Task<Void, Never>?
    @ObservationIgnored private var uploadTask: Task<Void, Never>?

    nonisolated static let maxAttachments = 8
    nonisolated static let maxAttachmentBytes = 50 * 1024 * 1024

    private static let terminalEvents: Set<String> = ["run.completed", "run.blocked", "run.incomplete", "run.cancelled", "run.aborted", "run.failed"]

    private let remembersProject: Bool
    let computerId: String
    private static let autoResends = 2

    init(route: ChatRoute, app: AppModel, remembersProject: Bool = true) {
        self.route = route
        self.app = app
        self.remembersProject = remembersProject
        computerId = app.currentId ?? ""
        unconfirmed = LocalState.outbox(computerId: computerId, sessionId: route.sessionId).map { UnconfirmedSend(item: $0, state: .checking) }
    }

    var savedDraft: String? { LocalState.draft(computerId: computerId, sessionId: sessionId) }

    func saveDraft(_ text: String) {
        LocalState.setDraft(text, computerId: computerId, sessionId: sessionId)
    }

    var runningRunId: String? { view?.runningRunId }

    func requestDraft(_ text: String, quoting: Bool) {
        draftRequest = DraftRequest(text: text, quoting: quoting)
    }

    func load() async {
        guard let app else { return }
        app.activeSession = self
        if remembersProject { app.remember(projectId: projectId) }
        do {
            try await reread()
            error = nil
            confirmSends()
            pumpUploads()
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
        for index in attachments.indices { if case .uploading = attachments[index].state { attachments[index].state = .waiting } }
    }

    private func markSeen() {
        guard turns != nil else { return }
        LocalState.markRead(computerId: computerId, sessionId: sessionId)
        if let last = turns?.last(where: { !$0.assistant.isEmpty && !$0.isRunning }) { LocalState.setSeenReply(last.id, computerId: computerId, sessionId: sessionId) }
    }

    var unseenReplyTurnId: String? {
        guard let turns, let seen = LocalState.seenReply(computerId: computerId, sessionId: sessionId),
              let index = turns.firstIndex(where: { $0.id == seen }) else { return nil }
        return turns[(index + 1)...].first { !$0.assistant.isEmpty }?.id
    }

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

    func loadEarlier() async {
        guard let app, hasEarlier, !loadingEarlier, let oldest = turns?.first else { return }
        loadingEarlier = true
        defer { loadingEarlier = false }
        do {
            let page = try await app.request(["method": "timeline", "sessionId": sessionId, "turns": 20, "before": oldest.userMessageId ?? oldest.id], as: TimelinePage.self)
            guard let current = turns, current.first?.id == oldest.id else { return }
            turns = TimelineMerge.earlier(page.turns, before: current)
            hasEarlier = page.hasEarlier ?? false
        } catch where error.localizedDescription.contains("Earlier turns changed") {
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
        if let requestId = next.state.pendingPermission?.requestId { app?.sessionNeedsYou(self, key: "permission:\(requestId)", body: "等你授权") }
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
            if let finishedRun { self.app?.turnFinished(in: self, runId: finishedRun) }
        }
    }

    func apply(turn: TimelineTurn, sessionId: String) {
        guard sessionId == self.sessionId else { return }
        turns = TimelineMerge.upsert(turn, into: turns ?? [])
        func questions(_ tools: [TimelineTool]) -> [TimelineTool] { tools.flatMap { ($0.tool == "AskUserQuestion" && $0.isActive ? [$0] : []) + questions($0.children ?? []) } }
        for tool in questions(turn.tools) { app?.sessionNeedsYou(self, key: "question:\(tool.id)", body: "等你回答") }
    }

    func send(_ text: String, includeAttachments: Bool = false) async -> Bool {
        let item = OutboxItem(id: UUID().uuidString.lowercased(), text: text, attachments: includeAttachments ? readyAttachments : [], at: .now, attempts: 0)
        let sent = {
            self.attachments.removeAll { pending in if case .ready(let ref) = pending.state { return item.attachments.contains(ref) } else { return false } }
            LocalState.remember(text)
        }
        LocalState.upsertOutbox(item, computerId: computerId, sessionId: sessionId)
        switch await deliver(item.text, attachments: item.attachments, id: item.id) {
        case .sent:
            forgetSend(item.id)
            sent()
            sentCount += 1
            return true
        case .unknown:
            sent()
            unconfirmed.append(UnconfirmedSend(item: item, state: .checking))
            sentCount += 1
            await checkSends()
            return true
        case .failed:
            forgetSend(item.id)
            return false
        }
    }

    func resend(_ item: UnconfirmedSend) async {
        guard let index = unconfirmed.firstIndex(where: { $0.id == item.id }) else { return }
        unconfirmed[index].state = .checking
        switch await deliver(item.text, attachments: item.attachments, id: item.id) {
        case .sent:
            forgetSend(item.id)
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

    func edit(_ item: UnconfirmedSend) {
        forgetSend(item.id)
        requestDraft(item.text, quoting: false)
    }

    private func forgetSend(_ id: String) {
        unconfirmed.removeAll { $0.id == id }
        LocalState.removeOutbox(id: id, computerId: computerId, sessionId: sessionId)
    }

    private enum Delivery { case sent, unknown, failed }

    private func deliver(_ text: String, attachments: [AttachmentRef], id: String) async -> Delivery {
        guard let app else { return .failed }
        busy = true
        error = nil
        defer { busy = false }
        var body: [String: Any] = ["method": "send", "sessionId": sessionId, "text": text]
        if !attachments.isEmpty { body["attachments"] = attachments.map(\.body) }
        do {
            try await app.perform(body, id: id)
            return .sent
        } catch let failure as EngineError where failure.outcomeUnknown {
            return .unknown
        } catch {
            self.error = error.localizedDescription.isEmpty ? "发送失败。" : error.localizedDescription
            return .failed
        }
    }

    private func checkSends() async {
        guard !unconfirmed.isEmpty, app?.phase == .connected else { return }
        do {
            try await reread()
            confirmSends()
        } catch {}
    }

    private func confirmSends() {
        guard !unconfirmed.isEmpty else { return }
        let delivered = Set((turns ?? []).compactMap(\.userMessageId)).union((view?.queued ?? []).map(\.messageId))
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

    func switchModel(to choice: ModelChoice) async {
        let switched = await act("切换模型失败。", applied: { self.view?.modelAlias == choice.alias }) { app in
            _ = try await app.request(["method": "model", "sessionId": self.sessionId, "alias": choice.alias], as: ModelSwitch.self)
        }
        if let app, switched { view = try? await app.request(["method": "open", "projectId": projectId, "sessionId": sessionId], as: RemoteView.self) }
    }

    var readyAttachments: [AttachmentRef] { attachments.compactMap { if case .ready(let ref) = $0.state { return ref } else { return nil } } }
    var attachmentsBlocked: Bool { attachments.contains { if case .ready = $0.state { return false } else { return true } } }

    func attach(name: String, mimeType: String, data: Data, thumbnail: UIImage?) -> String? {
        if attachments.count >= Self.maxAttachments { return "最多添加 \(Self.maxAttachments) 个附件。" }
        if data.count > Self.maxAttachmentBytes { return "\(name) 超过 50 MB。" }
        if data.isEmpty { return "\(name) 是空文件。" }
        if attachments.contains(where: { $0.name == name && $0.data.count == data.count }) { return "\(name) 已经添加。" }
        attachments.append(PendingAttachment(name: name, mimeType: mimeType, data: Data(data), thumbnail: thumbnail, state: .waiting))
        pumpUploads()
        return nil
    }

    func removeAttachment(_ id: UUID) {
        guard let item = attachments.first(where: { $0.id == id }) else { return }
        attachments.removeAll { $0.id == id }
        if case .uploading = item.state {
            uploadTask?.cancel()
            uploadTask = nil
            pumpUploads()
        }
    }

    func cachedThumbnail(for attachment: AttachmentRef) -> UIImage? {
        app?.thumbnails.cached(ThumbnailStore.key(projectId: projectId, path: attachment.path))
    }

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
                throw ThumbnailUnavailable()
            }
        }
    }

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

    private var allTools: [TimelineTool] {
        func flatten(_ tools: [TimelineTool]) -> [TimelineTool] { tools.flatMap { [$0] + flatten($0.children ?? []) } }
        return flatten((turns ?? []).flatMap(\.tools))
    }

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
