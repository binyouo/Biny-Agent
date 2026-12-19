@testable import BinyMobile
import XCTest
import WebKit

final class WorkspaceTests: XCTestCase {
    func testDiffLocations() {
        let diff = WorkspaceDiff("--- a/x\n+++ b/x\n@@ -8,2 +10,3 @@ label\n same\n--- old\n+++ new\n+new\n\\ No newline at end of file\n@@ -25 +30,0 @@\n-gone\n")
        XCTAssertEqual(diff.hunks, [2, 8])
        XCTAssertEqual(diff.lines.map(\.old), [nil, nil, nil, 8, 9, nil, nil, nil, nil, 25])
        XCTAssertEqual(diff.lines.map(\.new), [nil, nil, nil, 10, nil, 11, 12, nil, nil, nil])
    }

    func testBareHunksAndConcatenatedChanges() {
        let diff = WorkspaceDiff("@@\n-one\n+two\n--- a\n+++ b\n@@\n+three")
        XCTAssertEqual(diff.hunks, [0, 5])
        XCTAssertTrue(diff.lines[1].removed)
        XCTAssertTrue(diff.lines[2].added)
        XCTAssertNil(diff.lines[4].new)
        XCTAssertEqual(diff.lines[6].new, 1)
    }

    @MainActor func testBundledTerminalRendersOutput() async throws {
        let url = try XCTUnwrap(Bundle.main.url(forResource: "terminal", withExtension: "html"))
        let config = WKWebViewConfiguration()
        let bridge = TerminalTestBridge()
        config.userContentController.add(bridge, name: "terminal")
        let web = WKWebView(frame: CGRect(x: 0, y: 0, width: 390, height: 600), configuration: config)
        web.loadFileURL(url, allowingReadAccessTo: url)
        await fulfillment(of: [bridge.ready], timeout: 12)
        let data = Data("\u{1b}[31mBiny 终端\u{1b}[0m".utf8).base64EncodedString()
        let rendered = try await web.callAsyncJavaScript("""
            window.receive(true, data)
            await new Promise(resolve => term.write('', resolve))
            return term.buffer.active.getLine(0).translateToString(true)
            """, arguments: ["data": data], in: nil, contentWorld: .page)
        XCTAssertEqual(rendered as? String, "Biny 终端")
    }
}

private final class TerminalTestBridge: NSObject, WKScriptMessageHandler {
    let ready = XCTestExpectation(description: "Terminal loaded")
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        if (message.body as? [String: Any])?["ready"] as? Bool == true { ready.fulfill() }
    }
}
