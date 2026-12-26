#if canImport(ActivityKit)
import ActivityKit
import Foundation

/**
 What the app tells the Lock Screen and the Dynamic Island about the running timer
 (or break). The clock is not among it: the system ticks that by itself from `at`.

 This file is part of both the app and the PrismsLive extension that draws it:
 `plugins/with-ios-extensions.js` copies it over. The two find each other by the
 name of this type and by how it is written down, so it must be the same in both.
 */
@available(iOS 16.1, *)
struct PrismsLiveAttributes: ActivityAttributes {
  struct ContentState: Codable, Hashable {
    var title: String
    var text: String

    /// When it started; with `countdown`, when it ends.
    var at: Date
    var countdown: Bool

    /// Where a tap goes, and what the button says and does. All of it opens the app, which does the rest.
    var url: String
    var actionLabel: String?
    var actionUrl: String?
  }
}
#endif
