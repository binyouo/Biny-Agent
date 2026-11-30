import Foundation
import Observation
import UIKit

/// 一台配对过的电脑。配对链接相当于访问钥匙，整份列表只存在钥匙串里。
struct PairedComputer: Codable, Identifiable, Hashable {
    let id: String
    var name: String
    var link: String
    var relayHost: String
    let pairedAt: Date
}

/// 页面路由：主页是根，会话列表、项目会话和对话依次压栈。
enum Route: Hashable {
    case sessions
    case project(RemoteProject)
    case chat(ChatRoute)
}

struct ChatRoute: Hashable {
    let projectId: String
    let projectName: String
    let sessionId: String
    let title: String
}

/// 全局连接状态：多台电脑的配对、切换与重连，以及引擎事件分发。写入由主机仲裁；
/// 断线后按退避间隔自动重建通道，但不重发任何操作，未完成的操作由用户在重连后确认。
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
    /// 曾经连上过、现在正在恢复连接（含退避等待与重连中）；切换电脑或首次连接时为 false。
    private(set) var recovering = false
    /// 自动重连仍在进行（等待下一次尝试或正在连接）；用尽后为 false，等用户轻点重连或回到前台。
    private(set) var autoRetrying = false
    /// 每次连接成功递增；列表页据此在重连后重新读取。
    private(set) var connectionGeneration = 0
    var pairError: String?
    var path: [Route] = []
    /// 主页还没有会话时选好的模型，新建会话后立即切换过去。
    var pendingModel: ModelChoice?
    let engine = RemoteEngine()
    @ObservationIgnored weak var activeSession: SessionModel?
    @ObservationIgnored weak var activeScreen: ScreenModel?
    @ObservationIgnored private var connectingLink: String?
    @ObservationIgnored private var retryIndex = 0
    @ObservationIgnored private var retryTask: Task<Void, Never>?

    /// 断线后自动重连的退避间隔；电脑睡眠或网络切换通常在前几次内恢复。
    private static let retryDelays: [Duration] = [.seconds(1), .seconds(3), .seconds(6), .seconds(12), .seconds(30)]

    private static let computersKey = "computers"
    private static let currentKey = "currentComputer"
    private static let deviceKey = "deviceId"

    init() {
        // 旧版只保存单条配对链接；新版不迁移，需要重新扫码，旧钥匙直接清掉。
        Keychain.remove("pairing")
        if let raw = Keychain.string(Self.computersKey), let saved = try? JSONDecoder().decode([PairedComputer].self, from: Data(raw.utf8)) {
            computers = saved
        }
        currentId = Keychain.string(Self.currentKey).flatMap { id in computers.contains { $0.id == id } ? id : nil } ?? computers.first?.id
        engine.onEvent = { [weak self] event in self?.handle(event) }
    }

    var hasHost: Bool { !computers.isEmpty }
    var current: PairedComputer? { computers.first { $0.id == currentId } }

    /// 启动时连接上次使用的电脑。
    func start() async {
        guard phase == .idle, let current else { return }
        await connect(current.link)
    }

    func connect(_ link: String) async {
        cancelRetry()
        phase = .connecting
        pairError = nil
        connectingLink = link
        do {
            _ = try await engine.send(["type": "connect", "link": link, "device": deviceInfo()])
        } catch {
            let message = error.localizedDescription
            if hasHost {
                phase = .disconnected(message)
                recovering = true
                scheduleRetry()
            } else {
                phase = .idle
                pairError = message
            }
        }
    }

    /// 回到前台或用户轻点重连：立即重连当前电脑并重新开始退避计数，不重放任何操作。
    func reconnect() async {
        guard let current else { phase = .idle; return }
        retryIndex = 0
        recovering = true
        await connect(current.link)
    }

    func resumeIfNeeded() {
        if case .disconnected = phase { Task { await reconnect() } }
    }

    /// 切换到另一台已配对的电脑；正在看的页面回到主页，因为会话属于原来那台电脑。
    func switchTo(_ computer: PairedComputer) async {
        guard computer.id != currentId || phase != .connected else { return }
        recovering = false
        path = []
        pendingModel = nil
        currentId = computer.id
        Keychain.set(computer.id, for: Self.currentKey)
        await connect(computer.link)
    }

    /// 忘记一台电脑：删掉它的配对钥匙；如果正连着它，断开并切到剩下的第一台。
    func forget(_ computer: PairedComputer) async {
        computers.removeAll { $0.id == computer.id }
        saveComputers()
        guard computer.id == currentId else { return }
        cancelRetry()
        recovering = false
        _ = try? await engine.send(["type": "disconnect"])
        path = []
        pendingModel = nil
        currentId = nil
        Keychain.remove(Self.currentKey)
        phase = .idle
        if let next = computers.first { await switchTo(next) }
    }

    func request<T: Decodable>(_ body: [String: Any], as type: T.Type) async throws -> T {
        try await engine.send(["type": "request", "request": body]).decode(T.self)
    }

    func perform(_ body: [String: Any]) async throws {
        _ = try await engine.send(["type": "request", "request": body])
    }

    // MARK: - 会话

    func recent(pinned: Bool) async throws -> [RemoteSession] {
        try await request(["method": "recent", "pinned": pinned], as: RecentSessions.self).items
    }

    func setPinned(_ session: RemoteSession, _ pinned: Bool) async throws {
        try await perform(["method": "pin", "projectId": session.projectId, "sessionId": session.id, "pinned": pinned])
    }

    func delete(_ session: RemoteSession) async throws {
        try await perform(["method": "delete", "projectId": session.projectId, "sessionId": session.id])
    }

    func running() async throws -> [RunningTask] {
        try await request(["method": "running"], as: RunningList.self).items
    }

    func models(projectId: String) async throws -> [ModelChoice] {
        try await request(["method": "models", "projectId": projectId], as: ModelList.self).items
    }

    /// 新对话放在上次用过的项目里；没有记录时用电脑上的第一个项目。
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

    /// 在指定项目（默认上次用过的项目）新建会话；主页选好的模型在第一条消息前生效。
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

    // MARK: - 引擎事件

    private func handle(_ event: EngineEvent) {
        switch event {
        case .connected(let hostName, let relayHost, let link):
            record(link: link, requested: connectingLink, hostName: hostName, relayHost: relayHost)
            connectionGeneration += 1
            cancelRetry()
            retryIndex = 0
            recovering = false
            phase = .connected
            // 每条新通道的会话选择独立，对话页需要重新打开会话才能继续操作。
            if let session = activeSession { Task { await session.load() } }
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
        }
    }

    // MARK: - 自动重连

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
            // 先摘掉自己再连接，避免 connect() 里的 cancelRetry 取消正在执行的这次尝试。
            self.retryTask = nil
            await self.connect(link)
        }
    }

    private func cancelRetry() {
        retryTask?.cancel()
        retryTask = nil
        autoRetrying = false
    }

    /// 同一链接视为同一台电脑；同名同中继但链接变了（电脑上重新生成了配对码）时替换旧链接。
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
