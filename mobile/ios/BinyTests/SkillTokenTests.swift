import XCTest
@testable import Biny

/// A skill picked with `/` in the desktop composer rides in the text as
/// `<name>`, named in `metadata.slashSelectedSkills`; the bubble shows a
/// skill chip there, not the raw tag (segmentUserText in
/// src/lib/references/userText.ts).
final class SkillTokenTests: XCTestCase {
    func testAPickedSkillTokenBecomesASkillSegment() {
        let p = MessageText.parse("<pdf> summarize this file", skills: ["pdf"])
        XCTAssertEqual(p.segments, [.skill("pdf"), .text(" summarize this file")])
        XCTAssertEqual(p.plain, "pdf summarize this file")
    }

    func testOnlyNamedSkillsCount() {
        let p = MessageText.parse("<pdf> use a <div> here and <xlsx>", skills: ["pdf"])
        XCTAssertEqual(p.segments, [.skill("pdf"), .text(" use a <div> here and <xlsx>")])
        XCTAssertEqual(MessageText.parse("<pdf> hi").segments, [.text("<pdf> hi")], "no metadata: every tag stays text")
    }

    func testSkillsAndMentionsInterleave() {
        let p = MessageText.parse("<docx> rewrite @[notes.md](biny://file/notes.md) then <pdf>", skills: ["docx", "pdf"])
        XCTAssertEqual(p.segments, [
            .skill("docx"), .text(" rewrite "), .ref(label: "notes.md", uri: "biny://file/notes.md"), .text(" then "), .skill("pdf"),
        ])
    }

    func testASkillOnItsOwnIsNotEmpty() {
        let p = MessageText.parse("<frontend-design>", skills: ["frontend-design"])
        XCTAssertEqual(p.segments, [.skill("frontend-design")])
        XCTAssertFalse(p.isEmpty)
    }

    func testTheCacheKeepsSkillSetsApart() {
        XCTAssertEqual(MessageText.parse("<pdf> x").segments, [.text("<pdf> x")])
        XCTAssertEqual(MessageText.parse("<pdf> x", skills: ["pdf"]).segments, [.skill("pdf"), .text(" x")])
    }

    func testMetadataNamesTheSkills() {
        let meta = MessageMetadata([
            "slashSelectedSkills": [["id": "s1", "name": "pdf"], ["id": "s2", "name": ""], ["id": "s3"]],
        ])
        XCTAssertEqual(meta.slashSelectedSkills, ["pdf"])
        XCTAssertEqual(MessageMetadata(nil).slashSelectedSkills, [])
    }
}
