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
    /// 电脑记录的已读状态；旧版电脑和从没标记过的对话没有。
    var unread: Bool? = nil
}

/// 全局搜索命中的一条消息；很早的记录没有消息 ID，只能打开那条对话再找。
struct MessageMatch: Codable, Hashable {
    let session: RemoteSession
    let messageId: String?
    let role: String
    let excerpt: String
    let time: String?
}

struct SearchResults: Codable {
    let sessions: [RemoteSession]
    let messages: [MessageMatch]
}

/// 这条对话改过的一个文件；路径相对项目目录，项目外面的文件是绝对路径。
struct FileChange: Codable, Hashable, Identifiable {
    let path: String
    let from: String?
    let operation: String
    let added: Int
    let removed: Int
    let writing: Bool
    var id: String { path }
}

struct FileChanges: Codable {
    let items: [FileChange]
    let total: Int
}

struct FileDiff: Codable { let diff: String }

struct RemoteFileEntry: Codable, Hashable, Identifiable {
    let name: String
    let path: String
    let directory: Bool
    let size: Int?
    var id: String { path }
}

struct RemoteDirectory: Codable {
    let entries: [RemoteFileEntry]
    let truncated: Bool
}

/// 没有 content 时 reason 说明原因：binary 不是文本，large 太大。
struct RemoteFile: Codable {
    let path: String
    let size: Int
    let content: String?
    let reason: String?
}

struct CompactReply: Codable { let done: Bool }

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

/// 当前对话的思考强度和上下文用量。
struct SessionContext: Codable, Equatable {
    struct Usage: Codable, Equatable {
        let used: Int
        /// 模型的上下文上限；电脑不确定时没有，只显示用了多少。
        let window: Int?
        let estimated: Bool
        var fraction: Double? { window.map { $0 > 0 ? min(1, Double(used) / Double($0)) : 0 } }
    }
    let thinking: String
    /// 这个模型能选的档位；为空时不能调。
    let levels: [String]
    let usage: Usage?
}

/// 电脑上的一条长期记忆。
struct MemoryItem: Codable, Identifiable, Hashable {
    let id: String
    let content: String
    let manual: Bool
    let temporary: Bool
    let archived: Bool?
    let updatedAt: String
    /// 正文有内容被遮住，手机上不能改。
    let redacted: Bool?
    let session: RemoteSession?
    let messageId: String?
}

struct MemoryPage: Codable {
    let items: [MemoryItem]
    /// 搜索结果没有总数。
    let total: Int?
}

struct RunningTask: Codable, Identifiable, Hashable {
    struct Permission: Codable, Hashable { let requestId: String; let title: String; let fullYes: Bool }
    struct Question: Codable, Hashable { let toolCallId: String; let id: String; let text: String }
    let projectId: String
    let projectName: String
    let sessionId: String
    let title: String
    let runId: String
    let waitingPermission: Bool
    /// 旧版主机不报告提问。
    let waitingInput: Bool?
    var background: Bool? = nil
    /// 等你授权的请求，或等你回答的单个问题；通知据此带上允许、拒绝或回答。
    var permission: Permission? = nil
    var question: Question? = nil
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
    struct PendingPermission: Codable {
        let requestId: String
        let request: PermissionRequest?
    }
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
    /// 已经交给电脑、等 Biny 走到下一步时读到的插话。
    var pendingSteering: [QueuedMessage]?
    /// 你那条消息和这条回复上的表情；主机推送变化时就地更新。
    var userReactions: [MessageReaction]?
    var assistantReactions: [MessageReaction]?

    var isRunning: Bool { status == "running" || status == "waiting_permission" }
    /// 这一轮里你说过的每句话的 ID，含插进来的。
    var sentIds: [String] {
        [userMessageId].compactMap { $0 } + steps.compactMap(\.sentId) + (pendingSteering ?? []).map(\.messageId)
    }
    /// 电脑给的定位（消息 ID 或轮次 ID）是否指向这一轮。
    func matches(_ anchor: String) -> Bool { id == anchor || assistantMessageId == anchor || sentIds.contains(anchor) }
}

/// 发送的实际结果：run 开始新的一轮，steer 插进了正在进行的一轮，queue 排在它之后。旧版电脑不说明。
struct SendReceipt: Codable { let delivery: String? }

/// 在对话里查找的一处结果，从新到旧。
struct TimelineHit: Codable, Equatable {
    let turn: String
    let step: String?
    let role: String
    let excerpt: String
    let time: String?
}

struct TimelineHits: Codable {
    let hits: [TimelineHit]
    let total: Int
}

/// 图片原图的一块，data 为 base64。
struct ImageChunk: Codable {
    let mimeType: String
    let size: Int
    let data: String
}

enum TimelineStep: Codable, Identifiable, Equatable {
    case reasoning(id: String, content: String, completed: Bool?)
    case assistant(id: String, content: String, summary: Bool?)
    case tool(id: String, tool: TimelineTool)
    case user(id: String, content: String, delivery: String, messageId: String?)

    var sentId: String? { if case .user(_, _, _, let messageId) = self { return messageId } else { return nil } }

    var id: String {
        switch self {
        case .reasoning(let id, _, _), .assistant(let id, _, _), .tool(let id, _), .user(let id, _, _, _): return id
        }
    }

    private enum Keys: String, CodingKey { case kind, id, content, completed, summary, tool, delivery, messageId }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: Keys.self)
        let id = try container.decode(String.self, forKey: .id)
        switch try container.decode(String.self, forKey: .kind) {
        case "reasoning": self = .reasoning(id: id, content: try container.decode(String.self, forKey: .content), completed: try container.decodeIfPresent(Bool.self, forKey: .completed))
        case "assistant": self = .assistant(id: id, content: try container.decode(String.self, forKey: .content), summary: try container.decodeIfPresent(Bool.self, forKey: .summary))
        case "tool": self = .tool(id: id, tool: try container.decode(TimelineTool.self, forKey: .tool))
        default: self = .user(id: id, content: try container.decodeIfPresent(String.self, forKey: .content) ?? "", delivery: try container.decodeIfPresent(String.self, forKey: .delivery) ?? "queue",
                             messageId: try container.decodeIfPresent(String.self, forKey: .messageId))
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
        case .user(_, let content, let delivery, let messageId):
            try container.encodeIfPresent(messageId, forKey: .messageId)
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
