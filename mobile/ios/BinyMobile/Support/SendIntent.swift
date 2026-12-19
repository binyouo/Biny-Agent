import AppIntents

/// 快捷指令、Siri 和操作按钮里的「发给 Biny」：打开 App，把这句话发到个人助手的主对话。
/// 必须打开 App：和电脑的连接由界面里的网页引擎维持，在后台启动时不能可靠地连上。
struct SendToBinyIntent: AppIntent {
    static let title: LocalizedStringResource = "发给 Biny"
    static let description = IntentDescription("打开 Biny，把一句话发给电脑上的个人助手。")
    static let openAppWhenRun = true

    @Parameter(title: "内容", requestValueDialog: "要对 Biny 说什么？") var text: String
    @Dependency private var app: AppModel

    static var parameterSummary: some ParameterSummary { Summary("把\(\.$text)发给 Biny") }

    @MainActor func perform() async throws -> some IntentResult {
        guard app.hasHost else { throw Failure.unpaired }
        app.queueShortcut(text)
        return .result()
    }

    private enum Failure: Error, CustomLocalizedStringResourceConvertible {
        case unpaired
        var localizedStringResource: LocalizedStringResource { "先在 Biny 里连接你的电脑。" }
    }
}

struct BinyShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: SendToBinyIntent(), phrases: ["发给\(.applicationName)", "告诉\(.applicationName)"], shortTitle: "发给 Biny", systemImageName: "bubble.left")
    }
}
