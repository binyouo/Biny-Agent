// What the composer's `/` and `@` pickers show: the Mac's skills, saved
// prompts, and the objects a message can mention (see the desktop's
// shared/lib/references/core.ts for the wire format they share).

import Foundation

struct SkillInfo: Identifiable, Sendable, Hashable {
    let id: String
    let name: String
    let description: String
    let enabled: Bool

    init?(_ json: JSONValue) {
        guard let id = json["id"]?.string, let name = json["name"]?.string else { return nil }
        self.id = id
        self.name = name
        description = json["description"]?.string ?? ""
        enabled = json["enabled"]?.bool ?? true
    }
}

struct PromptInfo: Identifiable, Sendable, Hashable {
    let id: String
    let name: String
    let content: String

    init?(_ json: JSONValue) {
        guard let id = json["id"]?.string, let name = json["name"]?.string else { return nil }
        self.id = id
        self.name = name
        content = json["content"]?.string ?? ""
    }
}

/// A command one of the computer's plugins registered. It runs there.
struct PluginCommandInfo: Identifiable, Sendable, Hashable {
    let id: String
    let title: String
    let description: String

    init?(_ json: JSONValue) {
        guard let id = json["id"]?.string, !id.isEmpty else { return nil }
        self.id = id
        title = json["title"]?.string ?? ""
        description = json["description"]?.string ?? ""
    }

    var name: String { title.isEmpty ? id : title }
    var subtitle: String? { [description, title].first { !$0.isEmpty } }
}

/// One kind of object a message can point at, with the scope its search
/// covers (this thread, the project, or everything).
struct ReferenceKindInfo: Identifiable, Sendable, Hashable {
    let kind: String
    let label: String
    let prefixes: [String]
    let order: Int
    let scope: String
    let available: Bool
    var id: String { kind }

    init?(_ json: JSONValue) {
        guard let kind = json["kind"]?.string else { return nil }
        self.kind = kind
        label = json["label"]?.string ?? kind
        prefixes = json["prefixes"]?.array?.compactMap(\.string) ?? []
        order = json["order"]?.int ?? 0
        scope = json["scope"]?.string ?? "global"
        available = json["available"]?.bool ?? true
    }

    var scopeLabel: String {
        switch scope {
        case "thread": String(localized: "this chat")
        case "project": String(localized: "project")
        default: String(localized: "everywhere")
        }
    }

    var localizedLabel: String {
        String(localized: String.LocalizationValue(label))
    }

    private static func normalizeAlias(_ raw: String) -> String {
        raw.trimmingCharacters(in: .whitespaces)
            .lowercased()
            .replacingOccurrences(of: " ", with: "")
    }

    private var allAliases: [String] {
        [kind, label, localizedLabel] + prefixes
    }

    /// `@thread:`, `@t:`, `@subagent:` and localized labels all narrow the picker to this kind.
    func matches(alias: String) -> Bool {
        let a = Self.normalizeAlias(alias)
        guard !a.isEmpty else { return false }
        return allAliases.contains { Self.normalizeAlias($0) == a }
    }

    /// Whether a typed head (without colon) starts any alias of this kind, e.g. `@sub` → Subagent.
    func matchesPrefix(_ typed: String) -> Bool {
        let t = Self.normalizeAlias(typed)
        guard !t.isEmpty else { return false }
        return allAliases.contains { Self.normalizeAlias($0).hasPrefix(t) }
    }

    var symbol: String { ReferenceKindInfo.symbol(for: kind) }

    static func symbol(for kind: String) -> String {
        switch kind {
        case "date": "calendar"
        case "file": "doc"
        case "project": "folder"
        case "host": "server.rack"
        case "agent": "person.circle"
        case "skill": "wand.and.rays"
        case "prompt": "text.quote"
        case "thread": "bubble.left"
        case "message": "text.bubble"
        case "snippet": "quote.opening"
        case "mission": "flag"
        case "plan": "list.bullet.indent"
        case "mcp": "powerplug"
        case "model": "cpu"
        case "memory": "brain"
        case "artifact": "square.stack.3d.up"
        case "tool": "terminal"
        case "task": "checklist"
        case "provider": "shippingbox"
        case "cron": "clock"
        case "module": "square.grid.2x2"
        case "mail": "envelope"
        case "rearview": "signpost.right"
        case "crystal": "diamond"
        case "bundle": "square.stack"
        case "scratch": "paperclip"
        default: "doc"
        }
    }
}

/// A search hit the reader can turn into a mention.
struct ReferenceCandidate: Identifiable, Sendable, Hashable {
    let uri: String
    let kind: String
    let title: String
    let subtitle: String?
    var id: String { uri }

    init?(_ json: JSONValue) {
        guard let uri = json["uri"]?.string, let kind = json["kind"]?.string else { return nil }
        self.uri = uri
        self.kind = kind
        title = json["title"]?.string ?? uri
        let sub = json["subtitle"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines)
        subtitle = sub?.isEmpty == false ? sub : nil
    }
}

struct CompactResult: Sendable, Equatable {
    let success: Bool
    let compactedCount: Int
    let savedTokens: Int
    let code: String?
    let error: String?

    init(_ json: JSONValue?) {
        success = json?["success"]?.bool ?? false
        compactedCount = json?["compactedCount"]?.int ?? 0
        savedTokens = json?["savedTokens"]?.int ?? 0
        code = json?["code"]?.string
        error = json?["error"]?.string
    }
}
