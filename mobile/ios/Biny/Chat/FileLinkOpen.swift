// A video plays on a page of its own, full screen, and a link in a message
// to a file on the computer ([plan.md](/Users/me/plan.md), file:///…)
// opens it in the file preview. A video only played inside its bubble,
// with no full-screen button (SwiftUI's VideoPlayer has none), and a tap on
// a file link did nothing: the system has no app for a path on the Mac
// (Discord: TheSiren). The desktop opens the same links in its Files tab
// (mx_links.go, mxFileLinkPath).

import AVFoundation
import AVKit
import SwiftUI
import UIKit

@MainActor
enum TopPresenter {
    /// The page on top, to present over.
    static func top() -> UIViewController? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let scene = scenes.first { $0.activationState == .foregroundActive } ?? scenes.first
        guard var top = scene?.keyWindow?.rootViewController ?? scene?.windows.first?.rootViewController else { return nil }
        while let p = top.presentedViewController, !p.isBeingDismissed { top = p }
        return top
    }
}

/// The system's player on a page of its own: its own close button, scrub
/// bar, Picture in Picture and rotation.
@MainActor
enum FullScreenVideo {
    static func present(_ file: URL) {
        guard let top = TopPresenter.top() else { return }
        // Sound even with the ring switch off, as the system's players do.
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback)
        let vc = PausingPlayerController()
        let player = AVPlayer(url: file)
        vc.player = player
        vc.modalPresentationStyle = .fullScreen
        vc.view.accessibilityIdentifier = "chat.video.fullscreen"
        top.present(vc, animated: true) { player.play() }
    }
}

/// Stops when it is closed, so no sound goes on behind the chat.
private final class PausingPlayerController: AVPlayerViewController {
    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        if isBeingDismissed || presentingViewController == nil { player?.pause() }
    }
}

enum FileLink {
    /// The computer's file a link names, or nil: a file:// URL, or a path
    /// with no scheme (`/Users/me/a.md`, `C:\a\b.md`), a #L12 or ?query cut
    /// off. A folder (no extension) is not taken.
    static func path(_ url: URL) -> String? {
        let scheme = url.scheme?.lowercased()
        guard scheme == nil || scheme == "file" || (scheme?.count == 1) else { return nil } // C:/x reads as scheme "c"
        var raw = url.absoluteString
        if let i = raw.firstIndex(where: { $0 == "#" || $0 == "?" }) { raw = String(raw[..<i]) }
        guard let path = BinyAPI.macFilePath(of: raw) else { return nil }
        let name = (path as NSString).lastPathComponent
        guard !(name as NSString).pathExtension.isEmpty else { return nil }
        return path
    }

    /// Opens the file over the page on top.
    @MainActor static func open(_ path: String) {
        guard let app = AppDelegate.app, let top = TopPresenter.top() else { return }
        Haptics.impact(.light)
        let host = UIHostingController(rootView: AnyView(EmptyView()))
        host.rootView = AnyView(
            FileLinkSheet(path: path, close: { [weak host] in host?.dismiss(animated: true) })
                .environment(app)
        )
        top.present(host, animated: true)
    }
}

/// A linked file: brought over, then shown as a sent file is; a video goes
/// to the full-screen player instead.
private struct FileLinkSheet: View {
    let path: String
    let close: () -> Void
    @Environment(AppModel.self) private var app: AppModel?
    @State private var source: SentFileSource?
    @State private var failure: String?
    @State private var shared: ExportedFiles?

    private var name: String { (path as NSString).lastPathComponent }

    var body: some View {
        NavigationStack {
            Group {
                if let source, source.previewable {
                    FilePreviewView(ws: source, path: source.name)
                } else if let source {
                    VStack(spacing: 14) {
                        FileChip(name: name, mediaType: "")
                        Button("Share") {
                            if let url = try? source.copy() { shared = ExportedFiles(urls: [url]) }
                        }
                        .buttonStyle(.bordered)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else if let failure {
                    Text(failure)
                        .font(.callout)
                        .foregroundStyle(Theme.Text.secondary)
                        .multilineTextAlignment(.center)
                        .padding(32)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    Spinner(size: .small)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
            .navigationTitle(source == nil ? name : "")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Done", action: close).fontWeight(.semibold)
                }
            }
        }
        .tint(Theme.accent)
        .sheet(item: $shared) { ActivitySheet(urls: $0.urls) }
        .task { await load() }
    }

    private func load() async {
        guard source == nil else { return }
        guard let backend = app?.backend(on: nil), let route = BinyAPI.backendImagePath(for: path) else {
            failure = String(localized: "Not connected to your computer.")
            return
        }
        do {
            let data = try await HerdrSent.fetch(backend, route: route)
            let got = SentFileSource(name: name, data: data)
            if ChatFilePart.isVideoName(name), let file = try? got.copy() {
                close()
                try? await Task.sleep(for: .milliseconds(350))
                FullScreenVideo.present(file)
                return
            }
            source = got
        } catch is CancellationError {
        } catch {
            failure = error.localizedDescription
        }
    }
}
