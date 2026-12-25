import XCTest
@testable import Biny

/// Settings → Providers (X: @iamforu_): what the page reads from
/// GET /api/providers and what it sends back.
final class ProvidersSettingsTests: XCTestCase {
    private func provider(_ text: String) throws -> ProviderConfig {
        try XCTUnwrap(ProviderConfig(XCTUnwrap(JSONValue.parse(text))))
    }

    func testTheKeyIsNeverKeptOnlyItsTail() throws {
        let p = try provider(#"{"id":"openai","name":"OpenAI","type":"openai","apiKey":"sk-test-0000000000wxyz","enabled":true,"models":["gpt-5.5"]}"#)
        XCTAssertTrue(p.hasKey)
        XCTAssertEqual(p.keyHint, "wxyz")
        XCTAssertFalse(String(describing: p).contains("sk-test"), "the key itself must not be kept on the page")
        let short = try provider(#"{"id":"o","type":"ollama","apiKey":"ollama"}"#)
        XCTAssertTrue(short.hasKey)
        XCTAssertEqual(short.keyHint, "", "a short key gives no hint: four of six characters would be most of it")
        XCTAssertFalse(try provider(#"{"id":"x","type":"openai","apiKey":""}"#).hasKey)
    }

    func testModelRowsListTheProvidersThenEnabledOnesItDropped() throws {
        let p = try provider(#"""
        {"id":"c1","name":"Mine","type":"custom","models":["b","gone",{"id":"a"}],
         "availableModels":[{"id":"a","name":"Model A"},{"id":"b","name":"b"},{"id":"m","name":"m","isManual":true},{"id":""},{"id":"a"}]}
        """#)
        XCTAssertEqual(p.models, ["b", "gone", "a"])
        XCTAssertEqual(p.modelRows.map(\.id), ["a", "b", "m", "gone"])
        XCTAssertEqual(p.modelRows.map(\.name), ["Model A", nil, nil, nil], "a name that is only the id is not shown twice")
        XCTAssertEqual(p.modelRows.map(\.manual), [false, false, true, false])
        XCTAssertTrue(p.isCustom)
    }

    func testCreateBodies() throws {
        let magpie = try XCTUnwrap(ProviderKind.predefined.first { $0.id == "magpie" })
        let m = magpie.createBody(name: "Magpie", apiKey: " ", baseURL: magpie.baseURL, apiFormat: "")
        XCTAssertEqual(m["id"]?.string, "magpie")
        XCTAssertEqual(m["type"]?.string, "custom")
        XCTAssertEqual(m["apiKey"]?.string, "magpie-biny", "the gateway's own key, as the desktop sends")
        XCTAssertEqual(m["apiFormat"]?.string, "openai-chat")
        XCTAssertEqual(m["enabled"]?.bool, true)

        let anthropic = try XCTUnwrap(ProviderKind.predefined.first { $0.id == "anthropic" })
        let a = anthropic.createBody(name: "Anthropic", apiKey: " sk-ant \n", baseURL: "", apiFormat: "")
        XCTAssertEqual(a["apiKey"]?.string, "sk-ant")
        XCTAssertNil(a["baseURL"], "no address: the server's default")
        XCTAssertNil(a["apiFormat"])

        let custom = ProviderKind.custom.createBody(name: " Local ", apiKey: "k", baseURL: "http://box:8000/v1 ", apiFormat: "openai-responses")
        XCTAssertNil(custom["id"], "the server names a custom provider")
        XCTAssertEqual(custom["name"]?.string, "Local")
        XCTAssertEqual(custom["baseURL"]?.string, "http://box:8000/v1")
        XCTAssertEqual(custom["apiFormat"]?.string, "openai-responses")
    }

    func testOfferedSkipsTheOnesSetUpButAlwaysCustom() throws {
        let existing = try [provider(#"{"id":"openai","type":"openai"}"#), provider(#"{"id":"c9","type":"custom"}"#)]
        let offered = ProviderKind.offered(existing: existing)
        XCTAssertFalse(offered.contains { $0.id == "openai" })
        XCTAssertTrue(offered.contains { $0.id == "anthropic" })
        XCTAssertEqual(offered.last, .custom)
    }
}
