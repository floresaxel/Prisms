import Foundation

/**
 Where "Share → Prisms" leaves a text when it can't open the app with it. The share
 sheet is a small program of its own (targets/PrismsShare) that shares nothing with
 the app but this one drawer, their App Group.

 This file is part of both: `plugins/with-ios-extensions.js` copies it over.
 */
enum SharedInbox {
  private static let key = "shared-texts"
  /// More than anyone shares before opening the app once, and the end of it for a program that won't stop.
  private static let most = 20

  /// Nil when the app was signed without its App Group (some ways to install an app drop it).
  private static var drawer: UserDefaults? {
    guard let group = Bundle.main.object(forInfoDictionaryKey: "PrismsAppGroup") as? String,
      FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group) != nil
    else { return nil }
    return UserDefaults(suiteName: group)
  }

  /// Leave a text there. Says whether that worked.
  static func put(_ text: String) -> Bool {
    guard let drawer else { return false }
    let waiting = drawer.stringArray(forKey: key) ?? []
    guard waiting.count < most else { return false }
    drawer.set(waiting + [text], forKey: key)
    return true
  }

  static func clear() {
    drawer?.removeObject(forKey: key)
  }

  /// The one that waits there longest, once. What else waits is for the next time: each becomes a task of its own.
  static func take() -> String? {
    guard let drawer, var waiting = drawer.stringArray(forKey: key), !waiting.isEmpty else { return nil }
    let text = waiting.removeFirst()
    drawer.set(waiting, forKey: key)
    return text
  }
}
