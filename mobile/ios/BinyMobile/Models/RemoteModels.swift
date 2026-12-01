import Foundation

/// 与 src/remote/api.ts 的响应形状对应；只声明客户端用到的字段。
struct RemoteProject: Codable, Identifiable, Hashable {
    let id: String
    let name: String
    let path: String
}

struct ProjectList: Codable { let items: [RemoteProject] }

/// 会话列表的一行；跨项目的「最近 / 置顶」与单个项目的会话页共用。
struct RemoteSession: Codable, Identifiable, Hashable {
    let id: String
    let title: String
    let projectId: String
    let projectName: String
    let updatedAt: String
    let pinned: Bool
}

struct SessionPage: Codable {
    let items: [RemoteSession]
    let nextCursor: String?
}

struct RecentSessions: Codable { let items: [RemoteSession] }

struct ModelChoice: Codable, Identifiable, Hashable {
    let alias: String
    let displayName: String
    let provider: String
    var id: String { alias }
}

struct ModelList: Codable { let items: [ModelChoice] }

struct RunningTask: Codable, Identifiable, Hashable {
    let projectId: String
    let projectName: String
    let sessionId: String
    let title: String
    let runId: String
    let waitingPermission: Bool
    var id: String { sessionId }
}

struct RunningList: Codable { let items: [RunningTask] }

struct ModelSwitch: Codable {
    let modelAlias: String
    let model: String
}

struct RemoteView: Codable {
    struct ActiveRun: Codable { let runId: String }
    struct State: Codable {
        let kind: String
        let activeRun: ActiveRun?
    }
    let sessionId: String
    let model: String
    /// 旧版主机不返回别名；模型选择页据此标出当前模型。
    let modelAlias: String?
    let state: State

    var runningRunId: String? { state.kind == "runs" ? state.activeRun?.runId : nil }
}

struct TimelinePage: Codable {
    let turns: [TimelineTurn]
    let total: Int
}

/// 主机经桌面端同一投影生成的回合（src/desktop/renderer/src/sessionTimeline.ts 的 TimelineTurn）。
struct TimelineTurn: Codable, Identifiable, Equatable {
    struct Model: Codable, Equatable { let label: String? }
    let id: String
    let user: String
    let userMessageId: String?
    let assistant: String
    let reasoning: String
    let status: String
    let tools: [TimelineTool]
    let steps: [TimelineStep]
    let error: String?
    let durationMs: Double?
    let model: Model?
    let timestamp: String?

    var isRunning: Bool { status == "running" || status == "waiting_permission" }
}

enum TimelineStep: Codable, Identifiable, Equatable {
    case reasoning(id: String, content: String, completed: Bool?)
    case assistant(id: String, content: String, summary: Bool?)
    case tool(id: String, tool: TimelineTool)
    case user(id: String, content: String, delivery: String)

    var id: String {
        switch self {
        case .reasoning(let id, _, _), .assistant(let id, _, _), .tool(let id, _), .user(let id, _, _): return id
        }
    }

    private enum Keys: String, CodingKey { case kind, id, content, completed, summary, tool, delivery }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: Keys.self)
        let id = try container.decode(String.self, forKey: .id)
        switch try container.decode(String.self, forKey: .kind) {
        case "reasoning": self = .reasoning(id: id, content: try container.decode(String.self, forKey: .content), completed: try container.decodeIfPresent(Bool.self, forKey: .completed))
        case "assistant": self = .assistant(id: id, content: try container.decode(String.self, forKey: .content), summary: try container.decodeIfPresent(Bool.self, forKey: .summary))
        case "tool": self = .tool(id: id, tool: try container.decode(TimelineTool.self, forKey: .tool))
        default: self = .user(id: id, content: try container.decodeIfPresent(String.self, forKey: .content) ?? "", delivery: try container.decodeIfPresent(String.self, forKey: .delivery) ?? "queue")
        }
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: Keys.self)
        try container.encode(id, forKey: .id)
        switch self {
        case .reasoning(_, let content, let completed):
            try container.encode("reasoning", forKey: .kind); try container.encode(content, forKey: .content); try container.encodeIfPresent(completed, forKey: .completed)
        case .assistant(_, let content, let summary):
            try container.encode("assistant", forKey: .kind); try container.encode(content, forKey: .content); try container.encodeIfPresent(summary, forKey: .summary)
        case .tool(_, let tool):
            try container.encode("tool", forKey: .kind); try container.encode(tool, forKey: .tool)
        case .user(_, let content, let delivery):
            try container.encode("user", forKey: .kind); try container.encode(content, forKey: .content); try container.encode(delivery, forKey: .delivery)
        }
    }
}

struct TimelineCommand: Codable, Equatable {
    let command: String
    let cwd: String?
    let stdout: String
    let stderr: String
    let exitCode: Int?
}

struct PermissionRequest: Codable, Equatable {
    let tool: String
    let title: String
    let details: String
    let requireFullYes: Bool
    let canRemember: Bool?
    let command: String?
    let targetPath: String?
    let secondaryTargetPath: String?
    let reason: String?
    let riskLevel: String
    let diff: String?
    let preview: String?

    /// 与 src/permission/permissionScope.ts 的 permissionScopeForAlways 一致。
    var alwaysScope: String { command != nil || secondaryTargetPath != nil ? "command" : targetPath != nil ? "path" : "tool" }
}

struct TimelinePermission: Codable, Equatable {
    let requestId: String
    let request: PermissionRequest
    let resolved: Bool
    let approved: Bool?
    let action: String?
    let message: String?
}

struct TimelineTool: Codable, Identifiable, Equatable {
    let id: String
    let runId: String?
    let tool: String
    /// 主机附带的桌面端工具显示名。
    let label: String?
    let args: JSONValue?
    let result: JSONValue?
    let status: String
    let description: String?
    let durationMs: Double?
    let error: String?
    let diff: String?
    let path: String?
    let command: TimelineCommand?
    let permission: TimelinePermission?
    let children: [TimelineTool]?

    var displayName: String { label ?? tool }
    var isActive: Bool { status == "running" || status == "waiting" }
}

/// agent 提问工具（AskUserQuestion）的参数与回答，对应 src/runtime/userInput.ts。
struct UserInputQuestion: Codable, Identifiable, Equatable {
    struct Option: Codable, Equatable, Hashable { let label: String; let description: String? }
    let id: String
    let question: String
    let options: [Option]?
    let multiSelect: Bool?
}

struct UserInputAnswer: Codable, Equatable {
    let id: String
    let selected: [String]
    let text: String?
}

/// 个人助手主对话的位置；主机首次被问到时创建。
struct PersonalMain: Codable {
    let projectId: String
    let sessionId: String
    let title: String
}
