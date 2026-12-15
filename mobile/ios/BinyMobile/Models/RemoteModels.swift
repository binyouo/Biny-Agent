import Foundation

struct RemoteProject: Codable, Identifiable, Hashable {
    let id: String
    let name: String
    let path: String
}

struct ProjectList: Codable { let items: [RemoteProject] }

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
    /// 游标绑定会话目录的版本；期间有会话更新时主机返回空页并置 true，需从第一页重读。
    let revisionChanged: Bool?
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
    /// 旧版主机不报告提问。
    let waitingInput: Bool?
    var background: Bool? = nil
    var id: String { sessionId }
    var waiting: Bool { waitingPermission || waitingInput == true }
    var status: String { waitingPermission ? "等你授权" : waitingInput == true ? "等你回答" : "运行中" }
    var route: ChatRoute { ChatRoute(projectId: projectId, projectName: projectName, sessionId: sessionId, title: title) }
}

struct RunningList: Codable { let items: [RunningTask] }

struct ModelSwitch: Codable {
    let modelAlias: String
    let model: String
}

struct QueuedMessage: Codable, Identifiable, Hashable {
    let messageId: String
    let content: String
    var id: String { messageId }
}

struct RemoteView: Codable {
    struct ActiveRun: Codable { let runId: String }
    struct PendingPermission: Codable { let requestId: String }
    struct State: Codable {
        let kind: String
        let activeRun: ActiveRun?
        let pendingPermission: PendingPermission?
    }
    let sessionId: String
    let model: String
    let modelAlias: String?
    let state: State
    /// 当前回合结束后依次发送的消息；旧版主机不返回。
    let queued: [QueuedMessage]?

    var runningRunId: String? { state.kind == "runs" ? state.activeRun?.runId : nil }
}

struct TimelinePage: Codable {
    let turns: [TimelineTurn]
    let total: Int
    /// 裁剪后的这一页之前还有更早的轮次；旧版主机不返回，也不支持按 before 分页。
    let hasEarlier: Bool?
}

/// 项目附件存储里的一个文件，对应 src/attachments/store.ts 的 AttachmentReference；发送消息时原样带回主机。
struct AttachmentRef: Codable, Equatable, Hashable {
    let name: String
    let mimeType: String
    let path: String
    let size: Int?

    var isImage: Bool { mimeType.hasPrefix("image/") }
    var body: [String: Any] {
        var value: [String: Any] = ["name": name, "mimeType": mimeType, "path": path]
        if let size { value["size"] = size }
        return value
    }
}

/// 电脑为历史附件图片生成的 JPEG 缩略图（attachment.thumbnail），data 为 base64。
struct AttachmentThumbnail: Codable {
    let mimeType: String
    let data: String
    let width: Int
    let height: Int
}

struct UploadStart: Codable {
    let uploadId: String
    let chunkBytes: Int
}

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
    let userAttachments: [AttachmentRef]?
    /// 由定时任务触发：用户消息是内部提示词，不当作用户发言展示。
    let automated: Bool?
    let assistantMessageId: String?
    /// 后台贴回主对话的结论：来源和它回应的那句话。
    let notice: TimelineNotice?
    /// 你那条消息和这条回复上的表情；主机推送变化时就地更新。
    var userReactions: [MessageReaction]?
    var assistantReactions: [MessageReaction]?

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

struct PersonalMain: Codable {
    let projectId: String
    let sessionId: String
    let title: String
}
