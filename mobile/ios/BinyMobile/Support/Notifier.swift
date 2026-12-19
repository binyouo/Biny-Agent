import UIKit
import UserNotifications

/// 本地通知：只在与电脑的连接仍在、收到主机推送时发出，不接远程推送。
/// 进入后台时申请一小段系统允许的后台执行时间，让连接多保持一会儿；到期即结束，不声明后台模式。
@MainActor
final class Notifier: NSObject, UNUserNotificationCenterDelegate {
    /// 用户在通知上点的一次操作。
    struct Response {
        let id: String
        let route: ChatRoute
        let computerId: String
        let prompt: NotificationPrompt
        let action: NotificationPrompt.Action
        let text: String?
    }

    var onOpen: ((ChatRoute) -> Void)?
    var onRespond: ((Response) async -> Void)?
    private var backgroundTask: UIBackgroundTaskIdentifier = .invalid

    override init() {
        super.init()
        // 冷启动时点通知也要能打开会话，代理须在启动阶段就设好。
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        center.setNotificationCategories(Set(NotificationPrompt.categories.map { category in
            UNNotificationCategory(identifier: category, actions: NotificationPrompt.actions(category: category).map(Self.button), intentIdentifiers: [])
        }))
    }

    /// 锁屏上的操作都要先解锁：它们会让电脑执行或停下事情。
    private static func button(_ action: NotificationPrompt.Action) -> UNNotificationAction {
        switch action {
        case .allow: return UNNotificationAction(identifier: action.rawValue, title: "允许一次", options: .authenticationRequired)
        case .deny: return UNNotificationAction(identifier: action.rawValue, title: "拒绝", options: [.authenticationRequired, .destructive])
        case .answer: return UNTextInputNotificationAction(identifier: action.rawValue, title: "回答", options: .authenticationRequired, textInputButtonTitle: "发送", textInputPlaceholder: "你的回答")
        case .reply: return UNTextInputNotificationAction(identifier: action.rawValue, title: "回复", options: .authenticationRequired, textInputButtonTitle: "发送", textInputPlaceholder: "接着说")
        }
    }

    /// 连上电脑后在前台询问一次；用户拒绝后不再打扰，通知照常静默丢弃。
    func requestAuthorizationIfNeeded() {
        Task {
            let center = UNUserNotificationCenter.current()
            guard await center.notificationSettings().authorizationStatus == .notDetermined else { return }
            _ = try? await center.requestAuthorization(options: [.alert, .sound])
        }
    }

    func post(id: String, route: ChatRoute, computerId: String, title: String, body: String, prompt: NotificationPrompt? = nil) {
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.sound = .default
        content.threadIdentifier = route.sessionId
        content.userInfo = ["projectId": route.projectId, "projectName": route.projectName, "sessionId": route.sessionId, "title": route.title, "computerId": computerId]
        if let prompt, let data = try? JSONEncoder().encode(prompt) {
            content.userInfo["prompt"] = data
            content.categoryIdentifier = prompt.category
        }
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: id, content: content, trigger: nil))
    }

    func enterBackground() {
        guard backgroundTask == .invalid else { return }
        backgroundTask = UIApplication.shared.beginBackgroundTask(withName: "Biny connection") { [weak self] in
            MainActor.assumeIsolated { self?.endBackground() }
        }
    }

    func endBackground() {
        guard backgroundTask != .invalid else { return }
        UIApplication.shared.endBackgroundTask(backgroundTask)
        backgroundTask = .invalid
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .list, .sound]
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        let request = response.notification.request
        let info = request.content.userInfo
        guard let projectId = info["projectId"] as? String, let sessionId = info["sessionId"] as? String else { return }
        let route = ChatRoute(projectId: projectId, projectName: info["projectName"] as? String ?? "", sessionId: sessionId, title: info["title"] as? String ?? "")
        guard let action = NotificationPrompt.Action(rawValue: response.actionIdentifier) else {
            await MainActor.run { onOpen?(route) }
            return
        }
        guard let data = info["prompt"] as? Data, let prompt = try? JSONDecoder().decode(NotificationPrompt.self, from: data) else { return }
        // 等这次提交有结果再返回：系统据此让 App 在后台多运行一会儿。
        await onRespond?(Response(id: request.identifier, route: route, computerId: info["computerId"] as? String ?? "", prompt: prompt, action: action,
                                  text: (response as? UNTextInputNotificationResponse)?.userText))
    }
}
