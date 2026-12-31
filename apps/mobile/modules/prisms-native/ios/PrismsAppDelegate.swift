import ExpoModulesCore
import UIKit

/// The menu of the app's icon. Its entries carry the same links everything else opens the app with.
enum Shortcuts {
  static let arrived = Notification.Name("prisms.arrived")
  private static let lock = NSLock()
  private static var waiting: String?

  static func set(_ items: [ShortcutSpec]) {
    UIApplication.shared.shortcutItems = items.map { item in
      UIApplicationShortcutItem(
        type: item.id,
        localizedTitle: item.label,
        localizedSubtitle: nil,
        icon: UIApplicationShortcutIcon(systemImageName: symbol(item.icon)),
        userInfo: ["url": item.url as NSString]
      )
    }
  }

  private static func symbol(_ icon: String) -> String {
    switch icon {
    case "add": return "plus"
    case "note": return "book"
    default: return "calendar"
    }
  }

  static func put(_ item: UIApplicationShortcutItem) -> Bool {
    guard let url = item.userInfo?["url"] as? String else { return false }
    lock.lock()
    waiting = url
    lock.unlock()
    NotificationCenter.default.post(name: arrived, object: nil)
    return true
  }

  static func take() -> String? {
    lock.lock()
    defer { lock.unlock() }
    let url = waiting
    waiting = nil
    return url
  }
}

/// What has to happen before, or without, any JavaScript.
public final class PrismsAppDelegate: ExpoAppDelegateSubscriber {
  public func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
    keepOutOfBackups()
    Pairing.install()
    return false
  }

  /// Called for a cold start too, right after the launch.
  public func application(_ application: UIApplication, performActionFor shortcutItem: UIApplicationShortcutItem, completionHandler: @escaping (Bool) -> Void) {
    completionHandler(Shortcuts.put(shortcutItem))
  }

  /**
   The computer has everything, and what this iPhone has not sent yet belongs to this
   iPhone alone: put back on a second one, both would send it. So, as on Android
   (`allowBackup: false`), all of it is marked to be left out of the backups that go
   to iCloud or a computer: the data, the sign-in, and texts shared into the app.
   */
  private func keepOutOfBackups() {
    let files = FileManager.default
    var places = [FileManager.SearchPathDirectory.documentDirectory, .applicationSupportDirectory]
      .compactMap { files.urls(for: $0, in: .userDomainMask).first }
    if let library = files.urls(for: .libraryDirectory, in: .userDomainMask).first {
      // the sign-in is a cookie, and this is where iOS keeps those
      places.append(library.appendingPathComponent("Cookies", isDirectory: true))
      places.append(library.appendingPathComponent("Preferences", isDirectory: true))
    }
    if let group = Bundle.main.object(forInfoDictionaryKey: "PrismsAppGroup") as? String,
      let drawer = files.containerURL(forSecurityApplicationGroupIdentifier: group) {
      places.append(drawer.appendingPathComponent("Library/Preferences", isDirectory: true))
    }
    for var folder in places {
      try? files.createDirectory(at: folder, withIntermediateDirectories: true)
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      try? folder.setResourceValues(values)
    }
  }
}
