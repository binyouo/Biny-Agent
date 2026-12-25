import UIKit
import XCTest
@testable import Biny

/// The side switch says the same kind of name in every segment, the longest
/// that fits whole: "远程桌面" had been cut off in an open Duo's narrow list
/// (Discord: yetone, "也太丑了").
@MainActor
final class SideSwitchLabelsTests: XCTestCase {
    private let font = SideSwitch.labelFont(.large)
    private let zh = (full: ["Biny", "herdr", "远程桌面"], short: ["Biny", "herdr", "桌面"])
    private let en = (full: ["Biny", "herdr", "Remote Desktop"], short: ["Biny", "herdr", "Desktop"])

    /// A tab's width in a switch `width` wide with three sides.
    private func seg(_ width: CGFloat) -> CGFloat { width / 3 }

    func testPhoneSizes() {
        // 375pt (SE, mini) to 440pt (Pro Max), less the list's gutters.
        for w in [375.0, 402, 440].map({ CGFloat($0) - 32 }) {
            XCTAssertEqual(SideSwitch.labels(segmentWidth: seg(w), full: zh.full, short: zh.short, font: font), .full, "zh at \(w)")
            XCTAssertNotEqual(SideSwitch.labels(segmentWidth: seg(w), full: en.full, short: en.short, font: font), .icons, "en at \(w)")
        }
        XCTAssertEqual(SideSwitch.labels(segmentWidth: seg(343), full: en.full, short: en.short, font: font), .short, "en on 375pt")
    }

    func testNarrowListFallsBack() {
        XCTAssertEqual(SideSwitch.labels(segmentWidth: 60, full: zh.full, short: zh.short, font: font), .short)
        XCTAssertEqual(SideSwitch.labels(segmentWidth: 40, full: zh.full, short: zh.short, font: font), .icons)
    }

    /// Whatever it picks fits every segment whole.
    func testPickedNamesFit() {
        for w in stride(from: CGFloat(30), through: 160, by: 1) {
            for set in [zh, en] {
                let names: [String]
                switch SideSwitch.labels(segmentWidth: w, full: set.full, short: set.short, font: font) {
                case .full: names = set.full
                case .short: names = set.short
                case .icons: continue
                }
                for n in names {
                    let t = ceil((n as NSString).size(withAttributes: [.font: font]).width)
                    XCTAssertLessThanOrEqual(t + SideSwitch.segmentChrome, w, "\(n) at \(w)")
                }
            }
        }
    }
}
