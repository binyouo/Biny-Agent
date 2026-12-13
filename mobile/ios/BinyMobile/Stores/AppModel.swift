import Foundation
import Observation
import UIKit

struct PairedComputer: Codable, Identifiable, Hashable {
    let id: String
    var name: String
    var link: String
    var relayHost: String
    let pairedAt: Date
}

/// 页面路由：主页是根，会话列表和对话依次压栈。
enum Route: Hashable {
    case sessions
    case chat(ChatRoute)
}

struct ChatRoute: Hashable {
    let projectId: String
    let projectName: String
    let sessionId: String
    let title: String
    /// 从会话列表的某一行进入；只有这时对话页才从那一行放大展开，其它入口没有可对应的来源。
    var fromSessionRow = false
}

@MainActor
@Observable
final class AppModel {
    enum Phase: Equatable {
        case idle
        case connecting
        case connected
        case disconnected(String)
    }

    private(set) var phase: Phase = .idle
    private(set) var computers: [PairedComputer] = []
    private(set) var currentId: String?
    private(set) var recovering = false
    private(set) var autoRetrying = false
    private(set) var connectionGeneration = 0
    var pairError: String?
    var path: [Route] = []
    var pendingModel: ModelChoice?
    /// 主机上正在运行的对话；连接后读取一次，之后由主机在变化时推送整份列表。nil 表示还没读到。
    private(set) var runningTasks: [RunningTask]?
    private(set) var loadedEngine: RemoteEngine?
    private var engine: RemoteEngine {
        if let loadedEngine { return loadedEngine }
        let engine = RemoteEngine()
        engine.onEvent = { [weak self] event in self?.handle(event) }
        loadedEngine = engine
        return engine
    }
    @ObservationIgnored let notifier = Notifier()
    @ObservationIgnored private var notificationGate = NotificationGate()
    /// 场景是否在前台；由根视图按 scenePhase 更新，决定正在看的对话是否需要通知。
    @ObservationIgnored var foreground = true
    /// 主页个人助手主对话的会话 ID；点开它的通知时回到主页，而不是另开一页。
    var personalSessionId: String?
    private(set) var personalRevision = 0
    /// 当前电脑能为历史附件图片生成缩略图；不支持时用户气泡里的历史图片只显示文件名。
    private(set) var hostThumbnails = false
    /// 当前电脑能用 WebRTC 发送实时画面与电脑声音；不支持时「电脑」面板逐帧显示截图。
    private(set) var hostScreenRtc = false
    /// 当前电脑提供个人助手的「今日」「例行任务」；旧版电脑不支持时这两页只显示说明。
    private(set) var hostPersonalPages = false
    /// 个人助手的汇总；连接后和这两页出现时读取，操作后刷新。nil 表示还没读到。
    private(set) var personalOverview: PersonalOverview?
    /// 个人助手的安静时段和回执表情；安静时段里手机不发通知。
    private(set) var personalNotices: PersonalNoticeSettings?
    /// 当前连接直连电脑（同一局域网或 Tailscale），没有经过中继。
    private(set) var direct = false
    /// 同网时直连电脑；关掉后始终经中继。
    var preferDirect = UserDefaults.standard.object(forKey: AppModel.directKey) as? Bool ?? true {
        didSet {
            guard preferDirect != oldValue else { return }
            UserDefaults.standard.set(preferDirect, forKey: Self.directKey)
            if phase == .connected { Task { await reconnect() } }
        }
    }
    @ObservationIgnored private let network = NetworkWatcher()
    /// 用户气泡里图片附件的缩略图缓存：本机上传时的预览与向电脑读取的缩略图。
    @ObservationIgnored let thumbnails = ThumbnailStore()
    @ObservationIgnored weak var activeSession: SessionModel?
    @ObservationIgnored weak var activeScreen: ScreenModel?
    @ObservationIgnored private var connectingLink: String?
    @ObservationIgnored private var retryIndex = 0
    @ObservationIgnored private var retryTask: Task<Void, Never>?

    /// 断线后自动重连的退避间隔；网络切换或中继短暂抖动通常在前几次内恢复，用完后停下等用户或回到前台再连。
    private static let retryDelays: [Duration] = [.milliseconds(500), .milliseconds(700), .seconds(1), .seconds(1), .seconds(2), .seconds(3)]
    /// 每次连接（含握手）的等待上限按尝试次数放宽：首次 10 秒，之后 20、30 秒，弱网也有机会连上。
    private static let connectTimeouts: [Duration] = [.seconds(10), .seconds(20), .seconds(30)]
    /// 连接期间由引擎每 20 秒探测一次；回到前台时只等 5 秒，尽快发现后台期间断掉的通道。
    private static let wakeProbeTimeout: Duration = .seconds(5)

    private static let computersKey = "computers"
    private static let currentKey = "currentComputer"
    private static let deviceKey = "deviceId"
    private static let directKey = "relay.preferDirect"

    init() {
        Keychain.remove("pairing")
        if let raw = Keychain.string(Self.computersKey), let saved = try? JSONDecoder().decode([PairedComputer].self, from: Data(raw.utf8)) {
            computers = saved
        }
        currentId = Keychain.string(Self.currentKey).flatMap { id in computers.contains { $0.id == id } ? id : nil } ?? computers.first?.id
        network.onChange = { [weak self] state in
            guard let engine = self?.loadedEngine else { return }
            Task { _ = try? await engine.send(["type": "network", "network": state.body]) }
        }
        notifier.onOpen = { [weak self] route in self?.open(route) }
    }

    var hasHost: Bool { !computers.isEmpty }
    var current: PairedComputer? { computers.first { $0.id == currentId } }

    func start() async {
        guard phase == .idle, let current else { return }
        await connect(current.link)
    }

    func connect(_ link: String) async {
        cancelRetry()
        phase = .connecting
        pairError = nil
        connectingLink = link
        let timeout = Self.connectTimeouts[min(retryIndex, Self.connectTimeouts.count - 1)]
        var command: [String: Any] = ["type": "connect", "link": link, "device": deviceInfo(), "timeoutMs": Int(timeout.components.seconds * 1000), "direct": preferDirect]
        if let id = computers.first(where: { $0.link == link })?.id, let lan = LocalState.lan(computerId: id) { command["lan"] = lan.foundationValue }
        if let state = network.current { command["network"] = state.body }
        do {
            _ = try await engine.send(command)
        } catch {
            // 被更新的连接请求取代：当前状态归那次请求管，这里不改动也不安排重连。
            if (error as? EngineError)?.superseded == true { return }
            let message = error.localizedDescription
            if hasHost {
                phase = .disconnected(message)
                // 换了配对码时重试只会得到同样的结果，停下等用户重新扫码。
                if (error as? EngineError)?.pairingReplaced == true {
                    recovering = false
                    cancelRetry()
                    return
                }
                recovering = true
                scheduleRetry()
            } else {
                phase = .idle
                pairError = message
            }
        }
    }

    func reconnect() async {
        guard let current else { phase = .idle; return }
        retryIndex = 0
        recovering = true
        await connect(current.link)
    }

    /// 回到前台、下拉刷新等时机调用：断开时立即重连；显示已连接时先确认通道还通，
    /// 网络切换或后台期间 socket 可能半开却收不到断开通知，不通就立即重连。
    func resumeIfNeeded() {
        switch phase {
        case .disconnected:
            Task { await reconnect() }
        case .connected:
            Task {
                if await engine.probe(timeout: Self.wakeProbeTimeout) { try? await refreshRunning() }
                else if phase != .connecting { await reconnect() }
            }
        case .connecting, .idle:
            break
        }
    }

    func switchTo(_ computer: PairedComputer) async {
        guard computer.id != currentId || phase != .connected else { return }
        if computer.id != currentId { thumbnails.removeAll() }
        recovering = false
        runningTasks = nil
        path = []
        pendingModel = nil
        currentId = computer.id
        Keychain.set(computer.id, for: Self.currentKey)
        await connect(computer.link)
    }

    func forget(_ computer: PairedComputer) async {
        computers.removeAll { $0.id == computer.id }
        saveComputers()
        LocalState.forget(computerId: computer.id)
        guard computer.id == currentId else { return }
        thumbnails.removeAll()
        cancelRetry()
        recovering = false
        _ = try? await engine.send(["type": "disconnect"])
        runningTasks = nil
        path = []
        pendingModel = nil
        currentId = nil
        Keychain.remove(Self.currentKey)
        phase = .idle
        if let next = computers.first { await switchTo(next) }
    }

    /// 只读请求没有副作用，没收到回复时可以直接再读，界面不提「结果未知」。
    private static let reads: Set<String> = ["projects", "sessions", "recent", "models", "running", "personal", "personal.overview", "open", "timeline", "history", "attachment.thumbnail"]

    /// `id` 由调用方指定时可在事后核对写操作的结果：发送消息时它就是消息和运行的 ID。
    func request<T: Decodable>(_ body: [String: Any], as type: T.Type, id: String? = nil) async throws -> T {
        try await send(body, id: id).decode(T.self)
    }

    func perform(_ body: [String: Any], id: String? = nil) async throws {
        _ = try await send(body, id: id)
    }

    private func send(_ body: [String: Any], id: String?) async throws -> JSONValue {
        var command: [String: Any] = ["type": "request", "request": body]
        if let id { command["requestId"] = id }
        do {
            return try await engine.send(command)
        } catch let error as EngineError where error.outcomeUnknown && phase == .connected && Self.reads.contains(body["method"] as? String ?? "") {
            // 没回复时引擎已经探测过通道；仍显示已连接说明通道可用，只是这次慢了，再读一次。
            return try await engine.send(command)
        }
    }

    func recent(pinned: Bool) async throws -> [RemoteSession] {
        try await request(["method": "recent", "pinned": pinned], as: RecentSessions.self).items
    }

    func setPinned(_ session: RemoteSession, _ pinned: Bool) async throws {
        try await perform(["method": "pin", "projectId": session.projectId, "sessionId": session.id, "pinned": pinned])
    }

    func delete(_ session: RemoteSession) async throws {
        try await perform(["method": "delete", "projectId": session.projectId, "sessionId": session.id])
    }

    /// 读取运行中列表；主机从此开始在列表变化时推送。换了电脑后到达的旧结果丢弃。
    func refreshRunning() async throws {
        let generation = connectionGeneration
        let items = try await request(["method": "running"], as: RunningList.self).items
        if generation == connectionGeneration { runningTasks = items }
    }

    /// 等你授权或回答、且不是当前页面那条对话的第一项；各页在底部输入框上方提醒。
    func attention(excluding sessionId: String?) -> RunningTask? {
        runningTasks?.first { $0.waiting && $0.sessionId != sessionId }
    }

    func models(projectId: String) async throws -> [ModelChoice] {
        try await request(["method": "models", "projectId": projectId], as: ModelList.self).items
    }

    func defaultProject() async throws -> RemoteProject {
        let projects = try await request(["method": "projects"], as: ProjectList.self).items
        let remembered = currentId.flatMap { UserDefaults.standard.string(forKey: "lastProject.\($0)") }
        guard let project = projects.first(where: { $0.id == remembered }) ?? projects.first else {
            throw EngineError(message: "电脑上还没有项目，请先在电脑上的 Biny 里打开一个项目。")
        }
        return project
    }

    func remember(projectId: String) {
        guard let currentId else { return }
        UserDefaults.standard.set(projectId, forKey: "lastProject.\(currentId)")
    }

    func newConversation(in project: RemoteProject? = nil) async throws -> ChatRoute {
        let target: RemoteProject
        if let project { target = project } else { target = try await defaultProject() }
        let view = try await request(["method": "create", "projectId": target.id], as: RemoteView.self)
        if let model = pendingModel, model.alias != view.modelAlias {
            _ = try await request(["method": "model", "sessionId": view.sessionId, "alias": model.alias], as: ModelSwitch.self)
        }
        pendingModel = nil
        remember(projectId: target.id)
        return ChatRoute(projectId: target.id, projectName: target.name, sessionId: view.sessionId, title: "新对话")
    }

    // MARK: - 个人助手

    /// 读汇总；换了电脑后到达的旧结果丢弃。
    func refreshPersonal() async throws {
        guard hostPersonalPages else { return }
        let generation = connectionGeneration
        let overview = try await request(["method": "personal.overview"], as: PersonalOverview.self)
        if generation == connectionGeneration { personalOverview = overview }
    }

    /// 批准或拒绝、停下后台运行、立即运行 / 暂停 / 恢复 / 删除例行任务；做完刷新汇总。
    func personalAct(_ action: [String: Any]) async throws {
        defer { Task { try? await refreshPersonal() } }
        try await perform(["method": "personal.action", "action": action])
    }

    func personalPreferences(add: String? = nil, remove: String? = nil) async throws -> [PersonalPreference] {
        var body: [String: Any] = ["method": "personal.preferences"]
        if let add { body["add"] = add }
        if let remove { body["remove"] = remove }
        return try await request(body, as: PersonalPreferenceList.self).items
    }

    /// 改安静时段或回执表情；quietHours 传 .some(nil) 表示关闭。
    func updatePersonalNotices(quietHours: PersonalQuietHours?? = nil, receiptEmoji: String?? = nil) async throws {
        var body: [String: Any] = ["method": "personal.settings"]
        if let quietHours { body["quietHours"] = quietHours.map { ["start": $0.start, "end": $0.end] } ?? NSNull() }
        if let receiptEmoji { body["receiptEmoji"] = receiptEmoji ?? NSNull() }
        personalNotices = try await request(body, as: PersonalNoticeSettings.self)
    }

    private func loadPersonalNotices() async {
        guard hostPersonalPages else { personalNotices = nil; return }
        if let value = try? await request(["method": "personal.settings"], as: PersonalNoticeSettings.self) { personalNotices = value }
    }

    // MARK: - 通知

    /// 点开通知：个人助手主对话回到主页，其它对话打开对应会话页；已经在那一页时不重复压栈。
    func open(_ route: ChatRoute) {
        if route.sessionId == personalSessionId { path = []; return }
        if case .chat(let current)? = path.last, current.sessionId == route.sessionId { return }
        path = [.chat(route)]
    }

    /// 是否提醒由 NotificationGate 判定：同一事件只处理一次，前台正停在这条对话上时不提醒，之后也不补发。
    private func notify(key: String, route: ChatRoute, title: String, body: String) {
        guard notificationGate.admit(key, sessionId: route.sessionId, foreground: foreground, viewingSessionId: activeSession?.sessionId) else { return }
        // 安静时段只记下不打扰：结果照常在主对话和「今日」里，只是不弹通知。
        if personalNotices?.quietHours?.contains() == true { return }
        notifier.post(id: key, route: route, title: title, body: body)
    }

    /// 当前所选会话的一轮结束（含定时触发的轮次）；通知里带上回复开头。
    func turnFinished(in session: SessionModel, runId: String) {
        let last = session.turns?.last
        let reply = (last?.assistant ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        // 正在看这条对话时按设置朗读回复；后台时只通知。
        if foreground, activeSession === session, VoiceSettings.readReplies, last?.automated != true { VoiceSettings.speak(reply) }
        notify(key: "done:\(runId)", route: session.route, title: last?.automated == true ? "\(session.route.title) · 定时触发" : session.route.title,
               body: reply.isEmpty ? "这一轮已结束。" : String(reply.prefix(160)))
    }

    func sessionNeedsYou(_ session: SessionModel, key: String, body: String) {
        notify(key: key, route: session.route, title: session.route.title, body: body)
    }

    /// 其它对话的一轮结束或转为等待，由运行中列表的变化推出。
    private func notifyRunningChanges(from previous: [RunningTask], to items: [RunningTask]) {
        for change in NotificationGate.runningChanges(from: previous, to: items, activeSessionId: activeSession?.sessionId) {
            switch change {
            case .finished(let old):
                notify(key: "done:\(old.runId)", route: old.route, title: old.title, body: "\(old.projectName) · 这一轮已结束。")
            case .waiting(let item):
                // 每次转为等待都是一次新的请求，各自提醒。
                notify(key: "waiting:\(item.runId):\(UUID().uuidString)", route: item.route, title: item.title, body: "\(item.projectName) · \(item.status)")
            }
        }
    }

    private func handle(_ event: EngineEvent) {
        switch event {
        case .connected(let hostName, let relayHost, let link, let attachmentThumbnails, let screenRtc, let personalPages, let direct):
            record(link: link, requested: connectingLink, hostName: hostName, relayHost: relayHost)
            hostThumbnails = attachmentThumbnails
            hostScreenRtc = screenRtc
            if hostPersonalPages != personalPages { personalOverview = nil }
            hostPersonalPages = personalPages
            self.direct = direct
            connectionGeneration += 1
            cancelRetry()
            retryIndex = 0
            recovering = false
            phase = .connected
            if let session = activeSession { Task { await session.load() } }
            Task { try? await refreshRunning() }
            Task { await loadPersonalNotices() }
            notifier.requestAuthorizationIfNeeded()
        case .closed(let reason):
            if phase == .connected {
                phase = .disconnected(reason ?? "与电脑的连接已断开。")
                recovering = true
                retryIndex = 0
                scheduleRetry()
            }
            activeScreen?.connectionClosed()
        case .update(let view, let event):
            activeSession?.apply(view: view, event: event)
        case .turn(let sessionId, let turn):
            activeSession?.apply(turn: turn, sessionId: sessionId)
        case .reactions(let sessionId, let messageId, let reactions):
            activeSession?.apply(reactions: reactions, messageId: messageId, sessionId: sessionId)
        case .screen(let push):
            activeScreen?.receive(push)
        case .lan(let candidates):
            if let currentId { LocalState.setLan(candidates, computerId: currentId) }
        case .personalNotice(let project, let session, let run):
            if activeSession?.sessionId != session {
                let route = ChatRoute(projectId: project, projectName: "个人助手", sessionId: session, title: "个人助手")
                notify(key: "done:\(run)", route: route, title: route.title, body: "有新的后台结果。")
            }
            if personalOverview != nil { Task { try? await refreshPersonal() } }
        case .personalChanged:
            personalRevision += 1
            Task { await loadPersonalNotices(); try? await refreshPersonal() }
        case .running(let items):
            if let previous = runningTasks { notifyRunningChanges(from: previous, to: items) }
            runningTasks = items
            // 个人助手的后台会话开始或结束时运行中列表会变，顺带刷新「今日」「例行任务」。
            if personalOverview != nil { Task { try? await refreshPersonal() } }
        }
    }

    private func scheduleRetry() {
        retryTask?.cancel()
        guard retryIndex < Self.retryDelays.count, let link = current?.link else {
            retryTask = nil
            autoRetrying = false
            return
        }
        let delay = Self.retryDelays[retryIndex]
        retryIndex += 1
        autoRetrying = true
        retryTask = Task { [weak self] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled, let self, case .disconnected = self.phase else { return }
            self.retryTask = nil
            await self.connect(link)
        }
    }

    private func cancelRetry() {
        retryTask?.cancel()
        retryTask = nil
        autoRetrying = false
    }

    private func record(link: String, requested: String?, hostName: String?, relayHost: String) {
        let name = hostName ?? relayHost
        if let index = computers.firstIndex(where: { $0.link == link || $0.link == requested }) ?? computers.firstIndex(where: { $0.name == name && $0.relayHost == relayHost }) {
            computers[index].link = link
            computers[index].name = name
            computers[index].relayHost = relayHost
            currentId = computers[index].id
        } else {
            let computer = PairedComputer(id: UUID().uuidString, name: name, link: link, relayHost: relayHost, pairedAt: .now)
            computers.append(computer)
            currentId = computer.id
        }
        saveComputers()
        if let currentId { Keychain.set(currentId, for: Self.currentKey) }
    }

    private func saveComputers() {
        guard let data = try? JSONEncoder().encode(computers) else { return }
        if computers.isEmpty { Keychain.remove(Self.computersKey) } else { Keychain.set(String(decoding: data, as: UTF8.self), for: Self.computersKey) }
    }

    private func deviceInfo() -> [String: Any] {
        let id: String
        if let saved = Keychain.string(Self.deviceKey) { id = saved }
        else { id = UUID().uuidString.lowercased(); Keychain.set(id, for: Self.deviceKey) }
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
        let name = UIDevice.current.name.trimmingCharacters(in: .whitespacesAndNewlines)
        return ["id": id, "name": String((name.isEmpty ? UIDevice.current.model : name).prefix(80)), "app": "Biny iOS \(version)"]
    }
}
