#if DEBUG
import SwiftUI

/// Files with no pairing (BINY_DEV_SCREEN=files): a fixed folder, for shots
/// of picking several files. BINY_DEV_FILES_SELECT=1 opens it with two picked.
@MainActor
@Observable
final class DevFileSource: FileSource {
    /// BINY_DEV_FILES_FIXTURE=<dir>: a workspace as a server sent it —
    /// `tree.json` (the `files` array, Windows paths and all) and
    /// `content/<path>.json` for each file's preview.
    static let fixture = ProcessInfo.processInfo.environment["BINY_DEV_FILES_FIXTURE"].map { URL(fileURLWithPath: $0) }

    let files: [FileNode] = {
        if let dir = DevFileSource.fixture, let data = try? Data(contentsOf: dir.appendingPathComponent("tree.json")),
           let json = JSONValue.parse(String(decoding: data, as: UTF8.self)) {
            return FileNode.sorted(((json["files"]?.array ?? json.array) ?? []).compactMap(FileNode.init))
        }
        let json = #"""
        [{"name":"src","path":"src","type":"directory","children":[{"name":"a.ts","path":"src/a.ts","type":"file"}]},
         {"name":"docs","path":"docs","type":"directory","children":[]},
         {"name":"README.md","path":"README.md","type":"file","size":4210,"modifiedAt":"2026-11-23T02:10:00Z"},
         {"name":"report-q3.pdf","path":"report-q3.pdf","type":"file","size":1840211,"modifiedAt":"2026-11-22T09:00:00Z"},
         {"name":"screenshot.png","path":"screenshot.png","type":"file","size":512000,"modifiedAt":"2026-11-21T09:00:00Z"},
         {"name":"budget.xlsx","path":"budget.xlsx","type":"file","size":88211,"modifiedAt":"2026-11-20T09:00:00Z"},
         {"name":"package.json","path":"package.json","type":"file","size":2101,"modifiedAt":"2026-11-19T09:00:00Z"}]
        """#
        return FileNode.sorted((JSONValue.parse(json)?.array ?? []).compactMap(FileNode.init))
    }()
    var hasNoFolder: Bool { false }
    var filesLoaded: Bool { true }
    var filesError: String? { nil }
    func children(of path: String?) -> [FileNode] {
        guard let path, !path.isEmpty else { return files }
        return FileNode.find(path, in: files)?.children ?? []
    }
    func loadFiles() async {}
    func fileContent(_ path: String) async throws -> FileContent {
        guard let dir = Self.fixture,
              let data = try? Data(contentsOf: dir.appendingPathComponent("content/\(path).json")),
              let json = JSONValue.parse(String(decoding: data, as: UTF8.self)) else { throw APIError(status: 404, message: "dev") }
        return FileContent(json)
    }
    func fileBytes(_ path: String) async throws -> Data { Data("dev \(path)\n".utf8) }
    func version(of path: String) -> Int? { nil }
}

struct DevFilesSurface: View {
    @State private var source = DevFileSource()
    var body: some View {
        NavigationStack {
            // BINY_DEV_FILES_FOLDER / BINY_DEV_FILES_FILE=<path>: where a tap
            // through the list lands, for shots without taps.
            let env = ProcessInfo.processInfo.environment
            if let folder = env["BINY_DEV_FILES_FOLDER"] {
                FolderView(ws: source, folder: folder)
            } else if let file = env["BINY_DEV_FILES_FILE"] {
                FilePreviewView(ws: source, path: file)
            } else {
                FolderView(ws: source, folder: nil).navigationTitle("biny")
            }
        }
        .tint(Theme.accent)
    }
}
#endif
