import SwiftUI
import UIKit
import XCTest
@testable import Biny

/// Closing an opened-out iPhone Duo over an agent's chat: the page takes the
/// outer display's width, whatever order the size, the width class and the
/// layout passes come in.
@MainActor
final class DuoFoldWidthTests: XCTestCase {
    private static let open = CGSize(width: 951, height: 669)

    private var app: AppModel?

    private func settle(_ s: Double) { RunLoop.main.run(until: Date().addingTimeInterval(s)) }

    private func find<T: UIView>(_ type: T.Type, in view: UIView) -> [T] {
        (view as? T).map { [$0] } ?? [] + view.subviews.flatMap { find(type, in: $0) }
    }

    private func chain(_ view: UIView) -> String {
        var out: [String] = []
        var v: UIView? = view
        while let c = v, !(c is UIWindow) {
            let owner = (c.next as? UIViewController).map { " <\(String(describing: type(of: $0)).prefix(40))>" } ?? ""
            let i = c.safeAreaInsets
            out.append("\(String(describing: type(of: c)).prefix(46))\(owner) x\(Int(c.frame.minX)) \(Int(c.bounds.width))×\(Int(c.bounds.height)) safe r\(Int(i.right)) b\(Int(i.bottom)) mask\(c.autoresizingMask.rawValue)\(c.translatesAutoresizingMaskIntoConstraints ? "" : " AL")")
            v = c.superview
        }
        return out.reversed().enumerated().map { "\($0.offset) \($0.element)" }.joined(separator: "\n")
    }

    private func layers(_ probe: UIView) -> [UIView] {
        var out: [UIView] = []
        var v: UIView? = probe
        while let c = v, !(c is UIWindow) { out.append(c); v = c.superview }
        return out.reversed()
    }

    private func probe(_ window: UIWindow) -> RailProbe.Probe? { find(RailProbe.Probe.self, in: window).first }

    /// An agent's page on the open display. WindowFit is off meanwhile, as
    /// the simulator's scene stays the outer display's.
    private func opened(_ body: (UIWindow, CGSize) throws -> Void) throws {
        try XCTSkipUnless(OrientationLock.isDuo, "a Duo's layout only")
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let keys = ["home.personal", PhoneUse.key]
        let saved = keys.map { UserDefaults.standard.object(forKey: $0) }
        defer { for (k, v) in zip(keys, saved) { UserDefaults.standard.set(v, forKey: k) } }
        UserDefaults.standard.set(false, forKey: "home.personal")
        UserDefaults.standard.set(PhoneUse.both.rawValue, forKey: PhoneUse.key)
        fit(false)
        defer { fit(true) }
        let app = AppModel()
        let snap = DuoSideSwitchCostTests.bigSnapshot(tabs: 12)
        let backend = FakeHerdrBackend(reachable: true, snapshot: snap)
        app.useBackendForTesting(backend)
        app.devUseAgents(AgentsModel(backend: backend), snapshot: snap)
        let window = UIWindow(windowScene: scene)
        window.traitOverrides.horizontalSizeClass = .regular
        window.frame = CGRect(origin: .zero, size: Self.open)
        window.rootViewController = UIHostingController(rootView: ThreadsView().environment(app))
        window.makeKeyAndVisible()
        window.layoutIfNeeded()
        defer { app.agents?.stop(); window.isHidden = true; window.rootViewController = nil }
        settle(0.3)
        app.requestedThreadId = AgentRoute.pane("p3")
        settle(0.7)
        XCTAssertEqual(find(RailProbe.Probe.self, in: window).map { Int($0.bounds.width) }.max(), 546, "the page beside the list, less the rail")
        try body(window, scene.coordinateSpace.bounds.size)
    }

    private func fit(_ on: Bool) { if on { unsetenv("BINY_DEV_NO_FIT") } else { setenv("BINY_DEV_NO_FIT", "1", 1) } }

    private func shut(_ w: UIWindow, _ s: CGSize) {
        w.traitOverrides.horizontalSizeClass = .compact
        w.frame = CGRect(origin: .zero, size: s)
    }

    /// Nothing between the window and the page is larger than the window:
    /// what WindowFit goes by.
    private func assertFits(_ w: UIWindow, _ name: String, line: UInt = #line) {
        let probes = find(RailProbe.Probe.self, in: w)
        XCTAssertFalse(probes.isEmpty, name, line: line)
        for p in probes {
            let wide = layers(p).filter { $0.bounds.width > w.bounds.width + 1 || $0.bounds.height > w.bounds.height + 1 }
            if !wide.isEmpty { print("DUOFOLD \(name)\n\(chain(p))") }
            XCTAssertTrue(wide.isEmpty, "\(name): \(wide.map { "\(type(of: $0)) \($0.bounds.size)" }) in \(w.bounds.size)", line: line)
        }
    }

    /// UIKit's own way through the fold, whatever order the size, the width
    /// class and the hinge come in.
    func testFolds() throws {
        let ways: [(String, (UIWindow, CGSize) -> Void)] = [
            ("at once", { self.shut($0, $1) }),
            ("animated", { w, s in UIView.animate(withDuration: 0.4) { self.shut(w, s); w.layoutIfNeeded() } }),
            ("size, then class", { w, s in
                w.frame = CGRect(origin: .zero, size: s)
                self.settle(0.3)
                w.traitOverrides.horizontalSizeClass = .compact
            }),
            ("half open first", { w, s in
                DuoHomeController.current?.hinge(book: true)
                self.settle(0.6)
                self.assertFits(w, "half open")
                DuoHomeController.current?.hinge(book: false)
                self.settle(0.05)
                self.shut(w, s)
            }),
            ("upright first", { w, s in
                w.frame = CGRect(x: 0, y: 0, width: Self.open.height, height: Self.open.width)
                self.settle(0.5)
                self.assertFits(w, "upright")
                self.shut(w, s)
            }),
            ("under a full-screen page", { w, s in
                let over = UIViewController()
                over.modalPresentationStyle = .fullScreen
                w.rootViewController?.present(over, animated: false)
                self.settle(0.3)
                self.shut(w, s)
                self.settle(0.3)
                over.dismiss(animated: false)
            }),
        ]
        for (name, fold) in ways {
            try opened { w, s in
                assertFits(w, "\(name), open")
                fold(w, s)
                settle(0.8)
                assertFits(w, name)
            }
        }
    }

    /// Any one view between the window and the page keeps the open
    /// display's column (631 pt), as a photo of 2026-12-24 shows it: the
    /// title in the middle of a page that runs on under the rail. `seen`
    /// says whether the page is laid out while WindowFit looks.
    private func keepsWidth(_ width: CGFloat, seen: Bool) throws {
        try opened { w, s in
            shut(w, s)
            settle(0.8)
            let page = try XCTUnwrap(probe(w)).bounds.width, count = layers(try XCTUnwrap(probe(w))).count
            @MainActor func wide() throws -> Bool { try XCTUnwrap(probe(w)).bounds.width > page + 1 }
            var stuck: [String] = [], tried = 0
            // From the tabs' page in: the photo's tab bar was in its place.
            // The last three are the page's own content, SwiftUI's to size.
            for k in 5..<(count - 3) {
                let layer = layers(try XCTUnwrap(probe(w)))[k], was = layer.frame
                let name = "\(k) \(String(describing: type(of: layer)).prefix(44))"
                fit(seen)
                layer.frame.size.width = width
                layer.setNeedsLayout()
                settle(0.2)
                if !seen {
                    // Some are put right by UIKit itself on the next pass.
                    guard try wide() else { continue }
                    fit(true)
                    w.frame.size.width = s.width - 4
                    w.layoutIfNeeded()
                    w.frame.size.width = s.width
                    settle(0.3)
                }
                tried += 1
                if try wide() { stuck.append("\(name): page \(Int(probe(w)?.bounds.width ?? 0)), not \(Int(page))") }
                fit(false)
                layer.frame = was
                layer.setNeedsLayout()
                settle(0.15)
            }
            print("DUOFOLD kept \(Int(width)) seen \(seen): \(tried) tried, \(stuck.count) stuck\n" + stuck.map { "DUOFOLD   \($0)" }.joined(separator: "\n"))
            XCTAssertGreaterThan(tried, 5)
            XCTAssertTrue(stuck.isEmpty, "\(stuck)")
        }
    }

    func testKeptWidthSeen() throws { try keepsWidth(631, seen: true) }
    func testKeptWidthUnseen() throws { try keepsWidth(631, seen: false) }
    /// Half a book's page: only 9 pt too wide, and its probe within the window.
    func testKeptHalfWidthUnseen() throws { try keepsWidth(475, seen: false) }
}
