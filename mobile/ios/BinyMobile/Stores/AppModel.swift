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

enum Route: Hashable {
    case sessions
    case chat(ChatRoute)
}

struct ChatRoute: Hashable {
    let projectId: String
    let projectName: String
    let sessionId: String
    let title: String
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
    private(set) var runningTasks: [RunningTask]?
    let engine = RemoteEngine()
    @ObservationIgnored let notifier = Notifier()
    @ObservationIgnored private var notificationGate = NotificationGate()
    @ObservationIgnored var foreground = true
    @ObservationIgnored var personalSessionId: String?
    private(set) var hostThumbnails = false
    private(set) var hostScreenRtc = false
    private(set) var direct = false
    var preferDirect = UserDefaults.standard.object(forKey: AppModel.directKey) as? Bool ?? true {
        didSet {
            guard preferDirect != oldValue else { return }
            UserDefaults.standard.set(preferDirect, forKey: Self.directKey)
            if phase == .connected { Task { await reconnect() } }
        }
    }
    @ObservationIgnored private let network = NetworkWatcher()
    @ObservationIgnored let thumbnails = ThumbnailStore()
    @ObservationIgnored weak var activeSession: SessionModel?
    @ObservationIgnored weak var activeScreen: ScreenModel?
    @ObservationIgnored private var connectingLink: String?
    @ObservationIgnored private var retryIndex = 0
    @ObservationIgnored private var retryTask: Task<Void, Never>?

    private static let retryDelays: [Duration] = [.milliseconds(500), .milliseconds(700), .seconds(1), .seconds(1), .seconds(2), .seconds(3)]
    private static let connectTimeouts: [Duration] = [.seconds(10), .seconds(20), .seconds(30)]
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
        engine.onEvent = { [weak self] event in self?.handle(event) }
        network.onChange = { [weak self] state in
            Task { _ = try? await self?.engine.send(["type": "network", "network": state.body]) }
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
            if (error as? EngineError)?.superseded == true { return }
            let message = error.localizedDescription
            if hasHost {
                phase = .disconnected(message)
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

    private static let reads: Set<String> = ["projects", "sessions", "recent", "models", "running", "personal", "open", "timeline", "history", "attachment.thumbnail"]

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

    func refreshRunning() async throws {
        let generation = connectionGeneration
        let items = try await request(["method": "running"], as: RunningList.self).items
        if generation == connectionGeneration { runningTasks = items }
    }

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

    func open(_ route: ChatRoute) {
        if route.sessionId == personalSessionId { path = []; return }
        if case .chat(let current)? = path.last, current.sessionId == route.sessionId { return }
        path = [.chat(route)]
    }

    private func notify(key: String, route: ChatRoute, title: String, body: String) {
        guard notificationGate.admit(key, sessionId: route.sessionId, foreground: foreground, viewingSessionId: activeSession?.sessionId) else { return }
        notifier.post(id: key, route: route, title: title, body: body)
    }

    func turnFinished(in session: SessionModel, runId: String) {
        let last = session.turns?.last
        let reply = (last?.assistant ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if foreground, activeSession === session, VoiceSettings.readReplies, last?.automated != true { VoiceSettings.speak(reply) }
        notify(key: "done:\(runId)", route: session.route, title: last?.automated == true ? "\(session.route.title) · 定时触发" : session.route.title,
               body: reply.isEmpty ? "这一轮已结束。" : String(reply.prefix(160)))
    }

    func sessionNeedsYou(_ session: SessionModel, key: String, body: String) {
        notify(key: key, route: session.route, title: session.route.title, body: body)
    }

    private func notifyRunningChanges(from previous: [RunningTask], to items: [RunningTask]) {
        for change in NotificationGate.runningChanges(from: previous, to: items, activeSessionId: activeSession?.sessionId) {
            switch change {
            case .finished(let old):
                notify(key: "done:\(old.runId)", route: old.route, title: old.title, body: "\(old.projectName) · 这一轮已结束。")
            case .waiting(let item):
                notify(key: "waiting:\(item.runId):\(UUID().uuidString)", route: item.route, title: item.title, body: "\(item.projectName) · \(item.status)")
            }
        }
    }

    private func handle(_ event: EngineEvent) {
        switch event {
        case .connected(let hostName, let relayHost, let link, let attachmentThumbnails, let screenRtc, let direct):
            record(link: link, requested: connectingLink, hostName: hostName, relayHost: relayHost)
            hostThumbnails = attachmentThumbnails
            hostScreenRtc = screenRtc
            self.direct = direct
            connectionGeneration += 1
            cancelRetry()
            retryIndex = 0
            recovering = false
            phase = .connected
            if let session = activeSession { Task { await session.load() } }
            Task { try? await refreshRunning() }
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
        case .screen(let push):
            activeScreen?.receive(push)
        case .lan(let candidates):
            if let currentId { LocalState.setLan(candidates, computerId: currentId) }
        case .running(let items):
            if let previous = runningTasks { notifyRunningChanges(from: previous, to: items) }
            runningTasks = items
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
