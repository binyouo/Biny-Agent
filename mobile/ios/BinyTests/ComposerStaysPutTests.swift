import SwiftUI
import UIKit
import XCTest
@testable import Biny

/// The composer's buttons stay where they are whatever the draft's length
/// (X: @Alex540545947): + on the left and send on the right, on a pill's
/// last line or in a card's row under the field. Only the field grows
/// taller. A draft past one line used to move them to a row under the
/// field, and back again.
@MainActor
final class ComposerStaysPutTests: XCTestCase {
    private final class Frames {
        var plus: CGRect = .zero
        var brain: CGRect = .zero
        var send: CGRect = .zero
        var field: CGRect = .zero
        var model: CGRect = .zero
    }

    private static let oneLine = "Run the tests"
    private static let pastOneLine = "Run the unit tests again, then archive the app for TestFlight"
    private static let fourLines = "one\ntwo\nthree\nfour"

    private struct Probe: ViewModifier {
        let set: (CGRect) -> Void
        func body(content: Content) -> some View {
            content.onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { set($0) }
        }
    }

    private static func button(_ set: @escaping (CGRect) -> Void) -> some View {
        Color.gray.frame(width: 44, height: 44).modifier(Probe(set: set))
    }

    private static func field(_ text: String, _ set: @escaping (CGRect) -> Void) -> some View {
        Text(text.isEmpty ? " " : text)
            .font(.body)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 14)
            .padding(.vertical, 11)
            .frame(minHeight: 44)
            .modifier(Probe(set: set))
    }

    /// Biny's own chat: the pill, + on the left, send on the right.
    private struct PillRow: View {
        let text: String
        let frames: Frames
        var body: some View {
            VStack {
                Spacer()
                ComposerBarLayout(card: false, spacing: 6) {
                    ComposerStaysPutTests.field(text) { frames.field = $0 }
                    ComposerStaysPutTests.button { frames.plus = $0 }
                        .layoutValue(key: ComposerBarLayout.Leading.self, value: true)
                    ComposerStaysPutTests.button { frames.send = $0 }
                }
                .padding(.horizontal, 16)
            }
        }
    }

    private func layout<V: View>(_ view: V) throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: view)
        window.makeKeyAndVisible()
        RunLoop.main.run(until: Date().addingTimeInterval(0.4))
        window.isHidden = true
    }

    private func frames<V: View>(_ make: (String, Frames) -> V) throws -> [(String, Frames)] {
        try ["", Self.oneLine, Self.pastOneLine, Self.fourLines].map { text in
            let f = Frames()
            try layout(make(text, f))
            return (text, f)
        }
    }

    private func assertStaysPut(_ all: [(String, Frames)], file: StaticString = #filePath, line: UInt = #line) {
        let rest = all[0].1
        XCTAssertGreaterThan(rest.field.width, 0, "not laid out", file: file, line: line)
        for (text, f) in all {
            let name = text.isEmpty ? "empty" : "\(text.split(separator: "\n").count) line(s) \"\(text.prefix(12))…\""
            XCTAssertEqual(f.plus.minX, rest.plus.minX, accuracy: 0.5, "\(name): + moved sideways", file: file, line: line)
            XCTAssertEqual(f.send.minX, rest.send.minX, accuracy: 0.5, "\(name): send moved sideways", file: file, line: line)
            XCTAssertEqual(f.plus.maxY, rest.plus.maxY, accuracy: 0.5, "\(name): + moved up or down", file: file, line: line)
            XCTAssertEqual(f.send.maxY, rest.send.maxY, accuracy: 0.5, "\(name): send moved up or down", file: file, line: line)
            XCTAssertEqual(f.field.maxY, f.send.maxY, accuracy: 0.5, "\(name): the buttons are not on the field's last line", file: file, line: line)
            XCTAssertLessThanOrEqual(f.plus.maxX, f.field.minX, "\(name): + is not beside the field", file: file, line: line)
            XCTAssertGreaterThanOrEqual(f.send.minX, f.field.maxX, "\(name): send is not beside the field", file: file, line: line)
        }
        XCTAssertGreaterThan(all[3].1.field.height, all[1].1.field.height + 40, "four lines did not make the field taller", file: file, line: line)
    }

    /// A conversation's card: the field, and under it +, More, the
    /// brain (a glyph and a label, the glyph alone when short of room),
    /// the model, then send.
    private struct CardRow: View {
        var text = ""
        let model: String
        let frames: Frames
        var body: some View {
            VStack {
                Spacer()
                ComposerBarLayout(card: true) {
                    ComposerStaysPutTests.field(text) { frames.field = $0 }
                    ComposerStaysPutTests.button { frames.plus = $0 }
                        .layoutValue(key: ComposerBarLayout.Leading.self, value: true)
                    ComposerStaysPutTests.button { _ in }
                        .layoutValue(key: ComposerBarLayout.Leading.self, value: true)
                    ViewThatFits(in: .horizontal) {
                        Color.gray.frame(width: 90, height: 44)
                        Color.gray.frame(width: 44, height: 44)
                    }
                    .modifier(Probe { frames.brain = $0 })
                    .layoutValue(key: ComposerBarLayout.Leading.self, value: true)
                    .layoutValue(key: ComposerBarLayout.Yields.self, value: true)
                    Text(model).font(.footnote).lineLimit(2).truncationMode(.middle).modifier(Probe { frames.model = $0 })
                        .layoutValue(key: ComposerBarLayout.Leading.self, value: true)
                        .layoutValue(key: ComposerBarLayout.Flexible.self, value: true)
                    ComposerStaysPutTests.button { frames.send = $0 }
                }
                .padding(.horizontal, 16)
            }
        }
    }

    /// The model stays in the card's row at every length of its name. A
    /// router's long name (X: @iamforu_) took a line of its own between
    /// the field and the row, which read as a stray (the owner, 12-22):
    /// now the brain gives up its label, and the name wraps in the row.
    func testModelStaysInTheRowAtEveryLength() throws {
        let short = Frames()
        try layout(CardRow(model: "Claude Opus 5.5", frames: short))
        XCTAssertGreaterThan(short.model.width, 0, "not laid out")
        XCTAssertEqual(short.brain.width, 90, accuracy: 0.5, "the brain gave up its label with room to spare")

        let long = Frames()
        try layout(CardRow(model: "deepseek-ai/DeepSeek-V3.2-Exp-Preview-Long-Context", frames: long))
        XCTAssertEqual(long.brain.width, 44, accuracy: 0.5, "the brain kept its label beside a long name")
        for (name, f) in [("short", short), ("long", long)] {
            XCTAssertGreaterThanOrEqual(f.model.minY, f.field.maxY - 0.5, "\(name): the name runs into the field")
            XCTAssertEqual(f.model.maxY, f.send.maxY, accuracy: 0.5, "\(name): the name left the row")
            XCTAssertGreaterThanOrEqual(f.model.minX, f.brain.maxX, "\(name): the name overlaps the brain")
            XCTAssertLessThanOrEqual(f.model.maxX, f.send.minX + 0.5, "\(name): the name runs into send")
            XCTAssertEqual(f.plus.maxY, f.send.maxY, accuracy: 0.5, "\(name): the row lost its line")
            XCTAssertEqual(f.plus.minX, short.plus.minX, accuracy: 0.5)
            XCTAssertEqual(f.send.minX, short.send.minX, accuracy: 0.5)
        }
    }

    /// An agent's composer is a card at every length: the field grows
    /// upward and its row stays where it was.
    func testCardKeepsItsRowAtEveryLength() throws {
        let all = try frames { CardRow(text: $0, model: "Opus 5.5", frames: $1) }
        let rest = all[0].1
        XCTAssertGreaterThan(rest.field.width, 0, "not laid out")
        for (text, f) in all {
            let name = text.isEmpty ? "empty" : "\"\(text.prefix(12))…\""
            for (what, now, then) in [("+", f.plus, rest.plus), ("effort", f.brain, rest.brain), ("the model", f.model, rest.model), ("send", f.send, rest.send)] {
                XCTAssertEqual(now.minX, then.minX, accuracy: 0.5, "\(name): \(what) moved sideways")
                XCTAssertEqual(now.maxY, then.maxY, accuracy: 0.5, "\(name): \(what) moved up or down")
            }
            XCTAssertLessThanOrEqual(f.field.maxY, f.plus.minY + 0.5, "\(name): the field runs into the row")
        }
        XCTAssertGreaterThan(all[3].1.field.height, all[1].1.field.height + 40, "four lines did not make the field taller")
    }

    /// A page with little room (iPhone Duo's outer screen, the keyboard up, a
    /// photo attached) squashed the card to 73pt around 92pt of field and
    /// buttons, and send hung out of its lower edge (the owner, 12-24).
    func testCardHoldsItsButtonsOnAShortPage() throws {
        final class Card { var frame: CGRect = .zero }
        func measure(room: CGFloat) throws -> (card: CGRect, Frames) {
            let card = Card(), f = Frames()
            try layout(
                AgentComposerCard(onTap: {}) {
                    ComposerStaysPutTests.field("") { f.field = $0 }
                    ComposerStaysPutTests.button { f.plus = $0 }
                        .layoutValue(key: ComposerBarLayout.Leading.self, value: true)
                    ComposerStaysPutTests.button { f.send = $0 }
                }
                .modifier(Probe { card.frame = $0 })
                .frame(height: room)
            )
            return (card.frame, f)
        }
        let roomy = try measure(room: 300)
        XCTAssertGreaterThan(roomy.card.height, 0, "not laid out")
        for room: CGFloat in [300, 80, 60, 20] {
            let (card, f) = try measure(room: room)
            XCTAssertEqual(card.height, roomy.card.height, accuracy: 0.5, "\(room)pt of room: the card was squashed")
            XCTAssertLessThanOrEqual(f.send.maxY, card.maxY - 7.5, "\(room)pt of room: send is out of the card")
            XCTAssertLessThanOrEqual(f.plus.maxY, card.maxY - 7.5, "\(room)pt of room: + is out of the card")
            XCTAssertGreaterThanOrEqual(f.field.minY, card.minY + 7.5, "\(room)pt of room: the field is out of the card")
        }
    }

    /// With less room than its lines take, a long draft scrolls in what is
    /// left and the bar ends where the page does, as a card and as a pill:
    /// whole, it pushed send under the keyboard.
    func testALongDraftScrollsInTheRoomThereIs() throws {
        final class Bar { var frame: CGRect = .zero }
        func measure(card: Bool, room: CGFloat) throws -> (bar: CGRect, Frames) {
            let bar = Bar(), f = Frames()
            try layout(
                ComposerBarLayout(card: card) {
                    AgentComposerField(text: .constant(String(repeating: "Then check the longest draft the field shows. ", count: 12)),
                                       placeholder: "Message", onPasteImages: { _ in })
                        .padding(.vertical, 7)
                        .modifier(Probe { f.field = $0 })
                    ComposerStaysPutTests.button { f.plus = $0 }
                        .layoutValue(key: ComposerBarLayout.Leading.self, value: true)
                    ComposerStaysPutTests.button { f.send = $0 }
                }
                .padding(8)
                .modifier(Probe { bar.frame = $0 })
                .frame(height: room)
            )
            return (bar.frame, f)
        }
        for card in [true, false] {
            let name = card ? "card" : "pill"
            let whole = try measure(card: card, room: 400)
            XCTAssertGreaterThan(whole.bar.height, 180, "\(name): the draft is too short to say anything")
            let (bar, f) = try measure(card: card, room: 150)
            XCTAssertLessThanOrEqual(bar.height, 151, "\(name): taller than the room")
            XCTAssertGreaterThan(bar.height, 140, "\(name): gave up more than it had to")
            XCTAssertGreaterThanOrEqual(f.field.minY, bar.minY + 7.5, "\(name): the field is out of the bar")
            for (what, frame) in [("+", f.plus), ("send", f.send)] {
                XCTAssertLessThanOrEqual(frame.maxY, bar.maxY - 7.5, "\(name): \(what) is out of the bar")
                if card { XCTAssertGreaterThanOrEqual(frame.minY, f.field.maxY - 0.5, "\(name): \(what) runs into the field") }
            }
        }
    }

    func testPillKeepsItsButtonsAtEveryLength() throws {
        assertStaysPut(try frames { PillRow(text: $0, frames: $1) })
    }
}
