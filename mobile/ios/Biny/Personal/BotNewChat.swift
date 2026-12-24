import SwiftUI

/// A bot's new chat (Discord: stir98): /new in its chat, or New Chat held on
/// its row, puts a fresh one in the place of the current one, as on the
/// desktop. The bot stays who it is, with its model, workspace and memory;
/// the old chat goes to Archived and is listed under the bot's Past Chats.
@MainActor
enum BotNewChat {
    /// How many past chats the menu lists; the rest are in Archived and in
    /// search.
    nonisolated static let pastMax = 20

    /// "/new", or "/new" and what to start the new chat with. Nil for
    /// anything else ("/news", "/new-page").
    nonisolated static func command(_ text: String) -> String? {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard t.lowercased().hasPrefix("/new") else { return nil }
        let rest = t.dropFirst(4)
        guard let next = rest.first else { return "" }
        return next.isWhitespace ? rest.trimmingCharacters(in: .whitespacesAndNewlines) : nil
    }

    /// Starts the bot's new chat and opens it, with `draft` in its composer.
    static func start(_ app: AppModel, bot: BotProfile, draft: String = "") async throws {
        guard app.status.isOnline, let api = app.api else {
            throw APIError(status: 0, message: String(localized: "Your Mac is offline"))
        }
        let tid: String
        do {
            tid = try await api.newBotDM(bot.id)
        } catch let e as APIError where e.status == 404 {
            throw APIError(status: 404, message: String(localized: "Update Biny on your computer to start a new chat with a bot."))
        }
        if !draft.isEmpty {
            ComposerDrafts.save(tid, draft, mac: app.pairing?.id)
            ComposerDrafts.flush()
        }
        Haptics.selection()
        await app.bots.refresh(api) // /new works in it at once
        if bot.isDefault {
            PersonalMain.adopt(tid, app)
        } else {
            app.requestedThreadId = tid
        }
    }

    /// The bot's chats before the current one, newest first.
    nonisolated static func past(_ bot: BotProfile, in threads: [ChatThread]) -> [ChatThread] {
        Array(threads.filter { $0.botDmId == bot.id && $0.id != bot.dmThreadId }
            .sorted { $0.updatedAt > $1.updatedAt }
            .prefix(pastMax))
    }

    /// An archived chat is named after its bot, so the menu leaves the
    /// name off ("Mia · Trip to Kyoto").
    nonisolated static func title(_ title: String, of bot: BotProfile) -> String {
        let lead = bot.name + " · "
        return title.hasPrefix(lead) ? String(title.dropFirst(lead.count)) : ChatThread.displayTitle(title)
    }
}

extension BinyAPI {
    func newBotDM(_ id: String) async throws -> String {
        let j = try check(await backend.post("/api/bots/\(id)/dm/new", json: .object([:]))).json
        guard let tid = j?["threadId"]?.string, !tid.isEmpty else {
            throw APIError(status: 500, message: "Missing DM threadId")
        }
        return tid
    }
}

/// New Chat and Past Chats in the menu held on a bot's row. A view of its
/// own: its body, which looks through every chat, runs when the menu opens
/// and not with each render of the list (postmortem/374).
struct BotChatsMenu: View {
    @AppEnvironment private var app
    let bot: BotProfile
    /// Biny's past conversations (GET /api/personal/past), for her row.
    let binyPast: [PersonalPastThread]
    let onError: (String) -> Void

    private var past: [(id: String, title: String)] {
        if bot.isDefault {
            return binyPast.prefix(BotNewChat.pastMax).map { ($0.id, ChatThread.displayTitle($0.title)) }
        }
        return BotNewChat.past(bot, in: app.threads).map { ($0.id, BotNewChat.title($0.title, of: bot)) }
    }

    var body: some View {
        let past = past
        Button {
            Task {
                do { try await BotNewChat.start(app, bot: bot) } catch { onError(error.localizedDescription) }
            }
        } label: { Label("New Chat", systemImage: "square.and.pencil") }
        if !past.isEmpty {
            Menu {
                ForEach(past, id: \.id) { p in
                    Button {
                        Haptics.selection()
                        app.open(threadId: p.id, push: true)
                    } label: { Label(p.title, systemImage: "bubble.left") }
                }
            } label: { Label("Past Chats", systemImage: "clock.arrow.circlepath") }
        }
    }
}
