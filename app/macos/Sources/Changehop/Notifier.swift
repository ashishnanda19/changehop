import AppKit
import ChangehopKit
import UserNotifications

/// macOS's own notifications. A click opens a screen; there is no Approve button on them, on purpose.
@MainActor
final class Notifier: NSObject, Notices, UNUserNotificationCenterDelegate {
    /// Set once the store is there.
    var open: ((Notice.Place) -> Void)?
    private var center: UNUserNotificationCenter { .current() }

    /// Before the app has finished launching, so that a click that starts it is not lost.
    func start() { center.delegate = self }

    func mayShow() async -> Bool { await center.notificationSettings().authorizationStatus == .authorized }

    func ask() async {
        #if DEBUG
        // Pictures of the screens must not make macOS ask.
        if ProcessInfo.processInfo.environment["CHANGEHOP_APP_TEST_KEY"] != nil { return }
        #endif
        guard await center.notificationSettings().authorizationStatus == .notDetermined else { return }
        _ = try? await center.requestAuthorization(options: [.alert])
    }

    func show(_ notice: Notice) async -> Bool {
        guard await mayShow() else { return false }
        let content = UNMutableNotificationContent()
        content.title = notice.title
        content.body = notice.body
        content.userInfo = ["project": notice.project, "change": notice.change ?? "", "run": notice.run ?? "", "receipt": notice.receipt.map(String.init) ?? ""]
        do {
            try await center.add(UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil))
            return true
        } catch {
            return false
        }
    }

    // While the app is in front, too: the change may be in another project.
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions { [.banner, .list] }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        let info = response.notification.request.content.userInfo
        guard response.actionIdentifier == UNNotificationDefaultActionIdentifier, let project = info["project"] as? String else { return }
        func text(_ key: String) -> String? { (info[key] as? String).flatMap { $0.isEmpty ? nil : $0 } }
        let place = Notice.Place(project: project, change: text("change"), run: text("run"), receipt: text("receipt").flatMap(Int.init))
        await MainActor.run { open?(place) }
    }
}
