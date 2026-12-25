// Shortcuts, Siri and the iPhone's Action Button: "Start Voice Chat" opens
// Biny's conversation already listening, as if the field were being held.
// The AppShortcuts below show up in the Shortcuts app and in Settings →
// Action Button → Shortcut → Biny with nothing for the reader to set up.
//
// An intent's perform() runs outside any view, so it only leaves a note
// (`AppModel.pendingIntent`); the pages take it from there: ThreadsView
// opens the page, the composer of Biny's conversation starts listening or
// sends. A cold launch runs perform() before the first page exists, and
// the note waits for it.

import AppIntents
import Foundation

/// What an intent asked for, waiting for a page to carry it out.
struct PendingIntent: Equatable {
    enum Action: Equatable {
        /// Biny's conversation, listening.
        case voiceChat
        /// A new, empty chat, ready to type.
        case newChat
        /// Biny's personal conversation, ready to type.
        case personalChat
        /// The Herdr / Agents list.
        case agents
        /// Biny's conversation, these words sent.
        case send(String)

        /// Whether this action targets Biny's personal conversation composer.
        var targetsPersonal: Bool {
            switch self {
            case .voiceChat, .personalChat, .send: true
            case .newChat, .agents: false
            }
        }
    }

    let action: Action
    let id = UUID()
    let at = Date()

    /// Older than this, the moment has passed: a page that turns up much
    /// later (the link was down, the thread still being made) must not
    /// start listening out of nowhere.
    static let lifetime: TimeInterval = 30
    var expired: Bool { Date().timeIntervalSince(at) > Self.lifetime }
}
extension BinyWidgetAction {
    var intentAction: PendingIntent.Action {
        switch self {
        case .newChat: .newChat
        case .personalChat: .personalChat
        case .voiceChat: .voiceChat
        case .agents: .agents
        }
    }
}

@MainActor
enum IntentInbox {
    /// Held until the model exists (a cold launch can run the intent first).
    private static var early: PendingIntent?

    static func deliver(_ action: PendingIntent.Action) {
        let p = PendingIntent(action: action)
        Log.app.info("intent \(String(describing: action).prefix(40))")
        if let app = AppDelegate.app { app.pendingIntent = p } else { early = p }
    }

    /// The model takes what came before it.
    static func takeEarly() -> PendingIntent? {
        defer { early = nil }
        return early
    }
}

/// What a shortcut says when it can't do its part, in Chinese when the
/// phone is (as HoldToTalkWords).
enum IntentWords {
    static var connectFirst: String { HoldToTalkWords.zh ? "先连上你的 Mac" : "Connect to your Mac first" }
    static var connectFirstDetail: String {
        HoldToTalkWords.zh ? "在电脑上打开 Biny → 设置 → 远程访问，扫描配对二维码。"
            : "On your computer, open Biny → Settings → Remote Access and scan the pairing code."
    }
    static var offline: String { HoldToTalkWords.zh ? "Mac 未连接，连上后会发出" : "Your Mac is offline; it sends once connected" }
}

struct StartVoiceChatIntent: AppIntent {
    static let title = LocalizedStringResource("Start Voice Chat", table: "AppIntents")
    static let description = IntentDescription(LocalizedStringResource("Open Biny listening, ready for you to talk.", table: "AppIntents"))
    static let openAppWhenRun = true

    @MainActor
    func perform() async throws -> some IntentResult {
        IntentInbox.deliver(.voiceChat)
        return .result()
    }
}

struct NewChatIntent: AppIntent {
    static let title = LocalizedStringResource("New Chat", table: "AppIntents")
    static let description = IntentDescription(LocalizedStringResource("Open a new chat in Biny.", table: "AppIntents"))
    static let openAppWhenRun = true

    @MainActor
    func perform() async throws -> some IntentResult {
        IntentInbox.deliver(.newChat)
        return .result()
    }
}

struct SendMessageIntent: AppIntent {
    static let title = LocalizedStringResource("Send Message", table: "AppIntents")
    static let description = IntentDescription(LocalizedStringResource("Send a message to Biny.", table: "AppIntents"))
    static let openAppWhenRun = true

    @Parameter(title: LocalizedStringResource("Message", table: "AppIntents"),
               requestValueDialog: IntentDialog(LocalizedStringResource("What should I send to Biny?", table: "AppIntents")))
    var text: String

    static var parameterSummary: some ParameterSummary {
        Summary("Send \(\.$text) to Biny")
    }

    @MainActor
    func perform() async throws -> some IntentResult {
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty else { return .result() }
        IntentInbox.deliver(.send(words))
        return .result()
    }
}

struct BinyShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: StartVoiceChatIntent(),
                    phrases: [
                        "Talk to \(.applicationName)",
                        "Start a voice chat with \(.applicationName)",
                        "Start \(.applicationName) voice chat",
                    ],
                    shortTitle: LocalizedStringResource("Start Voice Chat", table: "AppIntents"),
                    systemImageName: "waveform")
        AppShortcut(intent: NewChatIntent(),
                    phrases: [
                        "New \(.applicationName) chat",
                        "Start a new chat in \(.applicationName)",
                    ],
                    shortTitle: LocalizedStringResource("New Chat", table: "AppIntents"),
                    systemImageName: "square.and.pencil")
        AppShortcut(intent: SendMessageIntent(),
                    phrases: [
                        "Send a message to \(.applicationName)",
                        "Message \(.applicationName)",
                    ],
                    shortTitle: LocalizedStringResource("Send Message", table: "AppIntents"),
                    systemImageName: "paperplane")
    }
}

#if DEBUG
/// A shortcut without Siri, for simulator runs: BINY_DEV_INTENT=voice |
/// new | send:<words>, run through the intent's own perform() at launch
/// (a cold start) or BINY_DEV_INTENT_DELAY seconds in (the app open).
enum DevIntent {
    @MainActor static func runFromEnvironment() {
        let env = ProcessInfo.processInfo.environment
        guard let raw = env["BINY_DEV_INTENT"], !raw.isEmpty else { return }
        let delay = Double(env["BINY_DEV_INTENT_DELAY"] ?? "") ?? 0
        Task { @MainActor in
            if delay > 0 { try? await Task.sleep(for: .seconds(delay)) }
            if raw == "voice" {
                _ = try? await StartVoiceChatIntent().perform()
            } else if raw == "new" {
                _ = try? await NewChatIntent().perform()
            } else if raw.hasPrefix("send:") {
                var intent = SendMessageIntent()
                intent.text = String(raw.dropFirst(5))
                _ = try? await intent.perform()
            }
        }
    }
}
#endif
