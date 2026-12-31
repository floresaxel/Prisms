import ExpoModulesCore
import UIKit

/// What the live (running timer / break) activity says.
struct LiveOptions: Record {
  @Field var title: String = ""
  @Field var text: String = ""

  /// Epoch ms the clock counts up from, or down to when `countdown`.
  @Field var at: Double = 0
  @Field var countdown: Bool = false

  /// Opened by tapping it.
  @Field var url: String = "prisms://today"
  @Field var actionLabel: String?
  @Field var actionUrl: String?
}

/// One entry of the app icon's long-press menu.
struct ShortcutSpec: Record {
  @Field var id: String = ""
  @Field var label: String = ""
  @Field var url: String = ""

  /// `add`, `note` or `door`.
  @Field var icon: String = "door"
}

/**
 The iPhone's side of `modules/prisms-native`: the same functions the Android
 module has (PrismsNativeModule.kt), each done the way iOS does it.

 - The running timer is a Live Activity: the Lock Screen and the Dynamic Island
   tick its clock by themselves, with the app closed (LiveTimer.swift).
 - "Share → Prisms" and the icon's menu are handled outside this module, before
   any JavaScript runs. What they bring waits in SharedInbox and Shortcuts until
   it is asked for; `onArrived` only says that it is worth asking.
 - The computer is looked for with Bonjour. An app may not broadcast on iOS.
 */
public final class PrismsNativeModule: Module {
  private var arrivals: NSObjectProtocol?

  public func definition() -> ModuleDefinition {
    Name("PrismsNative")

    Events("onArrived")

    OnCreate {
      arrivals = NotificationCenter.default.addObserver(forName: Shortcuts.arrived, object: nil, queue: nil) { [weak self] _ in
        self?.sendEvent("onArrived")
      }
    }

    OnDestroy {
      if let arrivals {
        NotificationCenter.default.removeObserver(arrivals)
      }
      arrivals = nil
    }

    // back on screen, perhaps because something was shared into the app
    OnAppBecomesActive {
      sendEvent("onArrived")
    }

    Function("showLive") { (options: LiveOptions) -> Bool in
      guard #available(iOS 16.2, *) else { return false }
      return LiveTimer.show(
        PrismsLiveAttributes.ContentState(
          // one line of each is shown, and iOS takes no more than 4 KB in all
          title: String(options.title.prefix(120)),
          text: String(options.text.prefix(160)),
          at: Date(timeIntervalSince1970: options.at / 1000),
          countdown: options.countdown,
          url: options.url,
          actionLabel: options.actionLabel,
          actionUrl: options.actionUrl
        )
      )
    }

    Function("hideLive") {
      if #available(iOS 16.2, *) {
        LiveTimer.hide()
      }
    }

    /// Text another app shared into this one; read once.
    Function("takeSharedText") { () -> String? in
      SharedInbox.take()
    }

    /// Signed out: what was shared and never taken goes too.
    Function("forgetShared") {
      SharedInbox.clear()
    }

    /// The link of the menu entry the app was opened with; read once.
    Function("takeShortcut") { () -> String? in
      Shortcuts.take()
    }

    Function("setShortcuts") { (items: [ShortcutSpec]) -> Bool in
      DispatchQueue.main.async { Shortcuts.set(items) }
      return true
    }

    /// How many seconds the clocks of `zone` are ahead of UTC at `at` (epoch ms).
    /// It knows every name a zone has, and no switch in Settings changes it.
    Function("zoneOffset") { (zone: String, at: Double) -> Int? in
      TimeZone(identifier: zone)?.secondsFromGMT(for: Date(timeIntervalSince1970: at / 1000))
    }

    /// The local networks this iPhone is on: its own address there and their size, "192.168.1.24/24".
    Function("lanAddresses") { () -> [String] in
      LanSearch.networks()
    }

    /// Who offers Prisms on them, "192.168.1.20:8787", after `ms` at most. (Android shouts `call` at `port` instead.)
    AsyncFunction("discover") { (port: Int, _: String, ms: Int) async -> [String] in
      let found = await BonjourSearch().run(ms: ms)
      #if targetEnvironment(simulator)
      // The computer is the Mac the simulator runs on. Knocking leaves out the phone's
      // own address, which is that Mac's, and macOS may keep a program from speaking Bonjour.
      return found.isEmpty ? ["127.0.0.1:\(port)"] : found
      #else
      return found
      #endif
    }

    /// Which of `hosts` take a connection on `port`, after `ms` at most.
    AsyncFunction("knock") { (hosts: [String], port: Int, ms: Int) -> [String] in
      LanSearch.knock(hosts, port: port, ms: ms)
    }
    .runOnQueue(LanSearch.queue)

    /// Trust servers whose certificate carries one of `keys` (Pairing.swift).
    Function("trustComputer") { (keys: [String]) in
      Pairing.trust(keys)
    }

    /// Which key the server at `host` has, and what it says of itself, within `ms`.
    AsyncFunction("identify") { (host: String, port: Int, ms: Int) async -> [String: String]? in
      await Pairing.identify(host: host, port: port, ms: ms)
    }

    /// Give the server at `to` the cookies of the one at `from`: the same one, at a new address.
    Function("copyCookies") { (from: String, to: String) -> Bool in
      Pairing.copyCookies(from: from, to: to)
    }
  }
}
