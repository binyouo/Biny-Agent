// What the Files views browse: a chat's project (WorkspaceModel) or the
// folder an agent works in (AgentFilesModel). Paths are relative to its root.

import Foundation

@MainActor
protocol FileSource: AnyObject {
    /// Nothing to browse at all, e.g. a chat outside any project.
    var hasNoFolder: Bool { get }
    var filesLoaded: Bool { get }
    var filesError: String? { get }
    func children(of path: String?) -> [FileNode]
    func loadFiles() async
    func fileContent(_ path: String) async throws -> FileContent
    func fileBytes(_ path: String) async throws -> Data
    /// Bumped when the file changes on the Mac, so an open preview reloads.
    func version(of path: String) -> Int?
    /// A source that reads each folder as it opens (an agent's folder on a
    /// Mac that lists one at a time): whether `folder`'s entries are here,
    /// its error, the read itself, and a count bumped by each fresh read of
    /// the top, after which opened folders are read again.
    func folderLoaded(_ folder: String?) -> Bool
    func folderError(_ folder: String?) -> String?
    func loadFolder(_ folder: String) async
    func retryFolder(_ folder: String)
    var folderGeneration: Int { get }
}

extension FileSource {
    func folderLoaded(_ folder: String?) -> Bool { filesLoaded }
    func folderError(_ folder: String?) -> String? { filesError }
    func loadFolder(_ folder: String) async {}
    func retryFolder(_ folder: String) {}
    var folderGeneration: Int { 0 }
}
