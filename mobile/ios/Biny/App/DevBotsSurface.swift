#if DEBUG
import SwiftUI

/// The Bots & Rooms list with no pairing (BINY_DEV_SCREEN=bots): the
/// default bot and one of the user's own, to swipe, long-press and delete.
/// BINY_DEV_BOT=<id> opens that bot's page instead (its bound chats).
struct DevBotsSurface: View {
    @AppEnvironment private var app

    private static let seed: [BotProfile] = ([
        ["id": "biny", "slug": "biny", "name": "Biny", "isDefault": true, "enabled": true],
        ["id": "writer", "slug": "writer", "name": "Writer", "description": "Drafts and edits", "color": "#ec4899", "enabled": true,
         "channels": [
            ["platform": "feishu", "chatId": "oc_1", "name": "Design review", "botId": "writer"],
            ["platform": "weixin", "chatId": "wx_yin", "name": "Yin", "botId": "writer"],
         ]],
    ] as [JSONValue]).compactMap(BotProfile.init)

    var body: some View {
        NavigationStack {
            if let id = ProcessInfo.processInfo.environment["BINY_DEV_BOT"],
               let bot = Self.seed.first(where: { $0.id == id }) {
                BotDetailView(bot: bot)
            } else {
                BotsDirectoryView()
            }
        }
        .onAppear { app.bots.devSeed(Self.seed) }
    }
}
#endif
