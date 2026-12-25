// Wire models for the workspace panel: the file tree, one file's content,
// and the writes an agent made during a thread.

import Foundation

struct FileNode: Identifiable, Hashable, Sendable {
    let name: String
    /// Relative to the workspace root, forward slashes.
    let path: String
    let isDirectory: Bool
    let size: Int?
    let modifiedAt: Date?
    var children: [FileNode]

    var id: String { path }

    init?(_ json: JSONValue) {
        guard let name = json["name"]?.string, let path = json["path"]?.string else { return nil }
        self.name = name
        self.path = Self.slashed(path)
        isDirectory = json["type"]?.string == "directory"
        size = json["size"]?.int
        modifiedAt = Date.fromISO(json["modifiedAt"]?.string)
        children = Self.sorted((json["children"]?.array ?? []).compactMap(FileNode.init))
    }

    /// A Windows Biny sends `src\app\main.ts`: the lookup below matches on
    /// "/", so a folder two levels down was never found and showed as empty
    /// (Discord DM: Been, iOS connected to Biny on Windows).
    static func slashed(_ path: String) -> String {
        path.replacingOccurrences(of: "\\", with: "/")
    }

    /// Folders first, then Finder-style name order.
    static func sorted(_ nodes: [FileNode]) -> [FileNode] {
        nodes.sorted {
            if $0.isDirectory != $1.isDirectory { return $0.isDirectory }
            return $0.name.localizedStandardCompare($1.name) == .orderedAscending
        }
    }

    /// Depth-first lookup by relative path.
    static func find(_ path: String, in nodes: [FileNode]) -> FileNode? {
        for n in nodes {
            if n.path == path { return n }
            if n.isDirectory, path.hasPrefix(n.path + "/"), let hit = find(path, in: n.children) { return hit }
        }
        return nil
    }
}

struct FileContent: Sendable, Equatable {
    var content: String
    var language: String
    var size: Int
    var tooLarge: Bool
    var truncated: Bool

    init(_ json: JSONValue) {
        content = json["content"]?.string ?? ""
        language = json["language"]?.string ?? ""
        size = json["size"]?.int ?? content.utf8.count
        tooLarge = json["tooLarge"]?.bool ?? false
        truncated = json["truncated"]?.bool ?? false
    }
}

/// One Write or Edit the agent made, from GET /api/threads/:id/file-writes.
struct FileWrite: Identifiable, Sendable, Equatable {
    enum Kind: Sendable, Equatable {
        case write(content: String, previous: String?)
        case edit(old: String, new: String, replaceAll: Bool)
    }

    let id: String
    /// Absolute path on the Mac.
    let filePath: String
    let kind: Kind
    let timestamp: Date

    var isEdit: Bool { if case .edit = kind { return true }; return false }

    init?(_ json: JSONValue, index: Int) {
        guard let p = json["filePath"]?.string, let type = json["type"]?.string else { return nil }
        filePath = p
        timestamp = Date.fromISO(json["timestamp"]?.string) ?? Date()
        id = (json["toolCallId"]?.string ?? "") + "#\(index)"
        switch type {
        case "write":
            kind = .write(content: json["content"]?.string ?? "", previous: json["previousContent"]?.string)
        case "edit":
            kind = .edit(old: json["oldString"]?.string ?? "", new: json["newString"]?.string ?? "", replaceAll: json["replaceAll"]?.bool ?? false)
        default:
            return nil
        }
    }

    /// Lines added / removed by this one change.
    var counts: (added: Int, removed: Int) {
        switch kind {
        case .write(let content, let previous):
            if let previous { return LineDiff.counts(previous, content) }
            return (LineDiff.lines(content).count, 0)
        case .edit(let old, let new, _):
            return LineDiff.counts(old, new)
        }
    }
}

struct DiffStats: Sendable, Equatable {
    var additions: Int
    var deletions: Int
    var filesChanged: Int

    init(_ json: JSONValue) {
        additions = json["additions"]?.int ?? 0
        deletions = json["deletions"]?.int ?? 0
        filesChanged = json["filesChanged"]?.int ?? 0
    }
}

/// Every change to one path, oldest first.
struct FileChangeGroup: Identifiable, Hashable, Sendable {
    let filePath: String
    /// Path inside the workspace when the file lives there, else nil.
    let relativePath: String?
    let writes: [FileWrite]
    let added: Int
    let removed: Int

    var id: String { filePath }
    var name: String { (filePath as NSString).lastPathComponent }
    /// Folder shown under the name: relative when possible, else the
    /// absolute folder with the home directory shortened.
    var folder: String {
        let dir = ((relativePath ?? filePath) as NSString).deletingLastPathComponent
        return dir.isEmpty ? "" : dir
    }
    var lastChangedAt: Date { writes.last?.timestamp ?? Date() }

    static func == (a: Self, b: Self) -> Bool { a.filePath == b.filePath && a.writes.map(\.id) == b.writes.map(\.id) }
    func hash(into h: inout Hasher) { h.combine(filePath); h.combine(writes.count) }

    static func group(_ writes: [FileWrite], workspacePath: String?) -> [FileChangeGroup] {
        var order: [String] = []
        var byPath: [String: [FileWrite]] = [:]
        for w in writes {
            if byPath[w.filePath] == nil { order.append(w.filePath) }
            byPath[w.filePath, default: []].append(w)
        }
        let root = workspacePath.map { $0.hasSuffix("/") ? $0 : $0 + "/" }
        return order.map { p in
            let ws = byPath[p] ?? []
            let rel: String? = root.flatMap { p.hasPrefix($0) ? String(p.dropFirst($0.count)) : nil }
            let c = ws.reduce((0, 0)) { acc, w in let n = w.counts; return (acc.0 + n.added, acc.1 + n.removed) }
            return FileChangeGroup(filePath: p, relativePath: rel, writes: ws, added: c.0, removed: c.1)
        }
        // Most recently touched first, like the desktop Changes list.
        .sorted { $0.lastChangedAt > $1.lastChangedAt }
    }
}

/// Where the workspace navigation stack can go.
enum WorkspaceRoute: Hashable {
    case folder(String)
    case file(String)
    case changes(String)
}

enum WorkspaceNavigation {
    /// Collapses consecutive duplicate routes so a double-pushed folder
    /// never leaves Back stuck in the same directory.
    static func dedupedConsecutive<Route: Equatable>(_ path: [Route]) -> [Route] {
        var out: [Route] = []
        out.reserveCapacity(path.count)
        for route in path where out.last != route {
            out.append(route)
        }
        return out
    }
}

/// Icons and grouping by file name, shared by the tree and the change list.
enum FileKind {
    case folder, code, markdown, image, data, style, text, other

    static let imageExtensions: Set<String> = ["png", "jpg", "jpeg", "gif", "webp", "heic", "heif", "bmp", "tiff", "tif", "avif"]
    static let codeExtensions: Set<String> = ["swift", "ts", "tsx", "js", "jsx", "mjs", "cjs", "py", "rb", "go", "rs", "java", "kt", "c", "cc", "cpp", "h", "hpp", "m", "mm", "cs", "php", "sh", "zsh", "bash", "fish", "lua", "sql", "html", "vue", "svelte", "dart", "scala", "ex", "exs", "zig"]
    static let dataExtensions: Set<String> = ["json", "yaml", "yml", "toml", "xml", "plist", "csv", "lock", "env", "ini", "cfg"]

    static func of(name: String, isDirectory: Bool) -> FileKind {
        if isDirectory { return .folder }
        let ext = (name as NSString).pathExtension.lowercased()
        if imageExtensions.contains(ext) || ext == "svg" { return .image }
        if ext == "md" || ext == "markdown" || ext == "mdx" { return .markdown }
        if codeExtensions.contains(ext) { return .code }
        if dataExtensions.contains(ext) { return .data }
        if ext == "css" || ext == "scss" || ext == "less" { return .style }
        if ext == "txt" || ext == "log" || ext.isEmpty { return .text }
        return .other
    }

    var symbol: String {
        switch self {
        case .folder: return "folder.fill"
        case .code: return "chevron.left.forwardslash.chevron.right"
        case .markdown: return "text.alignleft"
        case .image: return "photo"
        case .data: return "curlybraces"
        case .style: return "paintbrush"
        case .text: return "doc.text"
        case .other: return "doc"
        }
    }

    static func isImage(_ name: String) -> Bool { imageExtensions.contains((name as NSString).pathExtension.lowercased()) }
    static func isMarkdown(_ name: String) -> Bool { of(name: name, isDirectory: false) == .markdown }

    /// Binary documents the phone renders natively (PDFKit / QuickLook).
    static let documentExtensions: Set<String> = ["pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "key", "pages", "numbers", "rtf"]
    static func isDocument(_ name: String) -> Bool { documentExtensions.contains((name as NSString).pathExtension.lowercased()) }
    static func isPDF(_ name: String) -> Bool { (name as NSString).pathExtension.lowercased() == "pdf" }

    static func isHTML(_ name: String) -> Bool { ["html", "htm"].contains((name as NSString).pathExtension.lowercased()) }
    static func isSVG(_ name: String) -> Bool { (name as NSString).pathExtension.lowercased() == "svg" }
    /// Files shown as a page (WebKit), with their source one tap away.
    static func isPage(_ name: String) -> Bool { isHTML(name) || isSVG(name) }

    /// Audio and video the phone plays itself (AVKit).
    static let mediaExtensions: Set<String> = ["mp4", "m4v", "mov", "mp3", "m4a", "wav", "aac", "aif", "aiff", "caf"]
    static func isMedia(_ name: String) -> Bool { mediaExtensions.contains((name as NSString).pathExtension.lowercased()) }

    /// Archives, packages and other bytes with no text in them: fetched whole
    /// and handed on (QuickLook / Share) like a document. Read through the
    /// text endpoint, a zip came back decoded as UTF-8 and the shared copy was
    /// empty or broken (Discord: jym).
    static let binaryExtensions: Set<String> = [
        "zip", "tar", "gz", "tgz", "bz2", "xz", "zst", "7z", "rar", "jar", "war",
        "apk", "aab", "ipa", "dmg", "pkg", "exe", "msi", "deb", "rpm", "iso", "img",
        "bin", "dat", "wasm", "so", "dylib", "dll", "o", "a", "class", "pyc",
        "sqlite", "sqlite3", "db", "parquet", "npy", "npz", "pt", "onnx", "safetensors",
        "ttf", "otf", "woff", "woff2", "epub", "flac", "ogg", "opus", "webm", "mkv", "avi", "psd", "sketch", "fig",
    ]
    static func isBinary(_ name: String) -> Bool { binaryExtensions.contains((name as NSString).pathExtension.lowercased()) }
    /// A file the text endpoint read that is not text: a NUL never appears in
    /// a text file, and every zip or executable has one.
    static func looksBinary(_ text: String) -> Bool { text.contains("\u{0}") }
}

extension ChatThread {
    /// The workspace the desktop artifact sidebar would show for this thread.
    var artifactWorkspace: String? {
        if enableArtifacts, let a = artifactWorkspaceId, !a.isEmpty { return a }
        return workspaceId
    }
}
