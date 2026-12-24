// The computer's git for a folder, as the desktop dock's Commit tab reads
// and drives it (desktop-native/internal/api/artifacts.go): status, diffs,
// stage, unstage, discard, commit with an AI message, push and pull. Every
// call goes to /api/workspaces/:id/git/…, the id from resolve-path.

import Foundation

struct GitFile: Identifiable, Equatable, Sendable {
    enum Status: String, Sendable {
        case modified, added, deleted, renamed, copied, untracked
    }

    let path: String
    let status: Status
    let staged: Bool
    let originalPath: String?
    var id: String { (staged ? "s:" : "u:") + path }
    var name: String { (path as NSString).lastPathComponent }
    var folder: String { (path as NSString).deletingLastPathComponent }

    init(path: String, status: Status, staged: Bool, originalPath: String? = nil) {
        self.path = path
        self.status = status
        self.staged = staged
        self.originalPath = originalPath
    }

    init?(_ j: JSONValue, staged: Bool) {
        guard let path = j["path"]?.string, !path.isEmpty else { return nil }
        self.path = path
        status = Status(rawValue: j["status"]?.string ?? "") ?? .modified
        self.staged = staged
        originalPath = j["originalPath"]?.string
    }

    /// The one letter git's short status shows.
    var letter: String {
        switch status {
        case .modified: "M"
        case .added: "A"
        case .deleted: "D"
        case .renamed: "R"
        case .copied: "C"
        case .untracked: "U"
        }
    }
}

struct GitStatus: Equatable, Sendable {
    var isRepo = false
    var branch: String?
    var upstream: String?
    var ahead = 0
    var behind = 0
    var staged: [GitFile] = []
    var unstaged: [GitFile] = []
    var conflicted: [GitFile] = []

    var isClean: Bool { staged.isEmpty && unstaged.isEmpty && conflicted.isEmpty }

    init() {}

    init(_ j: JSONValue) {
        isRepo = j["isGitRepo"]?.bool ?? false
        branch = j["branch"]?.string
        upstream = j["upstream"]?.string
        ahead = j["ahead"]?.int ?? 0
        behind = j["behind"]?.int ?? 0
        staged = (j["staged"]?.array ?? []).compactMap { GitFile($0, staged: true) }
        unstaged = (j["unstaged"]?.array ?? []).compactMap { GitFile($0, staged: false) }
        conflicted = (j["conflicted"]?.array ?? []).compactMap { GitFile($0, staged: false) }
    }
}

struct GitCommit: Identifiable, Equatable, Sendable {
    let hash: String
    let shortHash: String
    let message: String
    let author: String
    let date: Date?
    var id: String { hash }
    var subject: String { message.split(separator: "\n", maxSplits: 1).first.map(String.init) ?? message }

    init?(_ j: JSONValue) {
        guard let hash = j["hash"]?.string else { return nil }
        self.hash = hash
        shortHash = j["shortHash"]?.string ?? String(hash.prefix(7))
        message = j["message"]?.string ?? ""
        author = j["author"]?.string ?? ""
        date = Date.fromISO(j["date"]?.string)
    }
}

extension BinyAPI {
    /// The workspace a folder belongs to: its git top level, or a hidden
    /// row the computer makes for the folder.
    func resolveWorkspace(path: String) async throws -> Workspace {
        let r = try check(await backend.post("/api/workspaces/resolve-path", json: ["path": .string(path)]))
        guard let w = r.json.flatMap(Workspace.init) else { throw APIError(status: r.status, message: "Bad workspace payload") }
        return w
    }

    private func git(_ ws: String, _ op: String) -> String { "/api/workspaces/\(ws)/git/\(op)" }

    func gitStatus(workspaceId: String) async throws -> GitStatus {
        let r = try check(await backend.get(git(workspaceId, "status")))
        guard let j = r.json else { throw APIError(status: r.status, message: "Bad status payload") }
        return GitStatus(j)
    }

    /// The file's diff as git prints it; an untracked file's against nothing.
    func gitDiff(workspaceId: String, path: String, staged: Bool) async throws -> String {
        var c = URLComponents()
        c.path = git(workspaceId, "diff")
        c.queryItems = [URLQueryItem(name: "path", value: path), URLQueryItem(name: "staged", value: String(staged))]
        c.percentEncodedQuery = c.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        let r = try check(await backend.get(c.string ?? c.path))
        return r.json?["diff"]?.string ?? ""
    }

    func gitLog(workspaceId: String, limit: Int = 20) async throws -> [GitCommit] {
        let r = try check(await backend.get(git(workspaceId, "log") + "?limit=\(limit)"))
        return (r.json?["commits"]?.array ?? []).compactMap(GitCommit.init)
    }

    func gitStage(workspaceId: String, paths: [String]) async throws {
        _ = try check(await backend.post(git(workspaceId, "stage"), json: ["paths": .array(paths.map { .string($0) })]))
    }

    func gitUnstage(workspaceId: String, paths: [String]) async throws {
        _ = try check(await backend.post(git(workspaceId, "unstage"), json: ["paths": .array(paths.map { .string($0) })]))
    }

    func gitDiscard(workspaceId: String, paths: [String]) async throws {
        _ = try check(await backend.post(git(workspaceId, "discard"), json: ["paths": .array(paths.map { .string($0) })]))
    }

    func gitStageAll(workspaceId: String) async throws {
        _ = try check(await backend.post(git(workspaceId, "stage-all"), json: .object([:])))
    }

    func gitUnstageAll(workspaceId: String) async throws {
        _ = try check(await backend.post(git(workspaceId, "unstage-all"), json: .object([:])))
    }

    func gitCommit(workspaceId: String, message: String) async throws {
        _ = try check(await backend.post(git(workspaceId, "commit"), json: ["message": .string(message)]))
    }

    /// A message for what is staged, written by the computer's model.
    func gitGenerateCommitMessage(workspaceId: String) async throws -> String {
        let r = try check(await backend.post(git(workspaceId, "generate-commit-message"), json: .object([:])))
        return r.json?["message"]?.string ?? ""
    }

    func gitPush(workspaceId: String, setUpstream: Bool) async throws {
        _ = try check(await backend.post(git(workspaceId, "push"), json: ["setUpstream": .bool(setUpstream)]))
    }

    func gitPull(workspaceId: String) async throws {
        _ = try check(await backend.post(git(workspaceId, "pull"), json: .object([:])))
    }

    func gitFetch(workspaceId: String) async throws {
        _ = try check(await backend.post(git(workspaceId, "fetch"), json: ["prune": .bool(true)]))
    }
}

/// git's unified diff read into the rows `DiffView` draws: each hunk's
/// lines numbered from its `@@ -a,b +c,d @@` header, the lines skipped
/// between hunks as a gap.
enum UnifiedDiff {
    static func rows(_ text: String) -> [LineDiff.Row] {
        var rows: [LineDiff.Row] = []
        var id = 0, gapId = 0
        var oldNo = 0, newNo = 0
        var inHunk = false
        var lastNew = 0
        for raw in text.split(separator: "\n", omittingEmptySubsequences: false) {
            let line = raw.hasSuffix("\r") ? raw.dropLast() : raw
            if line.hasPrefix("@@") {
                guard let (o, n) = header(line) else { continue }
                // Lines before the first hunk, or between two, that the diff left out.
                let skipped = n - 1 - lastNew
                if skipped > 0 {
                    rows.append(.gap(id: gapId, count: skipped))
                    gapId += 1
                }
                oldNo = o; newNo = n
                inHunk = true
                continue
            }
            guard inHunk else { continue }
            if line.hasPrefix("\\") { continue } // "\ No newline at end of file"
            if line.hasPrefix("+") {
                rows.append(.line(.init(id: id, op: .insert, text: String(line.dropFirst()), oldNumber: nil, newNumber: newNo)))
                lastNew = newNo
                newNo += 1
            } else if line.hasPrefix("-") {
                rows.append(.line(.init(id: id, op: .delete, text: String(line.dropFirst()), oldNumber: oldNo, newNumber: nil)))
                oldNo += 1
            } else if line.hasPrefix(" ") || line.isEmpty {
                if line.isEmpty, raw.endIndex == text.endIndex { continue } // the trailing newline
                rows.append(.line(.init(id: id, op: .equal, text: String(line.dropFirst()), oldNumber: oldNo, newNumber: newNo)))
                lastNew = newNo
                oldNo += 1; newNo += 1
            } else {
                // A header of the next file ("diff --git", "index …").
                inHunk = false
                continue
            }
            id += 1
        }
        return rows
    }

    /// Lines added and removed.
    static func counts(_ text: String) -> (added: Int, removed: Int) {
        var added = 0, removed = 0
        for r in rows(text) {
            if case .line(let l) = r {
                if l.op == .insert { added += 1 } else if l.op == .delete { removed += 1 }
            }
        }
        return (added, removed)
    }

    /// The old and new start lines of `@@ -a,b +c,d @@`.
    static func header(_ line: Substring) -> (Int, Int)? {
        let parts = line.split(separator: " ")
        guard parts.count >= 3, parts[1].hasPrefix("-"), parts[2].hasPrefix("+") else { return nil }
        func start(_ s: Substring) -> Int? { Int(s.dropFirst().split(separator: ",").first ?? "") }
        guard let o = start(parts[1]), let n = start(parts[2]) else { return nil }
        // A side with no lines ("-0,0") starts after line 0.
        return (max(o, 1), max(n, 1))
    }
}
