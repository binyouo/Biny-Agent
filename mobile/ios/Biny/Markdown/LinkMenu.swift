import SwiftUI
import UIKit

extension EnvironmentValues {
    /// Opens a link in the paired computer's browser, where its sign-ins
    /// and its localhost are (an agent's chat); nil where there is none.
    @Entry var openOnComputer: OpenOnComputer? = nil
}

/// What `openOnComputer` holds. A bare closure can't be compared, so each pass
/// of the page that set it was a new value, and ran the whole conversation and
/// its composer again (PM-409). Two of the same `id` do the same thing.
struct OpenOnComputer: Equatable {
    let id: String
    let open: (URL) -> Void

    init(id: String, open: @escaping (URL) -> Void) {
        self.id = id
        self.open = open
    }

    func callAsFunction(_ url: URL) { open(url) }

    nonisolated static func == (a: Self, b: Self) -> Bool { a.id == b.id }
}

/// A web page shown inside the app, full screen over whatever is on screen
/// (WebBrowserView).
enum InAppBrowser {
    @MainActor static func open(_ url: URL) {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let scene = scenes.first { $0.activationState == .foregroundActive } ?? scenes.first
        guard var top = scene?.keyWindow?.rootViewController ?? scene?.windows.first?.rootViewController else {
            UIApplication.shared.open(url)
            return
        }
        while let p = top.presentedViewController, !p.isBeingDismissed { top = p }
        // Only a web page opens here; anything else is the system's to open.
        guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" else {
            UIApplication.shared.open(url)
            return
        }
        let host = WebBrowserHost(rootView: AnyView(EmptyView()))
        host.rootView = AnyView(WebBrowserView(model: WebBrowserModel(url: url),
                                               close: { [weak host] in host?.dismiss(animated: true) },
                                               onBand: { [weak host] in host?.darkBand = $0.readsDark }))
        host.modalPresentationStyle = .fullScreen
        top.present(host, animated: true)
    }
}

/// The links in a message, in its long-press menu: a tap on a link opens
/// it in the app (ThreadLink.web), and these are the other places it can go.
/// One link's choices sit in the menu itself; several each get their own.
struct LinkMenuItems: View {
    let text: String
    @Environment(\.openOnComputer) private var openOnComputer

    /// Links past this are left to the tap: a menu of a dozen addresses
    /// is no help.
    static let maxLinks = 4

    static func links(in text: String) -> [URL] {
        var seen = Set<String>()
        var out: [URL] = []
        for m in WebLinks.matches(in: text) where seen.insert(m.url.absoluteString).inserted {
            out.append(m.url)
            if out.count == maxLinks { break }
        }
        return out
    }

    var body: some View {
        let links = Self.links(in: text)
        if links.count == 1, let url = links.first {
            Section { choices(url) }
        } else if links.count > 1 {
            Section {
                ForEach(links, id: \.self) { url in
                    Menu {
                        choices(url)
                    } label: {
                        Label(WebLinks.describe(url), systemImage: "link")
                    }
                }
            }
        }
    }

    @ViewBuilder private func choices(_ url: URL) -> some View {
        Button {
            UIApplication.shared.open(url)
        } label: { Label("Open in Safari", systemImage: "safari") }
        if let openOnComputer {
            Button {
                openOnComputer(url)
            } label: { Label("Open on Computer", systemImage: "desktopcomputer") }
        }
        Button {
            UIPasteboard.general.url = url
            Haptics.impact(.light)
        } label: { Label("Copy Link", systemImage: "link") }
    }
}
