// The files a reply hands over (metadata.endResources, a file part): a card
// that brings one over from the computer and opens it in the file preview.

import SwiftUI

enum SentFiles {
    /// Absolute: `/…`, `~/…`, or `C:\…`.
    static func isAbsolute(_ p: String) -> Bool {
        if p.hasPrefix("/") || p.hasPrefix("~/") { return true }
        let u = p.utf8
        guard u.count >= 3 else { return false }
        let b0 = u[u.startIndex]
        let b1 = u[u.index(after: u.startIndex)]
        let b2 = u[u.index(u.startIndex, offsetBy: 2)]
        let isAlpha = (b0 >= 65 && b0 <= 90) || (b0 >= 97 && b0 <= 122)
        return isAlpha && b1 == 58 && (b2 == 47 || b2 == 92)
    }

    /// The file's name, whichever separator the computer uses.
    static func name(_ path: String) -> String {
        path.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init) ?? path
    }

    /// Fetches a file the Mac serves at `route` (a file a reply
    /// hands over in metadata.endResources), or says why it can't.
    static func fetch(_ backend: any Backend, route: String) async throws -> Data {
        let r = try await backend.get(route)
        if r.isOK { return r.body }
        switch r.status {
        case 404 where r.json?["error"]?.string == "Route not found":
            throw APIError(status: 404, message: String(localized: "Update Biny on your computer to open files agents send."))
        case 404:
            throw APIError(status: 404, message: String(localized: "This file is no longer on your computer."))
        case 413:
            throw APIError(status: 413, message: String(localized: "This file is too large to open on the phone."))
        default:
            throw APIError(status: r.status, message: "HTTP \(r.status)")
        }
    }
}

/// A sent file's card: a tap brings it over from `route` (a backend path, or
/// a chat file part's url) and opens it in the file preview, or the share
/// sheet for what the phone can't show itself.
struct SentFileCard: View {
    let name: String
    let route: String
    var detail: String? = nil
    /// A one-line capsule (the Today page's rows) instead of the card.
    var compact = false
    /// A list row (a form's section) instead of the card: no surface of its own.
    var row = false
    @Environment(AppModel.self) private var app: AppModel?
    @State private var loading = false
    @State private var preview: SentFileSource?
    @State private var shared: ExportedFiles?
    @State private var failure: String?

    var body: some View {
        Button(action: open) {
            if compact {
                HStack(spacing: 5) {
                    Image(systemName: FileKind.of(name: name, isDirectory: false).symbol)
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(Theme.accent)
                        .opacity(loading ? 0 : 1)
                        .overlay { if loading { ProgressView().controlSize(.mini) } }
                    Text(name)
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(Theme.Personal.ink)
                        .lineLimit(1)
                }
                .padding(.horizontal, 9)
                .frame(maxWidth: 150)
                .frame(height: 28)
                .background(Theme.Personal.well, in: Capsule())
            } else if row {
                HStack(spacing: 12) {
                    Image(systemName: FileKind.of(name: name, isDirectory: false).symbol)
                        .font(.title3)
                        .foregroundStyle(Theme.accent)
                        .frame(width: 28)
                        .opacity(loading ? 0 : 1)
                        .overlay { if loading { ProgressView().controlSize(.small) } }
                    VStack(alignment: .leading, spacing: 1) {
                        Text(name)
                            .foregroundStyle(Theme.Text.primary)
                            .lineLimit(1)
                            .truncationMode(.middle)
                        if let detail {
                            Text(detail).font(.caption).foregroundStyle(Theme.Text.secondary)
                        }
                    }
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            } else {
                FileChip(name: name, mediaType: "", loading: loading, detail: detail)
            }
        }
        .buttonStyle(.pressable)
        .disabled(loading)
        .accessibilityLabel(Text(name))
        .accessibilityHint(Text("Open file"))
        .sheet(item: $preview) { source in
            NavigationStack {
                FilePreviewView(ws: source, path: source.name)
                    .toolbar {
                        ToolbarItem(placement: .topBarLeading) {
                            Button("Done") { preview = nil }.fontWeight(.semibold)
                        }
                    }
            }
            .tint(Theme.accent)
            .presentationDragIndicator(.visible)
        }
        .sheet(item: $shared) { ActivitySheet(urls: $0.urls) }
        .alert("Couldn't open", isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(failure ?? "")
        }
    }

    private func open() {
        guard let backend = app?.backend, !loading else { return }
        Haptics.selection()
        loading = true
        Task {
            defer { loading = false }
            do {
                let data: Data
                if route.hasPrefix("/") {
                    data = try await SentFiles.fetch(backend, route: route)
                } else if let path = BinyAPI.backendImagePath(for: route) {
                    // A chat's file part: the Mac's own URL (localhost) or a file on it.
                    data = try await SentFiles.fetch(backend, route: path)
                } else if let api = app?.api {
                    // A data: URL, or a file on the open web.
                    data = try await api.imageData(url: route)
                } else {
                    return
                }
                let source = SentFileSource(name: name, data: data)
                if source.previewable {
                    preview = source
                } else {
                    let url = try source.copy()
                    shared = ExportedFiles(urls: [url])
                }
            } catch {
                failure = error.localizedDescription
            }
        }
    }
}

/// One sent file, already on the phone, as the file preview reads files.
@MainActor
final class SentFileSource: FileSource, Identifiable {
    let name: String
    let data: Data
    let id = UUID()

    init(name: String, data: Data) {
        self.name = name
        self.data = data
    }

    /// The preview shows documents, media, pages, and text; anything else
    /// (an archive, an installer) goes to the share sheet instead.
    var previewable: Bool {
        FileKind.isDocument(name) || FileKind.isMedia(name) || FileKind.isImage(name) || FileKind.isPage(name) || text != nil
    }

    private var text: String? {
        guard !data.contains(0) else { return nil }
        return String(data: data, encoding: .utf8)
    }

    /// The bytes under the file's own name, in a folder of their own.
    func copy() throws -> URL {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("sent", isDirectory: true)
            .appendingPathComponent(id.uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let url = dir.appendingPathComponent(name)
        try data.write(to: url, options: .atomic)
        return url
    }

    var hasNoFolder: Bool { true }
    var filesLoaded: Bool { true }
    var filesError: String? { nil }
    func children(of path: String?) -> [FileNode] { [] }
    func loadFiles() async {}

    func fileContent(_ path: String) async throws -> FileContent {
        guard path == name, let text else { throw APIError(status: 404, message: String(localized: "This file is no longer on your computer.")) }
        let limit = 400_000
        let shown = text.utf8.count > limit ? String(decoding: Data(text.utf8.prefix(limit)), as: UTF8.self) : text
        return FileContent([
            "content": .string(shown),
            "language": .string((name as NSString).pathExtension.lowercased()),
            "size": .number(Double(data.count)),
            "truncated": .bool(shown.utf8.count < text.utf8.count),
        ])
    }

    func fileBytes(_ path: String) async throws -> Data {
        guard path == name else { throw APIError(status: 404, message: String(localized: "This file is no longer on your computer.")) }
        return data
    }

    func version(of path: String) -> Int? { nil }
}
