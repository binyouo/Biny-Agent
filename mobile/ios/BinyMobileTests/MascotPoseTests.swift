import XCTest
@testable import BinyMobile

/// 人物姿势与桌面端同一套公式：对照 tests/fixtures/mascot-pose.json，样例由 tests/mascot-pose.test.ts 生成。
final class MascotPoseTests: XCTestCase {
    private struct Fixture: Decodable {
        struct Case: Decodable {
            let vital, act, mood: String
            let time: Double
            let pose: [String: Double]
        }
        let spring: [String: Double]
        let cases: [Case]
    }

    private func fixture() throws -> Fixture {
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "mascot-pose", withExtension: "json"))
        return try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: url))
    }

    private func check(_ pose: MascotPose, _ expected: [String: Double], _ label: String) {
        let shared = MascotPose.parameters.filter { $0.name != "gray" && $0.name != "off" }
        XCTAssertEqual(Set(shared.map(\.name)), Set(expected.keys), "两端的参数不一致")
        for parameter in shared {
            XCTAssertEqual(pose[keyPath: parameter.path], expected[parameter.name] ?? .nan, accuracy: 2e-5, "\(label) \(parameter.name)")
        }
    }

    func testPosesMatchDesktop() throws {
        let fixture = try fixture()
        XCTAssertGreaterThan(fixture.cases.count, 100)
        for item in fixture.cases {
            let state = PersonalPresence(vital: try XCTUnwrap(.init(rawValue: item.vital)), act: try XCTUnwrap(.init(rawValue: item.act)), mood: try XCTUnwrap(.init(rawValue: item.mood)))
            check(.compose(state, at: item.time), item.pose, "\(item.vital)/\(item.act)/\(item.mood)@\(item.time)")
        }
    }

    func testSpringsMatchDesktop() throws {
        var springs = MascotSprings(.compose(.resting, at: 0))
        let target = MascotPose.compose(PersonalPresence(vital: .sleeping), at: 0)
        springs.step(to: target, dt: 0.03)
        springs.step(to: target, dt: 0.1)
        check(springs.value, try fixture().spring, "spring")
    }

    /// 新版电脑发来不认识的取值时按平静待着处理，认识的部分照常生效。
    func testUnknownPresenceValuesFallBack() throws {
        let value = try JSONDecoder().decode(PersonalPresence.self, from: Data(#"{"vital":"sleepy","act":"dancing","mood":"happy"}"#.utf8))
        XCTAssertEqual(value, PersonalPresence(vital: .sleepy, act: .idle, mood: .happy))
        XCTAssertEqual(PersonalPresence(vital: .sleeping, act: .work).text, "睡着，后台在跑")
        XCTAssertEqual(PersonalPresence.resting.text, "")
    }
}
