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
    case project(RemoteProject)
    case chat(ChatRoute)
}

struct ChatRoute: Hashable {
    let projectId: String
    let projectName: String
    let sessionId: String
    let title: String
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
    let engine = RemoteEngine()
    @ObservationIgnored weak var activeSession: SessionModel?
    @ObservationIgnored weak var activeScreen: ScreenModel?
    @ObservationIgnored private var connectingLink: String?
    @ObservationIgnored private var retryIndex = 0
    @ObservationIgnored private var retryTask: Task<Void, Never>?

    private static let retryDelays: [Duration] = [.seconds(1), .seconds(3), .seconds(6), .seconds(12), .seconds(30)]

    private static let computersKey = "computers"
    private static let currentKey = "currentComputer"
    private static let deviceKey = "deviceId"

    init() {
        Keychain.remove("pairing")
        if let raw = Keychain.string(Self.computersKey), let saved = try? JSONDecoder().decode([PairedComputer].self, from: Data(raw.utf8)) {
            computers = saved
        }
        currentId = Keychain.string(Self.currentKey).flatMap { id in computers.contains { $0.id == id } ? id : nil } ?? computers.first?.id
        engine.onEvent = { [weak self] event in self?.handle(event) }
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

    func reconnect() async {
        guard let current else { phase = .idle; return }
        retryIndex = 0
        recovering = true
        await connect(current.link)
    }

    func resumeIfNeeded() {
        if case .disconnected = phase { Task { await reconnect() } }
    }

    func switchTo(_ computer: PairedComputer) async {
        guard computer.id != currentId || phase != .connected else { return }
        recovering = false
        path = []
        pendingModel = nil
        currentId = computer.id
        Keychain.set(computer.id, for: Self.currentKey)
        await connect(computer.link)
    }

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

    private func handle(_ event: EngineEvent) {
        switch event {
        case .connected(let hostName, let relayHost, let link):
            record(link: link, requested: connectingLink, hostName: hostName, relayHost: relayHost)
            connectionGeneration += 1
            cancelRetry()
            retryIndex = 0
            recovering = false
            phase = .connected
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
