import XCTest
@testable import Biny

/// X (@Orz_C): three Magpie routing groups with no name of their own were
/// listed as " · routing group" and the picker showed three identical rows.
/// A blank or source-only name shows the model id in its place.
final class ModelNameTests: XCTestCase {
    private func name(_ id: String, _ name: String?) throws -> String {
        var o: [String: Any] = ["providerId": "magpie", "id": id]
        if let name { o["name"] = name }
        let data = try JSONSerialization.data(withJSONObject: o)
        let json = try XCTUnwrap(JSONValue.parse(String(decoding: data, as: UTF8.self)))
        return try XCTUnwrap(ModelInfo(json)).name
    }

    func testNamelessGroupsShowTheirIds() throws {
        let names = try [
            name("group/fast", " · routing group"),
            name("group/cheap", "· routing group"),
            name("auto/deepseek-flash", " · routing group"),
        ]
        XCTAssertEqual(names, ["fast · routing group", "cheap · routing group", "deepseek-flash · routing group"])
        XCTAssertEqual(Set(names).count, 3)
    }

    func testNamedModelsStayAsListed() throws {
        XCTAssertEqual(try name("opencode-go/deepseek-v4-pro", "DeepSeek V4 Pro · OpenCode Go"), "DeepSeek V4 Pro · OpenCode Go")
        XCTAssertEqual(try name("group/fast", "Fast · routing group"), "Fast · routing group")
    }

    func testBlankNameIsTheId() throws {
        XCTAssertEqual(try name("m", ""), "m")
        XCTAssertEqual(try name("m", "   "), "m")
        XCTAssertEqual(try name("m", nil), "m")
        XCTAssertEqual(try name("group/fast", " · "), "group/fast")
        XCTAssertEqual(try name("opencode-go/x", " · OpenCode Go"), "opencode-go/x · OpenCode Go")
    }

    // X (@iamforu_): the picker cut a Magpie model's "· <source>" off its
    // one line, and models of one name from different vendors read alike.
    private func model(_ id: String, _ name: String, provider: String = "magpie") throws -> ModelInfo {
        let data = try JSONSerialization.data(withJSONObject: ["providerId": provider, "id": id, "name": name])
        return try XCTUnwrap(ModelInfo(XCTUnwrap(JSONValue.parse(String(decoding: data, as: UTF8.self)))))
    }

    func testPickerPutsTheSourceOnItsOwnLine() throws {
        let m = try model("opencode-go/deepseek-v4-pro", "DeepSeek V4 Pro · OpenCode Go")
        let text = ModelPickerView.rowText(m, shared: ModelPickerView.sharedNames([m]))
        XCTAssertEqual(text.title, "DeepSeek V4 Pro")
        XCTAssertEqual(text.detail, "OpenCode Go")
    }

    func testPickerTellsSameNamedModelsApartByID() throws {
        let a = try model("openai/gpt-5", "GPT-5")
        let b = try model("azure/gpt-5", "GPT-5")
        let other = try model("gpt-5", "GPT-5", provider: "openai")
        let lone = try model("anthropic/claude-sonnet-4.5", "Claude Sonnet 4.5")
        let shared = ModelPickerView.sharedNames([a, b, other, lone])
        XCTAssertEqual(ModelPickerView.rowText(a, shared: shared).detail, "openai/gpt-5")
        XCTAssertEqual(ModelPickerView.rowText(b, shared: shared).detail, "azure/gpt-5")
        // Another provider's model of that name is not a twin: its section says which.
        XCTAssertNil(ModelPickerView.rowText(other, shared: shared).detail)
        XCTAssertNil(ModelPickerView.rowText(lone, shared: shared).detail)
    }
}
