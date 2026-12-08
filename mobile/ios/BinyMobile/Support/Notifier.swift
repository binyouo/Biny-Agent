import UIKit
import UserNotifications

/// 本地通知：只在与电脑的连接仍在、收到主机推送时发出，不接远程推送。
/// 进入后台时申请一小段系统允许的后台执行时间，让连接多保持一会儿；到期即结束，不声明后台模式。
@MainActor
final class Notifier: NSObject, UNUserNotificationCenterDelegate {
    var onOpen: ((ChatRoute) -> Void)?
    private var backgroundTask: UIBackgroundTaskIdentifier = .invalid

    override init() {
        super.init()
        // 冷启动时点通知也要能打开会话，代理须在启动阶段就设好。
        UNUserNotificationCenter.current().delegate = self
    }

    /// 连上电脑后在前台询问一次；用户拒绝后不再打扰，通知照常静默丢弃。
    func requestAuthorizationIfNeeded() {
        Task {
            let center = UNUserNotificationCenter.current()
            guard await center.notificationSettings().authorizationStatus == .notDetermined else { return }
            _ = try? await center.requestAuthorization(options: [.alert, .sound])
        }
    }

    func post(id: String, route: ChatRoute, title: String, body: String) {
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.sound = .default
        content.threadIdentifier = route.sessionId
        content.userInfo = ["projectId": route.projectId, "projectName": route.projectName, "sessionId": route.sessionId, "title": route.title]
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
        let info = response.notification.request.content.userInfo
        guard let projectId = info["projectId"] as? String, let sessionId = info["sessionId"] as? String else { return }
        let route = ChatRoute(projectId: projectId, projectName: info["projectName"] as? String ?? "", sessionId: sessionId, title: info["title"] as? String ?? "")
        await MainActor.run { onOpen?(route) }
    }
}
