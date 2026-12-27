import ActivityKit
import SwiftUI
import WidgetKit

/**
 The running timer (or the break) outside the app: on the Lock Screen, and in the
 Dynamic Island of the iPhones that have one. The system ticks the clock; the app
 only says what is timed and since when (modules/prisms-native/ios/LiveTimer.swift).
 */
@main
struct PrismsLiveBundle: WidgetBundle {
  var body: some Widget {
    PrismsLiveTimer()
  }
}

struct PrismsLiveTimer: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: PrismsLiveAttributes.self) { context in
      LockScreen(state: context.state, over: context.isStale)
        .activityBackgroundTint(Brand.ink.opacity(0.88))
        .activitySystemActionForegroundColor(.white)
        .widgetURL(URL(string: context.state.url))
    } dynamicIsland: { context in
      DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          Mark(size: 34).padding(.leading, 4)
        }
        DynamicIslandExpandedRegion(.trailing) {
          Clock(state: context.state, over: context.isStale)
            .font(.title2.weight(.semibold))
            .frame(width: 92)
        }
        DynamicIslandExpandedRegion(.center) {
          Text(context.state.title)
            .font(.headline)
            .lineLimit(1)
        }
        DynamicIslandExpandedRegion(.bottom) {
          HStack(spacing: 12) {
            Text(Brand.line(context.state, over: context.isStale))
              .font(.subheadline)
              .foregroundStyle(.secondary)
              .lineLimit(1)
            Spacer(minLength: 0)
            Action(state: context.state)
          }
          .padding(.horizontal, 4)
        }
      } compactLeading: {
        Mark(size: 21)
      } compactTrailing: {
        Clock(state: context.state, over: context.isStale)
          .font(.subheadline.weight(.semibold))
          .frame(width: 54)
      } minimal: {
        Mark(size: 21)
      }
      .widgetURL(URL(string: context.state.url))
      .keylineTint(Brand.door)
    }
  }
}

private struct LockScreen: View {
  let state: PrismsLiveAttributes.ContentState
  let over: Bool

  var body: some View {
    HStack(spacing: 13) {
      Mark(size: 38)
      VStack(alignment: .leading, spacing: 2) {
        Text(state.title)
          .font(.headline)
          .lineLimit(1)
        Text(Brand.line(state, over: over))
          .font(.subheadline)
          .foregroundStyle(.white.opacity(0.7))
          .lineLimit(1)
      }
      Spacer(minLength: 4)
      VStack(alignment: .trailing, spacing: 7) {
        Clock(state: state, over: over)
          .font(.title2.weight(.semibold))
          .frame(width: 98)
        Action(state: state)
      }
    }
    .foregroundStyle(.white)
    .padding(.horizontal, 16)
    .padding(.vertical, 14)
  }
}

/**
 Counts by itself: up from when it started, or down to the end of the break and, once
 that has passed, up again: how far over it is. A ticking text takes all the width it
 is offered, so whoever shows it says how much that is.
 */
private struct Clock: View {
  let state: PrismsLiveAttributes.ContentState
  let over: Bool

  var body: some View {
    Text(state.at, style: .timer)
      .monospacedDigit()
      .multilineTextAlignment(.trailing)
      .lineLimit(1)
      .minimumScaleFactor(0.6)
      .foregroundStyle(state.countdown && over ? Brand.late : .white)
      .accessibilityLabel(Text(state.countdown ? "Break, " : "Running for ") + Text(state.at, style: .timer))
  }
}

/// Stop, or back to work. It opens the app, which knows what to do with the link.
private struct Action: View {
  let state: PrismsLiveAttributes.ContentState

  var body: some View {
    if let label = state.actionLabel, let link = state.actionUrl, let url = URL(string: link) {
      Link(destination: url) {
        Text(label)
          .font(.subheadline.weight(.semibold))
          .foregroundStyle(.white)
          .padding(.horizontal, 14)
          .padding(.vertical, 6)
          .background(Capsule().fill(Brand.door))
      }
    }
  }
}

private enum Brand {
  static let ink = Color(red: 14 / 255, green: 23 / 255, blue: 38 / 255)
  static let door = Color(red: 47 / 255, green: 107 / 255, blue: 255 / 255)
  static let late = Color(red: 255 / 255, green: 155 / 255, blue: 155 / 255)

  static func line(_ state: PrismsLiveAttributes.ContentState, over: Bool) -> String {
    state.countdown && over ? "Your break is over" : state.text
  }
}

/// The logo: the pentagon, and the blue door in it (the one ring between them is too fine at these sizes).
private struct Mark: View {
  let size: CGFloat

  var body: some View {
    ZStack {
      Pentagon(points: [(100, 18), (179.9, 76), (149.4, 170), (50.6, 170), (20.1, 76)])
        .stroke(.white, style: StrokeStyle(lineWidth: size * 0.075, lineJoin: .round))
      Pentagon(points: [(100, 104), (135, 129.4), (121.6, 170), (78.4, 170), (65, 129.4)])
        .fill(Brand.door)
    }
    .frame(width: size, height: size)
    .accessibilityHidden(true)
  }
}

private struct Pentagon: Shape {
  /// In the logo's own box: 188 across, starting at (6, 0).
  let points: [(CGFloat, CGFloat)]

  func path(in rect: CGRect) -> Path {
    let scale = min(rect.width, rect.height) / 188
    var path = Path()
    path.addLines(points.map { CGPoint(x: rect.minX + ($0.0 - 6) * scale, y: rect.minY + $0.1 * scale) })
    path.closeSubpath()
    return path
  }
}
