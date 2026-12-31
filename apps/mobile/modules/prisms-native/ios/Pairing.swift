import CryptoKit
import Foundation
import ObjectiveC
import Security

/**
 Whom this app speaks to, and taking the sign-in along to the computer's new address
 (src/session/server.ts says how this fits together; ComputerTrust.kt is the same for
 Android).

 The user's computer makes its own certificate, so no authority vouches for it: it is
 known by the key in it. A server is let through when its certificate carries the key of
 the computer this iPhone is paired with, or when iOS trusts it anyway (a real deployment).
 */
enum Pairing {
  private static let lock = NSLock()
  private static var keys: Set<String> = []

  /// Keys as base64 of DER, the way the computer writes its own (scripts/phone-tls.mjs).
  static func trust(_ ids: [String]) {
    lock.lock()
    keys = Set(ids)
    lock.unlock()
  }

  private static func isTrusted(_ key: String) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    return keys.contains(key)
  }

  /// The public key in the server's certificate (P-256, which is what the computer makes).
  static func key(of trust: SecTrust) -> String? {
    guard
      let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate],
      let leaf = chain.first,
      let publicKey = SecCertificateCopyKey(leaf),
      let point = SecKeyCopyExternalRepresentation(publicKey, nil) as Data?,
      let p256 = try? P256.Signing.PublicKey(x963Representation: point)
    else { return nil }
    return p256.derRepresentation.base64EncodedString()
  }

  /// What to answer when iOS asks about a server's certificate: yes for the paired computer, else whatever iOS thinks.
  static func answer(_ challenge: URLAuthenticationChallenge) -> (URLSession.AuthChallengeDisposition, URLCredential?) {
    guard
      challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
      let trust = challenge.protectionSpace.serverTrust,
      let key = key(of: trust), isTrusted(key)
    else { return (.performDefaultHandling, nil) }
    return (.useCredential, URLCredential(trust: trust))
  }

  /**
   React Native's `fetch` runs on a URLSession whose delegate is its own class, and that
   class has no opinion on certificates. It is given one here, at launch, before the first
   session is made (a session asks only once what its delegate can do).
   */
  static func install() {
    guard let handler: AnyClass = NSClassFromString("RCTHTTPRequestHandler") else { return }
    typealias Done = @convention(block) (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
    let decide: @convention(block) (AnyObject, URLSession, URLAuthenticationChallenge, @escaping Done) -> Void = { _, _, challenge, done in
      let (disposition, credential) = answer(challenge)
      done(disposition, credential)
    }
    class_addMethod(handler, NSSelectorFromString("URLSession:didReceiveChallenge:completionHandler:"), imp_implementationWithBlock(decide), "v@:@@@?")
  }

  /// Listens to whoever answers, and only notes the key. Nothing goes along but the question.
  private final class Look: NSObject, URLSessionDelegate {
    var key: String?
    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge, completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
      guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust, let trust = challenge.protectionSpace.serverTrust else {
        completionHandler(.performDefaultHandling, nil)
        return
      }
      key = Pairing.key(of: trust)
      completionHandler(.useCredential, URLCredential(trust: trust))
    }
  }

  /// Which key the server at `host` has, and what it says of itself. It is for the user to say whether that is their computer.
  static func identify(host: String, port: Int, ms: Int) async -> [String: String]? {
    guard (1...65535).contains(port), let url = URL(string: "https://\(host):\(port)/phone/hello") else { return nil }
    let settings = URLSessionConfiguration.ephemeral
    settings.httpCookieStorage = nil
    settings.httpShouldSetCookies = false
    settings.timeoutIntervalForRequest = Double(ms) / 1000
    settings.timeoutIntervalForResource = Double(ms) / 1000
    let look = Look()
    let session = URLSession(configuration: settings, delegate: look, delegateQueue: nil)
    defer { session.finishTasksAndInvalidate() }
    guard let (body, response) = try? await session.data(from: url), (response as? HTTPURLResponse)?.statusCode == 200, let key = look.key else { return nil }
    return ["key": key, "body": String(decoding: body.prefix(4096), as: UTF8.self)]
  }

  /// The same computer at a new address: it gets the sign-in, and the old address, which may be somebody else's by tomorrow, keeps none.
  static func copyCookies(from: String, to: String) -> Bool {
    guard let source = URL(string: from), let target = URL(string: to), let host = target.host, target.scheme == "https" else { return false }
    // cookies don't tell ports apart: on the same host it has them already
    if source.host == host { return true }
    let jar = HTTPCookieStorage.shared
    let cookies = jar.cookies(for: source) ?? []
    var copied = false
    for cookie in cookies {
      // everything as the server set it (how long it lasts, that scripts may not read it), but for another host
      var properties = cookie.properties ?? [:]
      properties[.name] = cookie.name
      properties[.value] = cookie.value
      properties[.path] = cookie.path
      properties[.domain] = host
      properties[.secure] = "TRUE"
      properties[.originURL] = nil
      if properties[.port] != nil { properties[.port] = target.port.map(String.init) }
      guard let copy = HTTPCookie(properties: properties) else { continue }
      jar.setCookie(copy)
      jar.deleteCookie(cookie)
      copied = true
    }
    return copied
  }
}
