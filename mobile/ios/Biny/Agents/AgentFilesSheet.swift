// The folder an agent works in, browsed from the phone: read-only, through
// the same Files list and preview as a chat's project. The Mac serves only
// what is inside the pane's working directory.

import SwiftUI

@MainActor
@Observable
final class AgentFilesModel: FileSource, Identifiable {
    let paneID: String
    nonisolated var id: String { paneID }
    @ObservationIgnored private let backend: any Backend

    private(set) var files: [FileNode] = []
    private(set) var filesLoaded = false
    private(set) var filesError: String?

    var showHidden: Bool = UserDefaults.standard.bool(forKey: "agentFiles.showHidden") {
        didSet {
            guard oldValue != showHidden else { return }
            UserDefaults.standard.set(showHidden, forKey: "agentFiles.showHidden")
            Task { await loadFiles() }
        }
    }

    init(paneID: String, backend: any Backend) {
        self.paneID = paneID
        self.backend = backend
    }

    var hasNoFolder: Bool { false }

    private func path(_ endpoint: String, _ items: [URLQueryItem]) -> String {
        var c = URLComponents()
        c.path = endpoint
        c.queryItems = [URLQueryItem(name: "pane", value: paneID)] + items
        return c.string ?? c.path
    }

    /// An older Biny on the Mac has no such route: its catch-all answers
    /// 404 "Route not found".
    private func checked(_ r: HTTPResponse) throws -> HTTPResponse {
        if r.isOK { return r }
        if r.status == 404, (r.json?["error"]?.string ?? "Route not found") == "Route not found" {
            throw APIError(status: 404, message: String(localized: "Update Biny on your computer to browse an agent's files."))
        }
        throw APIError(status: r.status, message: r.json?["error"]?.string ?? "HTTP \(r.status)")
    }

    /// The Mac lists one folder at a time, each read as it opens: the
    /// whole tree in one answer (up to 20,000 entries) froze a phone on a
    /// big workspace (Discord: xsw). An older Biny sends the whole tree, and
    /// then `files` holds it all.
    private(set) var lazy = false
    /// Each opened folder's entries, by path, while `lazy`.
    private var folders: [String: [FileNode]] = [:]
    private var folderErrors: [String: String] = [:]
    private(set) var folderGeneration = 0

    private func list(_ dir: String) async throws -> (nodes: [FileNode], oneLevel: Bool) {
        let r = try checked(await backend.get(path("/api/herdr/files", [
            URLQueryItem(name: "showHiddenFiles", value: String(showHidden)),
            URLQueryItem(name: "dir", value: dir),
        ])))
        guard let list = r.json?["files"]?.array else {
            throw APIError(status: r.status, message: "Bad file list payload (\(r.body.count) bytes)")
        }
        return (FileNode.sorted(list.compactMap(FileNode.init)), r.json?["dir"]?.string != nil)
    }

    func loadFiles() async {
        do {
            let (top, oneLevel) = try await list("")
            files = top
            lazy = oneLevel
            folders = [:]
            folderErrors = [:]
            folderGeneration += 1
            filesError = nil
        } catch {
            if error.isCancellation { return }
            if files.isEmpty { filesError = error.localizedDescription }
        }
        filesLoaded = true
    }

    func loadFolder(_ folder: String) async {
        guard lazy, !folder.isEmpty, folders[folder] == nil else { return }
        let asOf = folderGeneration
        do {
            let (nodes, _) = try await list(folder)
            guard asOf == folderGeneration else { return }
            folders[folder] = nodes
            folderErrors[folder] = nil
        } catch {
            if error.isCancellation || asOf != folderGeneration { return }
            folderErrors[folder] = error.localizedDescription
        }
    }

    func folderLoaded(_ folder: String?) -> Bool {
        guard filesLoaded else { return false }
        guard let folder, !folder.isEmpty, lazy else { return true }
        return folders[folder] != nil || folderErrors[folder] != nil
    }

    func folderError(_ folder: String?) -> String? {
        guard let folder, !folder.isEmpty else { return filesError }
        return folderErrors[folder]
    }

    func retryFolder(_ folder: String) { folderErrors[folder] = nil }

    func children(of path: String?) -> [FileNode] {
        guard let path, !path.isEmpty else { return files }
        if lazy { return folders[path] ?? [] }
        return FileNode.find(path, in: files)?.children ?? []
    }

    func fileContent(_ file: String) async throws -> FileContent {
        let r = try checked(await backend.get(path("/api/herdr/files/content", [
            URLQueryItem(name: "path", value: file),
            URLQueryItem(name: "maxBytes", value: "400000"),
        ])))
        guard let j = r.json else { throw APIError(status: r.status, message: "Bad file payload") }
        return FileContent(j)
    }

    func fileBytes(_ file: String) async throws -> Data {
        try checked(await backend.get(path("/api/herdr/files/binary", [URLQueryItem(name: "path", value: file)]))).body
    }

    /// No live updates: pull to refresh, or reopen the file.
    func version(of path: String) -> Int? { nil }
}
