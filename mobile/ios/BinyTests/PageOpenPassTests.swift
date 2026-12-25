import Observation
import SwiftUI
import XCTest
@testable import Biny

/// Opening a chat ran the whole page and its composer seven to nine times, and
/// leaving Biny's own up to fourteen (PM-409): each value here, kept in the
/// page's state or set as a new closure, was one more pass.
@MainActor
final class PageOpenPassTests: XCTestCase {
    @MainActor @Observable
    final class Stage {
        var pass = 0
        @ObservationIgnored var children = 0
        @ObservationIgnored var parents = 0
        @ObservationIgnored let reading = TurnRailReading()
    }

    private struct Parent: View {
        let stage: Stage
        var body: some View {
            stage.parents += 1
            return Text(verbatim: "\(stage.pass)")
                .background { Child(stage: stage).environment(\.openOnComputer, OpenOnComputer(id: "p") { _ in }) }
        }
    }

    private struct Child: View {
        let stage: Stage
        @Environment(\.openOnComputer) private var openOnComputer
        var body: some View {
            stage.children += 1
            return Text(verbatim: openOnComputer == nil ? "no" : "yes")
        }
    }

    private func settle() async throws { try await Task.sleep(for: .milliseconds(120)) }

    func testOpeningOnTheComputerIsTheSameValueEachPass() async throws {
        let stage = Stage()
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: Parent(stage: stage))
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        try await settle()
        let (parents, children) = (stage.parents, stage.children)
        XCTAssertGreaterThan(children, 0)
        for _ in 0..<5 {
            stage.pass += 1
            try await settle()
        }
        XCTAssertGreaterThanOrEqual(stage.parents, parents + 5)
        XCTAssertEqual(stage.children, children, "the reader ran again for a value that hadn't changed")
        XCTAssertNotEqual(OpenOnComputer(id: "a") { _ in }, OpenOnComputer(id: "b") { _ in })
    }

    /// A page sliding in or out: the title's slot is somewhere else each frame.
    @MainActor @Observable
    final class Slide {
        var x: CGFloat = 20
        @ObservationIgnored var pages = 0
        @ObservationIgnored var titleMiddle: CGFloat = 0
    }

    private struct Sliding: View {
        let slide: Slide
        var body: some View { Page(slide: slide).offset(x: slide.x) }
    }

    private struct Page: View {
        let slide: Slide
        var body: some View {
            slide.pages += 1
            return HStack(spacing: 0) {
                Text(verbatim: "Title").fixedSize()
                    .onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).midX } action: { slide.titleMiddle = $0 }
                    .modifier(CentredInBar(paneWidth: 400))
                Spacer(minLength: 0)
            }
            .frame(width: 400)
        }
    }

    func testTheTitlesPlaceIsItsOwnBusiness() async throws {
        let slide = Slide()
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: Sliding(slide: slide).frame(maxWidth: .infinity, alignment: .leading).ignoresSafeArea())
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        try await settle()
        let pages = slide.pages
        XCTAssertGreaterThan(pages, 0)
        XCTAssertEqual(slide.titleMiddle, 200, accuracy: 1, "the title isn't in the middle")
        for x in [30, 45, 60, 75] as [CGFloat] {
            slide.x = x
            try await settle()
            XCTAssertEqual(slide.titleMiddle, 200, accuracy: 1, "the title isn't in the middle at \(x)")
        }
        XCTAssertEqual(slide.pages, pages, "the page ran again as its title moved")
    }

    func testTheSafeAreaReachesTheListWithoutThePage() throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let list = ChatCollectionViewController()
        let handle = ChatCollectionController()
        // Measured before there is a list: it gets it as it arrives.
        handle.safeArea = EdgeInsets(top: 150, leading: 0, bottom: 210, trailing: 0)
        handle.vc = list
        window.rootViewController = list
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        window.layoutIfNeeded()
        XCTAssertEqual(list.collectionView.adjustedContentInset.top, 150, accuracy: 1)
        XCTAssertEqual(list.collectionView.adjustedContentInset.bottom, 210, accuracy: 1)
        // The keyboard comes up, and goes again.
        for bottom in [480, 210] as [CGFloat] {
            handle.safeArea = EdgeInsets(top: 150, leading: 0, bottom: bottom, trailing: 0)
            window.layoutIfNeeded()
            XCTAssertEqual(list.collectionView.adjustedContentInset.bottom, bottom, accuracy: 1)
        }
    }

    func testOnlyAnotherMessageBeingReadIsNews() {
        let marks = (0..<6).map { TurnRailMark(id: "m\($0)", text: "Message \($0)") }
        let reading = TurnRailReading()
        reading.resize(600, marks: marks, atEnd: false, firstLoadedId: "m0")
        for (i, top) in [CGFloat(-900), -500, -100, 500, 900, 1300].enumerated() {
            reading.report("m\(i)", top: top, marks: marks, atEnd: false, firstLoadedId: "m0")
        }
        XCTAssertEqual(reading.current, 2)

        let news = News()
        withObservationTracking { _ = reading.current } onChange: { news.count += 1 }
        // The keyboard coming up, and a scroll inside one turn.
        reading.resize(500, marks: marks, atEnd: false, firstLoadedId: "m0")
        reading.report("m2", top: -140, marks: marks, atEnd: false, firstLoadedId: "m0")
        reading.report("m3", top: 460, marks: marks, atEnd: false, firstLoadedId: "m0")
        XCTAssertEqual(news.count, 0)
        XCTAssertEqual(reading.current, 2)
        // The next message goes past the line.
        reading.report("m3", top: 120, marks: marks, atEnd: false, firstLoadedId: "m0")
        XCTAssertEqual(news.count, 1)
        XCTAssertEqual(reading.current, 3)
        // A taller reading area takes in the next one.
        reading.report("m4", top: 300, marks: marks, atEnd: false, firstLoadedId: "m0")
        reading.resize(900, marks: marks, atEnd: false, firstLoadedId: "m0")
        XCTAssertEqual(reading.current, 4)
    }

    private final class News: @unchecked Sendable { var count = 0 }
}
