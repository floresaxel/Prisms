import UIKit
import UniformTypeIdentifiers

/**
 "Share → Prisms": takes the text or the web page another app hands over and opens
 Prisms with it, on the sheet that writes down a task. That is where it can be given
 a project and a day, so there is nothing to fill in here.

 iOS has no proper way for a share sheet to open its own app. The one that works
 goes by way of the app that shows the sheet, and it has changed before. Should it
 stop working, the text waits in the drawer both share (SharedInbox) until Prisms is
 opened by hand, and this says so.
 */
final class ShareViewController: UIViewController {
  /// As much as a task's notes can use, and a link can carry.
  private static let most = 8000

  private var started = false

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .clear
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    guard !started else { return }
    started = true
    Task { @MainActor in
      let text = await self.sharedText()
      if text.isEmpty {
        self.say("There is no text in this", "Prisms takes text and links.")
      } else if await self.openPrisms(with: text) {
        self.leave()
      } else if SharedInbox.put(text) {
        self.say("Kept for Prisms", "Open Prisms to add it.")
      } else {
        self.say("Prisms can't be opened from here", "Copy the text and add it there.")
      }
    }
  }

  private func leave() {
    extensionContext?.completeRequest(returningItems: nil)
  }

  private func say(_ title: String, _ message: String) {
    let alert = UIAlertController(title: title, message: message, preferredStyle: .alert)
    alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in self.leave() })
    present(alert, animated: true)
  }

  // MARK: what was shared

  /// Its title and its text or address, a line each; what only repeats the rest is left out.
  @MainActor
  private func sharedText() async -> String {
    var parts: [String] = []
    for case let item as NSExtensionItem in extensionContext?.inputItems ?? [] {
      if let title = item.attributedTitle?.string { parts.append(title) }
      if let words = item.attributedContentText?.string { parts.append(words) }
      for file in item.attachments ?? [] {
        if let found = await Self.text(of: file) { parts.append(found) }
      }
    }
    parts = parts.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
    var said: [String] = []
    for (i, part) in parts.enumerated() where !part.isEmpty {
      let repeated = said.contains { $0.contains(part) } || parts[(i + 1)...].contains { $0 != part && $0.contains(part) }
      if !repeated { said.append(part) }
    }
    return String(said.joined(separator: "\n").prefix(Self.most))
  }

  private static func text(of file: NSItemProvider) async -> String? {
    if file.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
      guard let url = try? await file.loadItem(forTypeIdentifier: UTType.url.identifier) as? URL, !url.isFileURL else { return nil }
      return url.absoluteString
    }
    if file.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
      let item = try? await file.loadItem(forTypeIdentifier: UTType.plainText.identifier)
      if let text = item as? String { return text }
      if let data = item as? Data { return String(data: data, encoding: .utf8) }
    }
    return nil
  }

  // MARK: opening the app

  @MainActor
  private func openPrisms(with text: String) async -> Bool {
    // everything but letters, digits and a few signs that mean nothing in a link
    let plain = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~")
    guard let words = text.addingPercentEncoding(withAllowedCharacters: plain), let url = URL(string: "prisms://add?text=\(words)") else { return false }
    var next: UIResponder? = self
    while let responder = next {
      if let app = responder as? UIApplication {
        return await withCheckedContinuation { continuation in
          app.open(url, options: [:]) { continuation.resume(returning: $0) }
        }
      }
      next = responder.next
    }
    return false
  }
}
