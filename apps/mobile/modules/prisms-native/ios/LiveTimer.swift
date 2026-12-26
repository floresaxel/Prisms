import ActivityKit
import Foundation

/**
 The one Live Activity Prisms has: what is being timed, or the break.

 Starting is immediate, changing and ending take a moment, so everything goes in
 line: what was asked for last is what stays.

 iOS ends a Live Activity after eight hours. The app asks for it again whenever it
 comes back on screen (src/lib/live-timer.tsx), which starts a new one then.
 */
@available(iOS 16.2, *)
enum LiveTimer {
  private typealias Running = Activity<PrismsLiveAttributes>

  private static let lock = NSLock()
  private static var line: Task<Void, Never>?
  /// The one swiped away on the Lock Screen: it stays away until something else is timed.
  private static var last: Running?

  private static func enqueue(_ work: @escaping @Sendable () async -> Void) {
    lock.lock()
    defer { lock.unlock() }
    let before = line
    line = Task {
      await before?.value
      await work()
    }
  }

  /// Says whether iOS lets Prisms show one at all.
  static func show(_ state: PrismsLiveAttributes.ContentState) -> Bool {
    guard ActivityAuthorizationInfo().areActivitiesEnabled else { return false }
    enqueue { await put(state) }
    return true
  }

  static func hide() {
    enqueue {
      last = nil
      for activity in Running.activities { await activity.end(nil, dismissalPolicy: .immediate) }
    }
  }

  private static func put(_ state: PrismsLiveAttributes.ContentState) async {
    // within its eight hours only the user can have taken it away; after that it was iOS
    if let last, last.activityState == .dismissed, last.content.state.at == state.at, last.content.state.countdown == state.countdown,
      Date().timeIntervalSince(state.at) < 8 * 3600 { return }

    // a break that is over says so by itself; a timer is never out of date
    let content = ActivityContent(state: state, staleDate: state.countdown ? max(state.at, Date().addingTimeInterval(1)) : nil)
    let shown = Running.activities.filter { $0.activityState == .active || $0.activityState == .stale }
    if let one = shown.first {
      await one.update(content)
      last = one
    }
    // left over from before the app was last closed, or ended by iOS but still on the Lock Screen
    for activity in Running.activities where activity.id != shown.first?.id { await activity.end(nil, dismissalPolicy: .immediate) }
    if shown.isEmpty {
      // refused when the app is not on screen (any more): it is asked for again when it is
      last = try? Running.request(attributes: PrismsLiveAttributes(), content: content, pushType: nil)
    }
  }
}
