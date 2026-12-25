import XCTest
@testable import Biny

/// The workspace panel's file tree, as a Windows Biny sends it.
final class FileNodeTests: XCTestCase {
    func testWindowsPathsFindNestedFolders() throws {
        let json = try XCTUnwrap(JSONValue.parse(#"""
        [{"name": "src", "path": "src", "type": "directory", "children": [
          {"name": "app", "path": "src\\app", "type": "directory", "children": [
            {"name": "ui", "path": "src\\app\\ui", "type": "directory", "children": [
              {"name": "main.ts", "path": "src\\app\\ui\\main.ts", "type": "file"}]}]}]}]
        """#))
        let files = (json.array ?? []).compactMap(FileNode.init)
        XCTAssertEqual(FileNode.find("src/app", in: files)?.children.map(\.name), ["ui"])
        XCTAssertEqual(FileNode.find("src/app/ui", in: files)?.children.map(\.path), ["src/app/ui/main.ts"])
    }

    func testDedupedConsecutiveCollapsesDoublePushedFolders() {
        let doubled: [WorkspaceRoute] = [.folder("src"), .folder("src"), .folder("src/app"), .folder("src/app")]
        XCTAssertEqual(
            WorkspaceNavigation.dedupedConsecutive(doubled),
            [.folder("src"), .folder("src/app")]
        )
        let distinct: [WorkspaceRoute] = [.folder("src"), .folder("src/app"), .file("src/app/main.ts")]
        XCTAssertEqual(WorkspaceNavigation.dedupedConsecutive(distinct), distinct)
    }
}
