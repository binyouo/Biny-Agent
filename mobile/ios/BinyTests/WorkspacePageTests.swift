import XCTest
import SwiftUI
import WebKit
@testable import Biny

/// HTML and SVG files from the workspace render as pages, their bytes and
/// relative assets read through the file source (Discord: an SVG artifact
/// showed nothing on the phone).
@MainActor
final class WorkspacePageTests: XCTestCase {
    private final class FakeSource: FileSource {
        var files: [String: Data] = [:]
        var requested: [String] = []
        var hasNoFolder: Bool { false }
        var filesLoaded: Bool { true }
        var filesError: String? { nil }
        func children(of path: String?) -> [FileNode] { [] }
        func loadFiles() async {}
        func fileContent(_ path: String) async throws -> FileContent { throw APIError(status: 404, message: "no") }
        func fileBytes(_ path: String) async throws -> Data {
            requested.append(path)
            guard let d = files[path] else { throw APIError(status: 404, message: "Not found") }
            return d
        }
        func version(of path: String) -> Int? { nil }
    }

    private let svg = Data(#"<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="300"><rect width="1200" height="300" fill="red"/></svg>"#.utf8)

    func testPaths() {
        XCTAssertEqual(WorkspacePage.url("out/chart.svg")?.absoluteString, "biny-ws://workspace/out/chart.svg")
        XCTAssertEqual(WorkspacePage.workspacePath(URL(string: "biny-ws://workspace/out/a%20b.svg")!), "out/a b.svg")
        XCTAssertNil(WorkspacePage.workspacePath(URL(string: "https://workspace/a.svg")!))
        XCTAssertNil(WorkspacePage.workspacePath(URL(string: "biny-ws://workspace/")!))
        XCTAssertTrue(FileKind.isPage("x.SVG"))
        XCTAssertTrue(FileKind.isPage("index.html"))
        XCTAssertFalse(FileKind.isPage("a.png"))
        XCTAssertTrue(FileKind.isMedia("clip.mov"))
        // A zip is fetched as bytes, never read as text (Discord: jym).
        XCTAssertTrue(FileKind.isBinary("output.zip"))
        XCTAssertFalse(FileKind.isBinary("notes.md"))
        XCTAssertTrue(FileKind.looksBinary("PK\u{3}\u{4}\u{0}\u{0}"))
        XCTAssertFalse(FileKind.looksBinary("中文 text\n"))
        XCTAssertEqual(FileKind.of(name: "a.svg", isDirectory: false), .image)
    }

    func testSVGRendersFittedToTheScreen() async throws {
        let src = FakeSource()
        src.files["out/my chart.svg"] = svg
        let web = try host(WorkspacePageView(source: src, path: "out/my chart.svg"))
        let size = try await waitFor(web, "(() => { const i = document.querySelector('img'); return i && i.complete && i.naturalWidth ? i.naturalWidth + 'x' + i.getBoundingClientRect().width : '' })()")
        let parts = size.split(separator: "x").compactMap { Double($0) }
        XCTAssertGreaterThan(parts.first ?? 0, 0, "the SVG decoded")
        XCTAssertGreaterThan(parts.last ?? 0, 300, "and is drawn across the screen")
        XCTAssertLessThanOrEqual(parts.last ?? .infinity, 390, "but no wider than the phone")
        XCTAssertEqual(src.requested, ["out/my chart.svg"])
    }

    func testHTMLLoadsItsRelativeAssets() async throws {
        let src = FakeSource()
        src.files["site/index.html"] = Data(#"<!doctype html><link rel="stylesheet" href="style.css"><img src="img/dot.svg"><p id=p>hi</p>"#.utf8)
        src.files["site/style.css"] = Data("#p{color:rgb(1, 2, 3)}".utf8)
        src.files["site/img/dot.svg"] = svg
        let web = try host(WorkspacePageView(source: src, path: "site/index.html"))
        let got = try await waitFor(web, "(() => { const i = document.querySelector('img'); const p = document.getElementById('p'); return i && i.complete && i.naturalWidth && p ? getComputedStyle(p).color + '|' + (i.naturalWidth > 0) : '' })()")
        XCTAssertEqual(got, "rgb(1, 2, 3)|true")
    }

    private var window: UIWindow?

    private func host(_ view: WorkspacePageView) throws -> WKWebView {
        let vc = UIHostingController(rootView: view.frame(width: 390, height: 700))
        let w = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 700))
        w.rootViewController = vc
        w.makeKeyAndVisible()
        window = w
        vc.view.layoutIfNeeded()
        func find(_ v: UIView) -> WKWebView? {
            if let w = v as? WKWebView { return w }
            for s in v.subviews { if let f = find(s) { return f } }
            return nil
        }
        return try XCTUnwrap(find(vc.view))
    }

    private func waitFor(_ web: WKWebView, _ js: String, timeout: TimeInterval = 10) async throws -> String {
        let end = Date().addingTimeInterval(timeout)
        while Date() < end {
            if let s = try? await web.evaluateJavaScript(js) as? String, !s.isEmpty { return s }
            try await Task.sleep(for: .milliseconds(100))
        }
        XCTFail("page never got there: \(js)")
        return ""
    }
}
