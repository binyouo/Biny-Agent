import Foundation

/// 消息上的一个表情；by 是 user（你加的）或 assistant（Biny 加的）。规则见电脑端 session/reactions.ts。
struct MessageReaction: Codable, Hashable {
    let emoji: String
    let by: String
}

/// 后台结论贴回主对话时带的来源：后台运行、例行任务或例行检查，以及它回应的那句话。
struct TimelineNotice: Codable, Equatable {
    struct ReplyTo: Codable, Equatable {
        let messageId: String
        let text: String
    }
    let kind: String
    let title: String
    let replyTo: ReplyTo?

    var label: String {
        // 外部消息的标题就是来源和发信人（「Telegram · 某人」）。
        if kind == "message" { return title.isEmpty ? "来自外部消息" : "来自 \(title)" }
        let source = kind == "task" ? "后台运行" : kind == "heartbeat" ? "例行检查" : "例行任务"
        return title.isEmpty ? "来自\(source)" : "来自\(source) · \(title)"
    }
}

/// 表情库：前 13 个有用途说明。和电脑端 reactionLibrary 同一份。
enum ReactionLibrary {
    static let items: [(emoji: String, meaning: String?)] = [
        ("😂", "好笑"), ("🤣", "笑翻"), ("🔥", "厉害"), ("❤️", "暖心"), ("👍", "同意、支持"), ("😢", "难过、同情"), ("😮", "意外"),
        ("🥺", "可爱、感动"), ("💪", "鼓励"), ("🎉", "庆祝"), ("👀", "好奇"), ("😏", "调侃"), ("🤔", "值得想想"),
        ("😆", nil), ("🥰", nil), ("💕", nil), ("💯", nil), ("😔", nil), ("🥳", nil), ("👏", nil)
    ]
    static let limit = 12
}

/// 「今日」「例行任务」用的汇总，对应电脑端 runtime/personalOverview.ts 的 PersonalOverview。
struct PersonalOverview: Codable, Equatable {
    struct Run: Codable, Equatable, Identifiable {
        let id: String
        let kind: String
        let title: String
        let status: String
        let summary: String?
        let quiet: Bool?
        let told: Bool?
        let startedAt: String
        let endedAt: String?
        let projectId: String?
        let sessionId: String?
        let costUsd: Double?
        let routineId: String?

        var active: Bool { status == "running" || status == "waiting" }
        var statusText: String {
            switch status {
            case "running": return "运行中"
            case "waiting": return "等你确认"
            case "completed": return "完成"
            case "failed": return "失败"
            default: return "已停止"
            }
        }
        var kindText: String { kind == "dispatch" ? "派发" : "例行任务" }
    }

    struct Approval: Codable, Equatable, Identifiable {
        let projectId: String
        let sessionId: String
        let requestId: String
        let title: String
        let detail: String?
        let preview: String?
        let source: String?
        let needsConfirmation: Bool?
        var id: String { requestId }
    }

    struct Routine: Codable, Equatable, Identifiable {
        struct Source: Codable, Equatable {
            let createdAt: String
            let sessionId: String?
            let text: String?
        }
        let projectId: String
        let automationId: String
        let name: String
        let scheduleText: String
        let endText: String?
        let status: String
        let nextFireAt: String?
        let lastFireAt: String?
        let prompt: String
        let checkIn: Bool
        let source: Source?
        let runs: [Run]
        var id: String { "\(projectId):\(automationId)" }
    }

    struct Result: Codable, Equatable, Identifiable {
        let key: String
        let kind: String
        let title: String
        let content: String
        let createdAt: String
        let status: String
        var id: String { key }
    }

    let generatedAt: String
    let approvals: [Approval]
    let runs: [Run]
    let routines: [Routine]
    let results: [Result]
    let costToday: Double?
    struct BackgroundSession: Codable, Equatable, Identifiable {
        let projectId: String
        let sessionId: String
        let title: String
        let startedAt: String
        var id: String { "\(projectId):\(sessionId)" }
    }
    let sessions: [BackgroundSession]?
    let backgroundSessions: Int
}

struct PersonalPreference: Codable, Equatable, Identifiable {
    let id: String
    let text: String
    let createdAt: String
}

struct PersonalPreferenceList: Codable { let items: [PersonalPreference] }

struct PersonalQuietHours: Codable, Equatable {
    var start: String
    var end: String

    /// 现在是否落在安静时段；跨午夜（22:00–08:00）也算。和电脑端 isPersonalQuietTime 一致。
    func contains(_ date: Date = .now, calendar: Calendar = .current) -> Bool {
        func minutes(_ clock: String) -> Int? {
            let parts = clock.split(separator: ":").compactMap { Int($0) }
            return parts.count == 2 ? parts[0] * 60 + parts[1] : nil
        }
        guard let from = minutes(start), let to = minutes(end), from != to else { return false }
        let parts = calendar.dateComponents([.hour, .minute], from: date)
        let now = (parts.hour ?? 0) * 60 + (parts.minute ?? 0)
        return from < to ? now >= from && now < to : now >= from || now < to
    }
}

struct PersonalNoticeSettings: Codable, Equatable {
    let quietHours: PersonalQuietHours?
    let receiptEmoji: String?
}

/// 费用写法：很小的金额保留三位。
func personalCost(_ value: Double?) -> String? {
    guard let value else { return nil }
    return value < 0.1 ? String(format: "$%.3f", value) : String(format: "$%.2f", value)
}
