// The files and pages a reply hands over (metadata.endResources): what an
// agent sends with `biny send file` into a chat (POST
// /api/threads/:id/send-document), and a turn's deliverables. The desktop
// shows them as cards at the bottom of the message
// (src/components/ChatMessageEndResources.tsx); the phone showed nothing,
// so a reply that was only files came through as an empty row.

import SwiftUI

struct EndResource: Identifiable, Equatable, Sendable {
    enum Kind: Equatable, Sendable { case file, website }
    let kind: Kind
    /// The file's absolute path on the Mac, or the page's URL.
    let target: String
    let title: String?
    let detail: String?

    var id: String { target }

    init?(_ json: JSONValue) {
        func text(_ key: String) -> String? {
            guard let s = json[key]?.string?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty else { return nil }
            return s
        }
        switch json["type"]?.string {
        case "file":
            guard let path = text("path"), HerdrSent.isAbsolute(path) else { return nil }
            kind = .file
            target = path
        case "website":
            guard let t = text("target") else { return nil }
            kind = .website
            target = t
        default:
            return nil
        }
        title = text("title")
        detail = text("description")
    }

    /// What the card is called: the given title, or the file's name.
    var name: String { title ?? (kind == .file ? HerdrSent.name(target) : target) }

    var isImage: Bool { kind == .file && FileKind.isImage(HerdrSent.name(target)) }

    /// The Mac route that serves the file (`/api/files-abs-binary`, as the
    /// desktop's own previews read files on disk).
    var route: String? { kind == .file ? BinyAPI.backendImagePath(for: target) : nil }

    /// A page the phone can open itself; a dev server on the Mac it can't.
    var webURL: URL? {
        guard kind == .website, let u = URL(string: target), let scheme = u.scheme?.lowercased(),
              scheme == "http" || scheme == "https", let host = u.host?.lowercased(),
              host != "localhost", host != "127.0.0.1", host != "0.0.0.0" else { return nil }
        return u
    }
}

/// Under a reply, what it hands over: pictures as pictures, other files as
/// cards that open them, pages as links.
struct EndResourceCards: View {
    let resources: [EndResource]

    var body: some View {
        if !resources.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                ForEach(resources) { r in
                    if r.isImage {
                        RemoteImage(url: r.target)
                    } else if let route = r.route {
                        SentFileCard(name: r.name, route: route, detail: r.detail)
                    } else if let url = r.webURL {
                        Link(destination: url) {
                            FileChip(name: r.name, mediaType: "", detail: r.detail ?? url.host(), symbol: "globe")
                        }
                        .buttonStyle(.pressable)
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}
