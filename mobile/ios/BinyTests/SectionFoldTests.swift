import Observation
import SwiftUI
import XCTest
@testable import Biny

/// Folding a section: its rows go see-through on the tap and stay so until
/// they have left. Shown again in the motion that takes them out, they came
/// back as a ghost under the sections sliding over them.
@MainActor
final class SectionFoldTests: XCTestCase {
    private var isFolded = false
    private var folded: Binding<Bool> { Binding { self.isFolded } set: { self.isFolded = $0 } }

    func testRowsLeavingStaySeeThrough() async throws {
        let folds = SectionFolds()
        folds.toggle("a", folded: folded)
        XCTAssertTrue(folds.hidden("a"))
        try await Task.sleep(for: .milliseconds(150))
        XCTAssertTrue(isFolded, "the rows never left")
        XCTAssertTrue(folds.hidden("a"), "the rows came back while they were leaving")

        // Nothing looks different once they are gone, so nothing is redrawn.
        nonisolated(unsafe) var told = false
        withObservationTracking { _ = folds.hidden("a") } onChange: { told = true }
        try await Task.sleep(for: .milliseconds(600))
        XCTAssertFalse(told, "the list was told again after the fold")
        XCTAssertFalse(folds.hidden("a"))
        XCTAssertTrue(folds.looksFolded("a", isFolded))

        // Unfolded by something other than its header: the rows show.
        isFolded = false
        XCTAssertFalse(folds.hidden("a"))
        XCTAssertFalse(folds.looksFolded("a", isFolded))
    }

    func testUnfoldingWhileRowsLeaveBringsThemBack() async throws {
        let folds = SectionFolds()
        folds.toggle("a", folded: folded)
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertTrue(isFolded)
        folds.toggle("a", folded: folded)
        XCTAssertFalse(isFolded, "the second tap didn't unfold it")
        try await Task.sleep(for: .milliseconds(600))
        XCTAssertFalse(isFolded)
        XCTAssertFalse(folds.hidden("a"), "unfolded rows stayed see-through")

        // And again, from the start.
        folds.toggle("a", folded: folded)
        XCTAssertTrue(folds.hidden("a"))
        XCTAssertTrue(folds.looksFolded("a", isFolded))
    }
}
