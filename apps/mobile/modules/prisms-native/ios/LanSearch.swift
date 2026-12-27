import Darwin
import Foundation
import Network

/// The networks this iPhone is on, and who is on them.
enum LanSearch {
  static let queue = DispatchQueue(label: "prisms.lan-search", qos: .userInitiated)

  /// An app gets 256 files and connections in all, and Prisms has some of its own open.
  private static let atOnce = 64

  /// Wi-Fi (and cable) first, then the iPhone's own hotspot. Never the mobile network: only strangers there.
  static func networks() -> [String] {
    var head: UnsafeMutablePointer<ifaddrs>?
    guard getifaddrs(&head) == 0, let first = head else { return [] }
    defer { freeifaddrs(first) }
    var cable: [String] = []
    var hotspot: [String] = []
    var next: UnsafeMutablePointer<ifaddrs>? = first
    while let entry = next {
      next = entry.pointee.ifa_next
      let flags = Int32(bitPattern: entry.pointee.ifa_flags)
      guard
        flags & IFF_UP != 0, flags & IFF_LOOPBACK == 0,
        let address = ipv4(entry.pointee.ifa_addr), isPrivate(address),
        let mask = ipv4(entry.pointee.ifa_netmask)
      else { continue }
      let name = String(cString: entry.pointee.ifa_name)
      let text = "\(address >> 24).\(address >> 16 & 255).\(address >> 8 & 255).\(address & 255)/\(mask.nonzeroBitCount)"
      if name.hasPrefix("en") {
        cable.append(text)
      } else if name.hasPrefix("bridge") {
        hotspot.append(text)
      }
    }
    return cable + hotspot
  }

  private static func ipv4(_ address: UnsafeMutablePointer<sockaddr>?) -> UInt32? {
    guard let address, address.pointee.sa_family == sa_family_t(AF_INET) else { return nil }
    return address.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { UInt32(bigEndian: $0.pointee.sin_addr.s_addr) }
  }

  private static func isPrivate(_ a: UInt32) -> Bool {
    a >> 24 == 10 || a >> 20 == 0xAC1 || a >> 16 == 0xC0A8
  }

  private struct Knock {
    let file: Int32
    let host: String
    let until: UInt64
  }

  private static func now() -> UInt64 { DispatchTime.now().uptimeNanoseconds / 1_000_000 }

  /**
   Which of `hosts` open the door on `port`. Whoever does first ends the wait: the
   caller sees who that is, and can go on with the rest. Each is given its share of
   the time, so that the last ones are asked too.
   */
  static func knock(_ hosts: [String], port: Int, ms: Int) -> [String] {
    var queue = hosts[...]
    var waiting: [Knock] = []
    var answered: [String] = []
    defer { waiting.forEach { Darwin.close($0.file) } }
    let turns = max(1, (hosts.count + atOnce - 1) / atOnce)
    let share = UInt64(max(250, ms / turns))
    var end = now() + UInt64(max(0, ms))

    while true {
      while waiting.count < atOnce, let host = queue.popFirst() {
        guard let file = connection(to: host, port: port) else { continue }
        waiting.append(Knock(file: file, host: host, until: now() + share))
      }
      let time = now()
      guard !waiting.isEmpty, time < end else { break }

      var polls = waiting.map { pollfd(fd: $0.file, events: Int16(POLLOUT), revents: 0) }
      _ = poll(&polls, nfds_t(polls.count), Int32(min(end - time, 40)))

      var still: [Knock] = []
      for (knock, polled) in zip(waiting, polls) {
        if polled.revents != 0 {
          var error: Int32 = 0
          var size = socklen_t(MemoryLayout<Int32>.size)
          let read = getsockopt(knock.file, SOL_SOCKET, SO_ERROR, &error, &size)
          if read == 0, error == 0, polled.revents & Int16(POLLOUT) != 0, polled.revents & Int16(POLLHUP | POLLERR | POLLNVAL) == 0 {
            answered.append(knock.host)
          }
          Darwin.close(knock.file)
        } else if now() >= knock.until {
          Darwin.close(knock.file)
        } else {
          still.append(knock)
        }
      }
      waiting = still
      if !answered.isEmpty {
        // someone is there: a moment for the ones already asked, and nobody new
        queue = []
        end = min(end, now() + 100)
      }
    }
    return answered
  }

  /// A connection on its way to `host`, or nil when there is no way there.
  private static func connection(to host: String, port: Int) -> Int32? {
    var to = sockaddr_in()
    to.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
    to.sin_family = sa_family_t(AF_INET)
    to.sin_port = UInt16(truncatingIfNeeded: port).bigEndian
    guard inet_pton(AF_INET, host, &to.sin_addr) == 1 else { return nil }
    let file = socket(AF_INET, SOCK_STREAM, 0)
    guard file >= 0 else { return nil }
    _ = fcntl(file, F_SETFL, fcntl(file, F_GETFL) | O_NONBLOCK)
    let result = withUnsafePointer(to: &to) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.connect(file, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) }
    }
    if result == 0 || errno == EINPROGRESS { return file }
    Darwin.close(file)
    return nil
  }
}

/**
 Asks the network who offers Prisms (`_prisms._tcp`, answered by
 scripts/phone-mdns.mjs on the computer) and turns each answer into an address.

 A result only has a name. The system finds the address when a connection to it is
 opened, and by then it is also known that the computer can be reached. The first
 time ever, iOS asks the user whether Prisms may look around on the network; until
 that is answered nothing is found, and the caller looks again.
 */
final class BonjourSearch {
  private let queue = DispatchQueue(label: "prisms.bonjour", qos: .userInitiated)
  private var browser: NWBrowser?
  private var connections: [NWEndpoint: NWConnection] = [:]
  private var found: [String] = []
  private var done: (([String]) -> Void)?

  func run(ms: Int) async -> [String] {
    await withCheckedContinuation { continuation in
      queue.async {
        self.done = { continuation.resume(returning: $0) }
        let browser = NWBrowser(for: .bonjour(type: "_prisms._tcp", domain: nil), using: NWParameters())
        browser.browseResultsChangedHandler = { results, _ in
          for result in results { self.visit(result.endpoint) }
        }
        self.browser = browser
        browser.start(queue: self.queue)
        self.finish(after: ms)
      }
    }
  }

  private func visit(_ endpoint: NWEndpoint) {
    guard done != nil, connections[endpoint] == nil else { return }
    let parameters = NWParameters.tcp
    if let ip = parameters.defaultProtocolStack.internetProtocol as? NWProtocolIP.Options {
      ip.version = .v4
    }
    let connection = NWConnection(to: endpoint, using: parameters)
    connections[endpoint] = connection
    connection.stateUpdateHandler = { [weak connection] state in
      guard let connection, case .ready = state else { return }
      if case let .hostPort(host: .ipv4(address), port: port)? = connection.currentPath?.remoteEndpoint {
        // written as "192.168.1.20%en0" when it belongs to one of several networks
        let ip = "\(address)".prefix { $0 != "%" }
        self.found.append("\(ip):\(port.rawValue)")
        // someone is there: give another computer a moment, not the whole wait
        self.finish(after: 150)
      }
      connection.cancel()
    }
    connection.start(queue: queue)
  }

  private func finish(after ms: Int) {
    queue.asyncAfter(deadline: .now() + .milliseconds(max(0, ms))) {
      guard let done = self.done else { return }
      self.done = nil
      self.browser?.cancel()
      self.browser = nil
      self.connections.values.forEach { $0.cancel() }
      self.connections = [:]
      done(self.found)
    }
  }
}
