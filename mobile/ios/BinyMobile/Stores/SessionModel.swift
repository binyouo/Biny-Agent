import Foundation
import Observation

/// 单个会话页的状态：读取主机投影的时间线，合并实时推送，并把发送、停止、授权、回答经引擎交给主机。
@MainActor
@Observable
final class SessionModel {
    let route: ChatRoute
    var projectId: String { route.projectId }
    var sessionId: String { route.sessionId }
    private(set) var turns: [TimelineTurn]?
    private(set) var view: RemoteView?
    private(set) var busy = false
    var error: String?
    @ObservationIgnored private weak var app: AppModel?
    @ObservationIgnored private var refreshTask: Task<Void, Never>?

    private static let terminalEvents: Set<String> = ["run.completed", "run.blocked", "run.incomplete", "run.cancelled", "run.aborted", "run.failed"]

    /// 主页的个人助手主对话不在项目列表里，不能覆盖「上次用过的项目」。
    private let remembersProject: Bool

    init(route: ChatRoute, app: AppModel, remembersProject: Bool = true) {
        self.route = route
        self.app = app
        self.remembersProject = remembersProject
    }

    var runningRunId: String? { view?.runningRunId }

    func load() async {
        guard let app else { return }
        app.activeSession = self
        if remembersProject { app.remember(projectId: projectId) }
        do {
            view = try await app.request(["method": "open", "projectId": projectId, "sessionId": sessionId], as: RemoteView.self)
            try await refresh()
        } catch { self.error = error.localizedDescription }
    }

    func detach() {
        if app?.activeSession === self { app?.activeSession = nil }
        refreshTask?.cancel()
    }

    func refresh() async throws {
        guard let app else { return }
        turns = try await app.request(["method": "timeline", "sessionId": sessionId, "turns": 20], as: TimelinePage.self).turns
    }

    func apply(view next: RemoteView, event: String?) {
        guard next.sessionId == sessionId else { return }
        view = next
        // 回合结束后以落盘结果为准重读一次，合并实时投影与历史的身份差异。
        if let event, Self.terminalEvents.contains(event), refreshTask == nil {
            refreshTask = Task { [weak self] in
                try? await Task.sleep(for: .milliseconds(300))
                try? await self?.refresh()
                self?.refreshTask = nil
            }
        }
    }

    /// 与 src/desktop/renderer/src/remoteClient/remoteTurns.ts 相同：按 id 或用户消息 id 替换同一回合。
    func apply(turn: TimelineTurn, sessionId: String) {
        guard sessionId == self.sessionId else { return }
        var current = turns ?? []
        if let index = current.firstIndex(where: { $0.id == turn.id || (turn.userMessageId != nil && $0.userMessageId == turn.userMessageId) }) {
            current[index] = turn
        } else {
            current.append(turn)
        }
        turns = current
    }

    func send(_ text: String) async -> Bool {
        await act("发送失败；结果未知时请先确认会话记录再重发。") { app in
            try await app.perform(["method": "send", "sessionId": self.sessionId, "text": text])
        }
    }

    /// 切换本会话的模型；成功后主机推送的新状态会更新标题胶囊里的模型名。
    func switchModel(to choice: ModelChoice) async {
        _ = await act("切换模型失败。") { app in
            _ = try await app.request(["method": "model", "sessionId": self.sessionId, "alias": choice.alias], as: ModelSwitch.self)
        }
        if let app, error == nil { view = try? await app.request(["method": "open", "projectId": projectId, "sessionId": sessionId], as: RemoteView.self) }
    }

    func cancel() async {
        guard let runId = runningRunId else { return }
        _ = await act("停止失败；请刷新确认状态。") { app in
            try await app.perform(["method": "cancel", "sessionId": self.sessionId, "runId": runId])
        }
    }

    /// 与桌面授权卡相同的四种处理；确认词与记住范围由主机校验。
    func answerPermission(requestId: String, approved: Bool, action: String, scope: String?, message: String?, confirmation: String?) async {
        var body: [String: Any] = ["method": "permission", "sessionId": sessionId, "requestId": requestId, "approved": approved, "action": action]
        if let scope { body["scope"] = scope }
        if let message { body["message"] = message }
        if let confirmation { body["confirmation"] = confirmation }
        _ = await act("授权提交失败；请刷新确认状态。") { app in try await app.perform(body) }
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
        _ = await act("回答提交失败；请刷新确认状态。") { app in
            try await app.perform(["method": "answer", "sessionId": self.sessionId, "runId": runId, "toolCallId": tool.id, "response": response])
        }
    }

    private func act(_ fallback: String, _ work: (AppModel) async throws -> Void) async -> Bool {
        guard let app else { return false }
        busy = true
        error = nil
        defer { busy = false }
        do { try await work(app); return true }
        catch { self.error = error.localizedDescription.isEmpty ? fallback : error.localizedDescription; return false }
    }
}
