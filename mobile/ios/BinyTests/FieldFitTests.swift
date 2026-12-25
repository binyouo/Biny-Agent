import SwiftUI
import XCTest
@testable import Biny

/// The composer remembers how tall its text is at each width (PM-472).
@MainActor final class FieldFitTests: XCTestCase {
    private var window: UIWindow?
    override func tearDown() async throws { window?.isHidden = true; window = nil }

    private func field(_ text: String) throws -> PastingTextView {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let w = UIWindow(windowScene: scene), vc = UIViewController(), v = PastingTextView()
        w.rootViewController = vc; w.isHidden = false; window = w
        v.font = .preferredFont(forTextStyle: .body)
        v.textContainerInset = .zero; v.textContainer.lineFragmentPadding = 0; v.isScrollEnabled = false
        v.text = text
        v.frame = CGRect(x: 20, y: 200, width: 330, height: 130)
        vc.view.addSubview(v); v.layoutIfNeeded()
        return v
    }

    /// What was remembered is what the text needs now, after every way it changes.
    func testRememberedHeightsFollowTheText() throws {
        let v = try field("hello")
        let widths: [CGFloat] = [330, 200, 120]
        func check(_ what: String, line: UInt = #line) {
            for w in widths + widths {
                let fresh = v.sizeThatFits(CGSize(width: w, height: .greatestFiniteMagnitude)).height
                XCTAssertEqual(v.fit(width: w), fresh, "\(what) at \(w)", line: line)
            }
        }
        check("start")
        let one = v.fit(width: 120)
        v.insertText(String(repeating: " more words 好的", count: 9)); check("typed")
        XCTAssertGreaterThan(v.fit(width: 120), one)
        v.insertText("\n"); check("a new line")
        v.deleteBackward(); check("deleted")
        v.setMarkedText("ni hao shi jie ni hao shi jie", selectedRange: NSRange(location: 3, length: 0)); check("composing")
        v.unmarkText(); check("composed")
        v.textStorage.addAttribute(.font, value: UIFont.systemFont(ofSize: 40), range: NSRange(location: 0, length: 5)); check("an attribute")
        v.text = ""; check("emptied")
        v.font = .systemFont(ofSize: 60); check("a font on no text")
        v.text = "x"; check("set")
        v.isScrollEnabled = true; check("scrolling")
    }

    func testCost() throws {
        for n in [20, 130, 600] {
            let v = try field(String(String(repeating: "word 好的 again ", count: 60).prefix(n)))
            func ms(_ f: () -> Void) -> Double {
                let t = CACurrentMediaTime(); for _ in 0..<50 { f() }
                return (CACurrentMediaTime() - t) * 1000 / 50
            }
            let widths: [CGFloat] = [330, 200, 0]
            let raw = ms { for w in widths { _ = v.sizeThatFits(CGSize(width: w, height: .greatestFiniteMagnitude)) } }
            let kept = ms { for w in widths { _ = v.fit(width: w) } }
            print("FIELD n=\(n) three widths: raw \(raw) kept \(kept)")
            XCTAssertLessThan(kept, raw)
        }
    }
}
