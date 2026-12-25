import SwiftUI

/// A conversation Biny's was before (GET /api/personal/past), newest first.
struct PersonalPastThread: Identifiable, Equatable, Sendable {
    let id: String
    let title: String

    init?(_ json: JSONValue) {
        guard let id = json["threadId"]?.string, !id.isEmpty else { return nil }
        self.id = id
        title = json["title"]?.string ?? ""
    }
}

extension BinyAPI {
    /// Empty when the Mac's Biny predates past conversations (404).
    func personalPast() async throws -> [PersonalPastThread] {
        let r = try await backend.get("/api/personal/past")
        if r.status == 404 { return [] }
        return (try check(r).json?["threads"]?.array ?? []).compactMap(PersonalPastThread.init)
    }
}

/// Making a new conversation Biny's. The Mac
/// keeps which is hers (PUT /api/personal/main); the page showing her
/// follows through `changed`, wherever the menu was held.
@MainActor
enum PersonalMain {
    static let changed = Notification.Name("biny.personal.mainChanged")

    /// A new conversation, made hers and opened; the old one stays a chat
    /// of its own, under Past Chats. Hers still empty is the new one
    /// already, as on the desktop: no second empty chat.
    static func startNew(_ app: AppModel, current: String?) async {
        guard app.status.isOnline, let api = app.api else { return }
        if let current, unused(app, current) {
            announce(current, app)
            return
        }
        do {
            // 由电脑在个人助手的工作区里新建；手机自己建的会话会落到普通项目里。
            let id = try await api.newPersonalMain()
            Haptics.selection()
            adopt(id, app)
        } catch {
            Haptics.notify(.error)
        }
    }

    /// The Mac made it hers: kept here too, and shown.
    static func adopt(_ id: String, _ app: AppModel) {
        PersonalThread.store(id, for: app.pairing?.id)
        announce(id, app)
    }

    /// Her page shows it: told where it is, and opened from the list
    /// (as the desktop goes to her chat).
    private static func announce(_ id: String, _ app: AppModel) {
        NotificationCenter.default.post(name: changed, object: id)
        if id == PersonalThread.stored(for: app.pairing?.id) { app.open(threadId: id) }
    }

    private static func unused(_ app: AppModel, _ id: String) -> Bool {
        if id.hasPrefix("draft-") { return true }
        guard let m = app.openThreadModel(id) else { return false }
        return m.tail.count == 0 && !m.isGenerating
    }
}

/// Held on her face (and her row in the list): the chat's menu, as a
/// right click on her card on the desktop: a new conversation, the past
/// ones to open, then what any chat's menu has. No Rename: her card shows her
/// name, not the chat's (X: @iamforu_).
struct PersonalChatMenu: View {
    @AppEnvironment private var app
    let threadId: String?
    let past: [PersonalPastThread]

    var body: some View {
        let online = app.status.isOnline
        Button {
            Task { await PersonalMain.startNew(app, current: threadId) }
        } label: { Label("New Chat", systemImage: "square.and.pencil") }
            .disabled(!online)
        if !past.isEmpty {
            Menu {
                ForEach(past) { p in
                    // Opened to read, as on the desktop: she stays in the
                    // conversation she has now.
                    Button {
                        Haptics.selection()
                        app.open(threadId: p.id, push: true)
                    } label: {
                        Label(ChatThread.displayTitle(p.title), systemImage: "bubble.left")
                    }
                }
            } label: { Label("Past Chats", systemImage: "clock.arrow.circlepath") }
                .disabled(!online)
        }
        if let id = threadId, !id.hasPrefix("draft-") {
            let thread = app.threads.first { $0.id == id }
            Divider()
            if app.unseenReplies[id] != nil {
                Button { withAnimation(Motion.snappy) { app.markReplySeen(id) } } label: {
                    Label("Mark as Read", systemImage: "checkmark.message")
                }
            }
            Button {
                let title = thread?.title ?? ""
                let label = ComposerReferences.sanitizeLabel(title.isEmpty ? "Untitled" : title)
                UIPasteboard.general.string = "@[\(label)](biny://thread/\(id))"
                Haptics.selection()
            } label: { Label("Copy Reference", systemImage: "at") }
            if let thread {
                Button { Task { await app.toggleFavorite(thread) } } label: {
                    Label(app.isFavorited(thread) ? "Unfavorite" : "Favorite", systemImage: app.isFavorited(thread) ? "star.slash" : "star")
                }
            }
            if app.settings.offers(.dedupeReplies), let model = app.openThreadModel(id) {
                Button {
                    Haptics.impact(.light)
                    Task { await model.dedupeReplies() }
                } label: {
                    Label("Remove Duplicate Replies", systemImage: "sparkles.rectangle.stack")
                }
                .disabled(!online || model.isGenerating || model.dedupeNotice == .running)
            }
        }
    }
}
