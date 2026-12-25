// "Biny" in the system share sheet: keeps what was shared in the shared
// keychain group (ShareInbox), opens Biny, and goes away. Biny asks which chat it
// goes to; nothing is sent from here.

import UIKit
import UniformTypeIdentifiers

final class ShareViewController: UIViewController {
    private var started = false

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .clear
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard !started else { return }
        started = true
        Task { await run() }
    }

    private func run() async {
        let items = (extensionContext?.inputItems as? [NSExtensionItem]) ?? []
        let id = UUID().uuidString
        var texts: [String] = []
        var files: [ShareInbox.File] = []
        for item in items {
            let providers = item.attachments ?? []
            for provider in providers {
                if let type = Self.fileType(provider), let f = await Self.store(provider, type: type, id: id, index: files.count) {
                    files.append(f)
                    continue
                }
                if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier),
                   let url = await Self.loadURL(provider) {
                    if url.isFileURL {
                        if let f = Self.store(fileAt: url, id: id, index: files.count) { files.append(f) }
                    } else {
                        texts.append(url.absoluteString)
                    }
                    continue
                }
                if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier),
                   let s = await Self.loadText(provider), !s.isEmpty {
                    texts.append(s)
                }
            }
            if providers.isEmpty, let s = item.attributedContentText?.string, !s.isEmpty { texts.append(s) }
        }
        // A page shared from Safari can come as its link and as text that is
        // the same link.
        var seen = Set<String>()
        let text = texts.filter { seen.insert($0.trimmingCharacters(in: .whitespacesAndNewlines)).inserted }.joined(separator: "\n")
        guard !text.isEmpty || !files.isEmpty,
              ShareInbox.finish(ShareInbox.Payload(id: id, text: text, files: files, at: Date())) else {
            ShareInbox.remove(id)
            finish()
            return
        }
        if let url = URL(string: "biny://share/\(id)") { openApp(url) }
        finish()
    }

    private func finish() {
        extensionContext?.completeRequest(returningItems: nil)
    }

    /// An extension may not call UIApplication.open; the app object up the
    /// responder chain answers the message all the same. If it doesn't,
    /// Biny finds the share the next time it comes to the front.
    private func openApp(_ url: URL) {
        let selector = NSSelectorFromString("openURL:options:completionHandler:")
        var responder: UIResponder? = self
        while let r = responder {
            if r.responds(to: selector), r.isKind(of: NSClassFromString("UIApplication") ?? NSNull.self) {
                typealias Open = @convention(c) (AnyObject, Selector, NSURL, NSDictionary, AnyObject?) -> Void
                let open = unsafeBitCast(r.method(for: selector), to: Open.self)
                open(r, selector, url as NSURL, NSDictionary(), nil)
                return
            }
            responder = r.next
        }
    }

    /// An image's or a document's own type; nil for text and links.
    private static func fileType(_ provider: NSItemProvider) -> String? {
        let types = provider.registeredTypeIdentifiers
        if let image = types.first(where: { UTType($0)?.conforms(to: .image) == true }) { return image }
        return types.first { id in
            guard let type = UTType(id), !type.isDynamic, type.conforms(to: .data) || type.conforms(to: .content) else { return false }
            let notFiles: [UTType] = [.text, .url, .rtfd, .flatRTFD, .webArchive]
            return !notFiles.contains { type.conforms(to: $0) }
        }
    }

    private static func store(_ provider: NSItemProvider, type: String, id: String, index: Int) async -> ShareInbox.File? {
        let suggested = provider.suggestedName
        return await withCheckedContinuation { (done: CheckedContinuation<ShareInbox.File?, Never>) in
            _ = provider.loadFileRepresentation(forTypeIdentifier: type) { url, _ in
                guard let url else { return done.resume(returning: nil) }
                var name = suggested ?? url.lastPathComponent
                let ext = url.pathExtension
                if (name as NSString).pathExtension.isEmpty, !ext.isEmpty { name += "." + ext }
                done.resume(returning: store(fileAt: url, id: id, index: index, name: name))
            }
        }
    }

    private static func store(fileAt url: URL, id: String, index: Int, name: String? = nil) -> ShareInbox.File? {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let name = (name ?? url.lastPathComponent).replacingOccurrences(of: "/", with: "_")
        guard let data = try? Data(contentsOf: url, options: .mappedIfSafe) else { return nil }
        return ShareInbox.storeFile(data, name: name, id: id, index: index)
    }

    private static func loadURL(_ provider: NSItemProvider) async -> URL? {
        await withCheckedContinuation { (done: CheckedContinuation<URL?, Never>) in
            provider.loadItem(forTypeIdentifier: UTType.url.identifier) { item, _ in
                if let url = item as? URL { return done.resume(returning: url) }
                if let data = item as? Data, let url = URL(dataRepresentation: data, relativeTo: nil) { return done.resume(returning: url) }
                if let s = item as? String { return done.resume(returning: URL(string: s)) }
                done.resume(returning: nil)
            }
        }
    }

    private static func loadText(_ provider: NSItemProvider) async -> String? {
        await withCheckedContinuation { (done: CheckedContinuation<String?, Never>) in
            provider.loadItem(forTypeIdentifier: UTType.plainText.identifier) { item, _ in
                if let s = item as? String { return done.resume(returning: s) }
                if let data = item as? Data { return done.resume(returning: String(data: data, encoding: .utf8)) }
                if let s = item as? NSAttributedString { return done.resume(returning: s.string) }
                done.resume(returning: nil)
            }
        }
    }
}
