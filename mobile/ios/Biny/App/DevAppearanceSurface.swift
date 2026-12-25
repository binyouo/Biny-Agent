#if DEBUG
import SwiftUI
import UIKit

/// `BINY_DEV_SCREEN=appearance`: a stand-in for the chat list that opens
/// Settings as a sheet, the way ThreadsView does, with probes that report
/// the light/dark each part of the screen actually resolved to. Read by
/// AppearanceUITests (X: hiQianFan, System stuck on the last scheme).
struct DevAppearanceSurface: View {
    @State private var showSettings = ProcessInfo.processInfo.environment["BINY_DEV_APPEARANCE_SHEET"] != "0"
    @State private var text = ""

    var body: some View {
        NavigationStack {
            List {
                Button("Open Settings") { showSettings = true }
                TextField("Type here", text: $text)
                    .accessibilityIdentifier("appearance.field")
            }
            .navigationTitle("Appearance")
        }
        .overlay(alignment: .bottomLeading) { AppearanceProbe(name: "root").frame(width: 4, height: 4) }
        .sheet(isPresented: $showSettings) {
            SettingsView()
                .overlay(alignment: .bottomLeading) { AppearanceProbe(name: "sheet").frame(width: 4, height: 4) }
        }
    }
}

/// A 4pt view whose accessibility value says what it resolved to:
/// `dark window=dark behind=dark scene=dark kb=dark | <override chain>`.
struct AppearanceProbe: UIViewRepresentable {
    let name: String
    func makeUIView(context: Context) -> AppearanceProbeView { AppearanceProbeView(name: name) }
    func updateUIView(_ view: AppearanceProbeView, context: Context) { view.refresh() }
}

final class AppearanceProbeView: UIView {
    private let name: String
    private var timer: Timer?

    init(name: String) {
        self.name = name
        super.init(frame: .zero)
        isAccessibilityElement = true
        accessibilityIdentifier = "probe.\(name)"
        accessibilityLabel = "probe \(name)"
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (v: AppearanceProbeView, _: UITraitCollection) in v.refresh() }
        // Overrides set on other views don't always reach this one as a
        // trait change in time for a reader; poll as well.
        timer = Timer.scheduledTimer(withTimeInterval: 0.2, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.refresh() }
        }
    }

    required init?(coder: NSCoder) { fatalError() }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        refresh()
    }

    private static func word(_ s: UIUserInterfaceStyle?) -> String {
        switch s {
        case .dark?: "dark"
        case .light?: "light"
        case .unspecified?: "unspec"
        default: "none"
        }
    }

    func refresh() {
        let w = Self.word
        var chain: [String] = []
        if let window {
            chain.append("W:\(w(window.overrideUserInterfaceStyle))")
            var vc = window.rootViewController
            while let v = vc {
                chain.append("\(type(of: v)):\(w(v.overrideUserInterfaceStyle))")
                vc = v.presentedViewController
            }
        }
        // This view's own controller and its parents.
        var r: UIResponder? = self
        var mine: [String] = []
        while let x = r {
            if let v = x as? UIViewController { mine.append("\(type(of: v)):\(w(v.overrideUserInterfaceStyle))") }
            r = x.next
        }
        // Who holds a `traitOverrides` light/dark between here and the window.
        var pins: [String] = []
        var node: UIView? = self
        while let n = node {
            if n.traitOverrides.contains(UITraitUserInterfaceStyle.self) { pins.append("v.\(type(of: n)):\(w(n.traitOverrides.userInterfaceStyle))") }
            if let vc = n.next as? UIViewController, vc.traitOverrides.contains(UITraitUserInterfaceStyle.self) {
                pins.append("vc.\(type(of: vc)):\(w(vc.traitOverrides.userInterfaceStyle))")
            }
            node = n.superview
        }
        // A presentation's own controller (SwiftUI's sheet pin lives here).
        var top = window?.rootViewController
        while let v = top {
            if let pc = v.presentationController, v.presentingViewController != nil {
                if pc.traitOverrides.contains(UITraitUserInterfaceStyle.self) { pins.append("pc.\(type(of: pc)):\(w(pc.traitOverrides.userInterfaceStyle))") }
                if let o = pc.overrideTraitCollection, o.userInterfaceStyle != .unspecified { pins.append("pcOverride:\(w(o.userInterfaceStyle))") }
            }
            top = v.presentedViewController
        }
        if let scene = window?.windowScene, scene.traitOverrides.contains(UITraitUserInterfaceStyle.self) {
            pins.append("scene:\(w(scene.traitOverrides.userInterfaceStyle))")
        }
        let kb = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            .flatMap(\.windows)
            .first { "\(type(of: $0))".contains("Keyboard") || "\(type(of: $0))".contains("TextEffects") }
        let value = "\(w(traitCollection.userInterfaceStyle)) window=\(w(window?.traitCollection.userInterfaceStyle)) behind=\(w(window?.rootViewController?.view.traitCollection.userInterfaceStyle)) scene=\(w(window?.windowScene?.traitCollection.userInterfaceStyle)) kb=\(w(kb?.traitCollection.userInterfaceStyle)) | \(chain.joined(separator: " > ")) | pins \(pins.joined(separator: " ")) | mine \(mine.joined(separator: " < "))"
        if accessibilityValue != value { accessibilityValue = value }
    }
}
#endif
