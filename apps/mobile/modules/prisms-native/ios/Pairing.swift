import CryptoKit
import Foundation

/// Knowing the user's own computer again, and taking the sign-in along to its new
/// address (src/session/server.ts says how this fits together).
enum Pairing {
  /// Whether `proof` signs `message` with the private half of `key` (P-256, SHA-256; all of it base64 of DER).
  static func holds(key: String, message: String, proof: String) -> Bool {
    guard
      let keyBytes = Data(base64Encoded: key, options: .ignoreUnknownCharacters),
      let proofBytes = Data(base64Encoded: proof, options: .ignoreUnknownCharacters),
      let publicKey = try? P256.Signing.PublicKey(derRepresentation: keyBytes),
      let signature = try? P256.Signing.ECDSASignature(derRepresentation: proofBytes)
    else { return false }
    return publicKey.isValidSignature(signature, for: Data(message.utf8))
  }

  static func copyCookies(from: String, to: String) -> Bool {
    guard let source = URL(string: from), let target = URL(string: to), let host = target.host else { return false }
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
      properties[.originURL] = nil
      properties[.port] = nil
      guard let copy = HTTPCookie(properties: properties) else { continue }
      jar.setCookie(copy)
      copied = true
    }
    return copied
  }
}
