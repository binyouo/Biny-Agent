import XCTest
@testable import Biny

/// A project's more folders come JSON-encoded in a string
/// (`additionalPaths`).
@MainActor
final class MoreFoldersTests: XCTestCase {
    func testProjectFoldersFromEncodedString() {
        let ws = Workspace(.object([
            "id": "p", "name": "biny", "path": "/work/biny",
            "additionalPaths": .string(#"["/work/api","/work/docs","/work/api",""]"#),
        ]))!
        XCTAssertEqual(ws.folders, ["/work/api", "/work/docs"], "repeats and blanks dropped, order kept")
        XCTAssertEqual(ws.path, "/work/biny", "the main folder stays the working directory")
    }

    func testProjectWithoutFolders() {
        XCTAssertEqual(Workspace(.object(["id": "p"]))!.folders, [])
        XCTAssertEqual(Workspace(.object(["id": "p", "additionalPaths": .null]))!.folders, [])
        XCTAssertEqual(Workspace(.object(["id": "p", "additionalPaths": "not json"]))!.folders, [])
        XCTAssertEqual(Workspace(.object(["id": "p", "additionalPaths": .array(["/a"])]))!.folders, ["/a"])
    }

    func testRemoteProject() {
        XCTAssertEqual(Workspace(.object(["id": "p", "remoteHostId": "h1"]))!.remoteHostId, "h1")
        XCTAssertNil(Workspace(.object(["id": "p", "remoteHostId": ""]))!.remoteHostId)
    }

    func testAddingKeepsOrderWithoutRepeats() {
        XCTAssertEqual(MoreFolders.adding("/b", to: ["/a"]), ["/a", "/b"])
        XCTAssertEqual(MoreFolders.adding("/a", to: ["/a", "/b"]), ["/a", "/b"])
        XCTAssertEqual(MoreFolders.short("/Users/me/code/api"), "~/code/api")
        XCTAssertEqual(MoreFolders.short("/srv/api"), "/srv/api")
    }
}
