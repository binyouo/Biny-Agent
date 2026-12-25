// REST calls behind the workspace panel. Paths are workspace-relative and
// percent-encoded one segment at a time, the way the desktop client does.

import Foundation

extension BinyAPI {
    static func encodePath(_ relative: String) -> String {
        relative.split(separator: "/", omittingEmptySubsequences: true)
            .map { $0.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(CharacterSet(charactersIn: "/?#%"))) ?? String($0) }
            .joined(separator: "/")
    }

    func workspace(id: String) async throws -> Workspace {
        let r = try check(await backend.get("/api/workspaces/\(id)"))
        guard let w = r.json.flatMap(Workspace.init) else { throw APIError(status: r.status, message: "Bad workspace payload") }
        return w
    }

    func workspaceFiles(id: String, showHidden: Bool) async throws -> [FileNode] {
        let r = try check(await backend.get("/api/workspaces/\(id)/files?showHiddenFiles=\(showHidden)"))
        // A body that is not {files: [...]} is a failure, not an empty project:
        // reading it as [] showed "Empty folder" for a tree that never arrived.
        guard let list = r.json?["files"]?.array else {
            throw APIError(status: r.status, message: "Bad file list payload (\(r.body.count) bytes)")
        }
        return FileNode.sorted(list.compactMap(FileNode.init))
    }

    func fileContent(workspaceId: String, path: String, maxBytes: Int = 400_000) async throws -> FileContent {
        let r = try check(await backend.get("/api/workspaces/\(workspaceId)/files/\(Self.encodePath(path))?maxBytes=\(maxBytes)"))
        guard let j = r.json else { throw APIError(status: r.status, message: "Bad file payload") }
        return FileContent(j)
    }

    /// `version` (the file's size and modification time, when known) lets
    /// the disk cache answer for a file that hasn't changed since.
    func fileBytes(workspaceId: String, path: String, version: String? = nil) async throws -> Data {
        try await cachedBody("/api/workspaces/\(workspaceId)/files-binary/\(Self.encodePath(path))", version: version)
    }

    /// Serves the workspace's folder on the computer (the desktop's "Open
    /// in built-in browser") and returns the page's address there, e.g.
    /// http://localhost:PORT/site/index.html, for the computer's browser.
    func startStaticPreview(workspaceId: String, entryFile: String) async throws -> String {
        let body: JSONValue = ["staticOnly": true, "entryFile": .string(entryFile)]
        let r = try check(await backend.post("/api/workspaces/\(workspaceId)/preview/start", json: body))
        guard let url = r.json?["url"]?.string, !url.isEmpty else {
            throw APIError(status: r.status, message: r.json?["lastError"]?.string ?? "No preview address")
        }
        return url
    }

    func threadFileWrites(threadId: String) async throws -> [FileWrite] {
        let r = try check(await backend.get("/api/threads/\(threadId)/file-writes"))
        return (r.json?["fileWrites"]?.array ?? []).enumerated().compactMap { FileWrite($1, index: $0) }
    }

    func threadDiffStats(threadId: String) async throws -> DiffStats {
        let r = try check(await backend.get("/api/threads/\(threadId)/diff-stats"))
        guard let j = r.json else { throw APIError(status: r.status, message: "Bad stats payload") }
        return DiffStats(j)
    }
}

// MARK: - Terminals (the Mac's PTYs for this thread; the phone mirrors them)

struct TerminalSessionInfo: Identifiable, Equatable, Sendable {
    let id: String
    let name: String
    let createdAt: String
    /// The Mac's grid; the phone lays its emulator out to the same size.
    let cols: Int
    let rows: Int

    init?(_ j: JSONValue) {
        guard let id = j["id"]?.string else { return nil }
        self.id = id
        name = j["name"]?.string ?? String(localized: "Terminal")
        createdAt = j["createdAt"]?.string ?? ""
        cols = max(2, j["cols"]?.int ?? 80)
        rows = max(1, j["rows"]?.int ?? 24)
    }
}

extension BinyAPI {
    func terminalSessions(threadId: String) async throws -> [TerminalSessionInfo] {
        var c = URLComponents()
        c.path = "/api/terminal/sessions"
        c.queryItems = [URLQueryItem(name: "threadId", value: threadId)]
        let r = try check(await backend.get(c.string ?? c.path))
        return (r.json?["sessions"]?.array ?? []).compactMap(TerminalSessionInfo.init)
    }

    /// Returns the new session's id.
    /// `cwd` (inside the workspace) is where its shell starts; else the
    /// workspace's folder.
    func createTerminal(workspaceId: String, threadId: String, name: String, cwd: String? = nil) async throws -> String {
        var fields: [String: JSONValue] = ["workspaceId": .string(workspaceId), "threadId": .string(threadId), "name": .string(name)]
        if let cwd, !cwd.isEmpty { fields["cwd"] = .string(cwd) }
        let body = JSONValue.object(fields)
        let r = try check(await backend.post("/api/terminal/create", json: body))
        guard let id = r.json?["sessionId"]?.string else { throw APIError(status: r.status, message: "No session id") }
        return id
    }

    func killTerminal(id: String) async throws {
        _ = try check(await backend.delete("/api/terminal/\(id)"))
    }
}
