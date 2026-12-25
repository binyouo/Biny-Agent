// Phone notifications. The thread socket dies the moment the phone locks,
// so "the reply finished" and "Biny has a question" reach a pocketed phone
// only through Apple Push: the Mac hands the notification to the relay,
// the relay signs it and Apple delivers it here. This file owns the three
// things iOS asks of us — permission, the device token, and what to do
// when a notification is shown or tapped. The policy (when the Mac pushes
// at all) lives on the Mac; the phone only registers and opens threads.

import Foundation
import UIKit
import UserNotifications

/// Bridges UIKit's delegate callbacks into `AppModel`.
final class AppDelegate: NSObject, UIApplicationDelegate {
    /// Set by `BinyApp` before the first scene connects.
    static weak var app: AppModel?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = PushCenter.shared
        UNUserNotificationCenter.current().setNotificationCategories(AgentNotificationAction.categories)
        PlainProse.warmUp()
        return true
    }

    /// Every way but upside down on a phone-width window, unless a page
    /// narrows it; every way on an iPad or an open iPhone Duo (see
    /// OrientationLock).
    func application(_ application: UIApplication, supportedInterfaceOrientationsFor window: UIWindow?) -> UIInterfaceOrientationMask {
        OrientationLock.supported(for: window)
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        let hex = deviceToken.map { String(format: "%02x", $0) }.joined()
        Log.app.info("push token received (\(hex.prefix(8))…)")
        Self.app?.didReceivePushToken(hex)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        Log.app.error("push registration failed: \(error.localizedDescription)")
    }
}

/// What the Mac put under `biny` in the APNs payload.
struct PushInfo: Sendable {
    let threadId: String
    let kind: String
    /// Which paired Mac sent it (`Pairing.pushKey`); absent from older Macs.
    let mac: String?
    /// An agent's pane, and the screen its question was read from.
    let paneId: String?
    let screen: String?
    /// A legion's (kind `legion`): its operation, the question when it is
    /// one, the commander's conversation (a Lead ref), and the computer a
    /// herdr pane runs on when it isn't the sender (a push key).
    let legionOp: String?
    let legionAsk: String?
    let lead: String?
    let computerId: String?
    /// Sent silently: the phone asked for no sound (`NotifyPrefs`).
    let quiet: Bool
    /// A summary of this many pushes held back (`batch`); the rest of the
    /// keys are its newest item's, so a tap opens that one.
    let digest: Int?
    /// A herdr-core agent's terminal across computers ("<core>|<addr>").
    let mesh: String?

    init?(_ userInfo: [AnyHashable: Any]) {
        guard let biny = userInfo["biny"] as? [String: Any], let threadId = biny["threadId"] as? String, !threadId.isEmpty else { return nil }
        self.threadId = threadId
        kind = biny["kind"] as? String ?? "reply"
        mac = biny["mac"] as? String
        paneId = biny["paneId"] as? String
        screen = biny["screen"] as? String
        func text(_ k: String) -> String? { (biny[k] as? String).flatMap { $0.isEmpty ? nil : $0 } }
        legionOp = text("legionOp")
        legionAsk = text("legionAsk")
        lead = text("lead")
        computerId = text("computerId")
        quiet = text("quiet") == "1"
        digest = text("digest").flatMap(Int.init)
        mesh = text("mesh")
    }

    /// A legion question: it waits on the person, so it shows even over
    /// its own conversation, and its tap opens the battle sheet.
    var isLegionQuestion: Bool { kind == "legion" && legionOp != nil && legionAsk != nil }
}

extension PushCenter {
    /// Takes a chat's reply notifications off the phone once it's read.
    nonisolated static func removeReplyNotifications(threadId: String) {
        UNUserNotificationCenter.current().getDeliveredNotifications { notes in
            let ids = notes.filter {
                guard let info = PushInfo($0.request.content.userInfo) else { return false }
                return info.threadId == threadId && info.kind == "reply" && info.paneId == nil
            }.map(\.request.identifier)
            if !ids.isEmpty { UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: ids) }
        }
    }
}

/// Permission state and the notification-center delegate. `@MainActor`
/// because everything it touches (the model, UIApplication) is.
@MainActor
final class PushCenter: NSObject, UNUserNotificationCenterDelegate {
    static let shared = PushCenter()

    private(set) var status: UNAuthorizationStatus = .notDetermined

    /// Reads the current permission; on an authorized phone also asks
    /// UIKit for the token again (it is not persisted and can rotate).
    func refresh() async {
        let settings = await UNUserNotificationCenter.current().notificationSettings()
        status = settings.authorizationStatus
        if status == .authorized || status == .provisional || status == .ephemeral {
            UIApplication.shared.registerForRemoteNotifications()
        }
    }

    /// The one-time system prompt. Returns whether the reader said yes.
    func request() async -> Bool {
        #if DEBUG
        // Screenshot runs launch with a dev screen; the system prompt would cover it.
        if ProcessInfo.processInfo.environment["BINY_DEV_SCREEN"] != nil { return false }
        #endif
        let granted = (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])) ?? false
        Log.app.info("notification permission \(granted ? "granted" : "declined")")
        await refresh()
        return granted
    }

    func openSystemSettings() {
        if let url = URL(string: UIApplication.openNotificationSettingsURLString) {
            UIApplication.shared.open(url)
        }
    }

    // MARK: UNUserNotificationCenterDelegate
    //
    // The completion-handler forms, on purpose: with the `async` forms the
    // system's completion runs on whatever thread the continuation resumed,
    // and UIKit's state-restoration hop in the tap path asserts "must be on
    // main thread" (verified crash on the simulator). Here every callback
    // hops to main once and finishes there; only plain values cross over.

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping @Sendable (UNNotificationPresentationOptions) -> Void
    ) {
        let info = PushInfo(notification.request.content.userInfo)
        let delivered = notification.date
        let finished = notification.request.content.categoryIdentifier == AgentNotificationAction.doneCategory
        DispatchQueue.main.async {
            // Arriving while the app is open: the socket may have missed the
            // turn's end (a tunnel dead and not yet noticed).
            if let info, info.kind == "reply" {
                MainActor.assumeIsolated {
                    AppDelegate.app?.replyFinished(threadId: info.threadId, mac: info.mac, at: delivered)
                }
            }
            // The reader is looking at that very conversation (or agent
            // pane): the reply is already on screen, a banner over it would
            // be noise.
            let onScreen = MainActor.assumeIsolated {
                guard let info, UIApplication.shared.applicationState == .active, let app = AppDelegate.app else { return false }
                // A summary speaks for more than the page on screen.
                if info.isLegionQuestion || info.digest != nil { return false }
                if let pane = info.paneId {
                    let sameMac = info.mac == nil || app.pairing?.pushKey == info.mac
                    let scope = sameMac ? nil : app.peerPairing(pushKey: info.mac)?.id
                    return (sameMac || scope != nil) && app.visibleAgentPane == HerdrScope.scoped(pane, scope)
                }
                return app.visibleThread?.threadId == info.threadId
            }
            // With the app open, a pane that finished is already on the
            // agents list: Notification Center only, no banner or sound. A
            // pane that needs you still rings (Discord: xiangri1124).
            // Sent silently (the phone's Sound setting is off): the list only.
            let quiet = info?.quiet == true || finished && MainActor.assumeIsolated { UIApplication.shared.applicationState == .active }
            completionHandler(NotifyPrefs.presentation(onScreen: onScreen, quiet: quiet))
        }
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping @Sendable () -> Void
    ) {
        let tapped = response.actionIdentifier == UNNotificationDefaultActionIdentifier
        let action = AgentNotificationAction(rawValue: response.actionIdentifier)
        let text = (response as? UNTextInputNotificationResponse)?.userText
        let info = PushInfo(response.notification.request.content.userInfo)
        let delivered = response.notification.date
        DispatchQueue.main.async {
            if let action, let info {
                MainActor.assumeIsolated {
                    // Done when the Mac has it; iOS gives a background action
                    // about 30 seconds, the background task asks for the rest.
                    let task = UIApplication.shared.beginBackgroundTask()
                    Task {
                        await AppDelegate.app?.perform(action, on: info, text: text)
                        completionHandler()
                        UIApplication.shared.endBackgroundTask(task)
                    }
                }
                return
            }
            if tapped, let info {
                MainActor.assumeIsolated {
                    Log.app.info("notification tapped → thread \(info.threadId)")
                    if info.kind == "legion", let app = AppDelegate.app {
                        if info.isLegionQuestion, let op = info.legionOp { app.requestedLegion = LegionRequest(op: op, at: .now) }
                        if app.openLegion(info, delivered: delivered) { completionHandler(); return }
                    }
                    if let pane = info.paneId {
                        AppDelegate.app?.openAgentAlert(paneID: pane, threadId: info.threadId, mac: info.mac, mesh: info.mesh, delivered: delivered)
                    } else {
                        AppDelegate.app?.open(threadId: info.threadId, mac: info.mac, replyFinishedAt: info.kind == "reply" ? delivered : nil)
                    }
                }
            }
            completionHandler()
        }
    }
}
