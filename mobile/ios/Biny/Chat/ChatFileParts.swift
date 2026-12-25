// A `file` part that isn't a picture, in either side of the chat: a video
// (`biny send video`, or one picked from the library) plays in the chat, any
// other file is a card that opens it. Replies used to drop these parts, so
// a video Biny sent never showed on the phone at all (yetone, 2026-12-21).
// Their url is the Mac's (http://localhost:23001/api/gallery/cache/…, or a
// file on it); the bytes come over whatever link the phone has, as images do
// (BinyAPI.imageData).

import AVFoundation
import AVKit
import SwiftUI

struct ChatFilePart: View {
    let part: Part

    var body: some View {
        let name = Self.name(part)
        if (part.url ?? "").isEmpty {
            FileChip(name: name, mediaType: part.mediaType ?? "")
        } else if Self.isVideo(part) {
            ChatVideoCard(url: part.url ?? "", name: name)
        } else {
            SentFileCard(name: name, route: part.url ?? "")
                .accessibilityIdentifier("chat.file")
        }
    }

    /// The file's name: as sent, else the url's last path segment, given the
    /// media type's extension when it has none (the preview goes by it).
    static func name(_ p: Part) -> String {
        var name = p.filename?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if name.isEmpty, let url = p.url, !url.hasPrefix("data:") {
            let path = URL(string: url)?.path ?? url
            name = (path as NSString).lastPathComponent
        }
        if name.isEmpty || name == "/" { name = String(localized: "File") }
        if (name as NSString).pathExtension.isEmpty, let ext = mediaExtension(p.mediaType) {
            name += ".\(ext)"
        }
        return name
    }

    /// Video the phone can play: AVFoundation takes MP4 and QuickTime, not WebM.
    static func isVideo(_ p: Part) -> Bool {
        let type = (p.mediaType ?? "").lowercased()
        let ext = ((p.filename ?? p.url ?? "") as NSString).pathExtension.lowercased()
        if type.hasPrefix("video/") { return !type.contains("webm") && ext != "webm" && ext != "mkv" }
        return ["mp4", "m4v", "mov"].contains(ext)
    }

    /// A file name the phone plays as video.
    static func isVideoName(_ name: String) -> Bool {
        ["mp4", "m4v", "mov"].contains((name as NSString).pathExtension.lowercased())
    }

    private static func mediaExtension(_ type: String?) -> String? {
        switch (type ?? "").lowercased() {
        case "video/mp4": "mp4"
        case "video/quicktime": "mov"
        case "video/x-m4v": "m4v"
        case "audio/mpeg": "mp3"
        case "audio/mp4", "audio/x-m4a": "m4a"
        case "audio/wav", "audio/x-wav": "wav"
        case "application/pdf": "pdf"
        case "text/plain": "txt"
        case "text/markdown": "md"
        case "text/html": "html"
        case "application/json": "json"
        case "application/zip": "zip"
        default: nil
        }
    }
}

/// A video in the chat: a quiet card with a play button; a tap brings the
/// clip over and plays it on a page of its own, full screen, with the
/// system's controls (FullScreenVideo). It played inside the bubble, where
/// SwiftUI's player has no full-screen button (Discord: TheSiren).
struct ChatVideoCard: View {
    let url: String
    let name: String
    @Environment(AppModel.self) private var app: AppModel?
    @Environment(\.herdrComputer) private var computer
    @State private var aspect: CGFloat = 16 / 9
    @State private var loading = false
    @State private var failure: String?

    /// Clips already brought over this session, by url: scrolled back to,
    /// one plays again without fetching.
    @MainActor private static var copies: [String: URL] = [:]

    private let shape = RoundedRectangle(cornerRadius: 14, style: .continuous)

    var body: some View {
        ZStack {
            Button(action: play) {
                ZStack {
                    Theme.Surface.code
                    Circle()
                        .fill(.regularMaterial)
                        .frame(width: 52, height: 52)
                        .overlay {
                            if loading {
                                Spinner(size: .small)
                            } else {
                                Image(systemName: failure == nil ? "play.fill" : "arrow.clockwise")
                                    .font(.system(size: 20, weight: .semibold))
                                    .foregroundStyle(Theme.Text.primary)
                                    .offset(x: failure == nil ? 2 : 0)
                            }
                        }
                }
                .overlay(alignment: .bottomLeading) {
                    Text(failure ?? name)
                        .font(.caption2)
                        .foregroundStyle(Theme.Text.secondary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                        .padding(.horizontal, 10)
                        .padding(.bottom, 8)
                }
                .contentShape(shape)
            }
            .buttonStyle(.pressable)
            .disabled(loading)
            // On the button itself (not a wrapper around it), so it reads
            // and is found as one button.
            .accessibilityLabel(Text(name))
            .accessibilityValue(Text(failure ?? (loading ? String(localized: "Loading…") : "")))
            .accessibilityHint(Text("Plays the video"))
            .accessibilityIdentifier("chat.video")
        }
        .aspectRatio(aspect, contentMode: .fit)
        .frame(maxWidth: 300, maxHeight: 380)
        .clipShape(shape)
    }

    private func play() {
        guard !loading else { return }
        Haptics.selection()
        if let copy = Self.copies[url], FileManager.default.fileExists(atPath: copy.path) {
            start(copy)
            return
        }
        // A video on the open web streams; one on the Mac comes over the link.
        if BinyAPI.backendImagePath(for: url) == nil, !url.hasPrefix("data:"), let remote = URL(string: url), remote.scheme?.hasPrefix("http") == true {
            start(remote)
            return
        }
        guard let api = app?.api(on: computer) else {
            failure = String(localized: "Not connected to your computer.")
            return
        }
        loading = true
        failure = nil
        Task {
            defer { loading = false }
            do {
                let data = try await api.imageData(url: url)
                let copy = try Self.write(data, name: name)
                Self.copies[url] = copy
                start(copy)
            } catch is CancellationError {
            } catch let e as APIError where e.status == 404 {
                failure = String(localized: "This file is no longer on your computer.")
            } catch {
                failure = error.localizedDescription
            }
        }
    }

    private func start(_ file: URL) {
        FullScreenVideo.present(file)
        // The card takes the clip's shape for the next look at it.
        Task { if let shape = await Self.aspect(of: file) { aspect = shape } }
    }

    /// The clip's width over its height, as it is shown (rotation applied).
    private static func aspect(of file: URL) async -> CGFloat? {
        let asset = AVURLAsset(url: file)
        guard let track = try? await asset.loadTracks(withMediaType: .video).first,
              let loaded = try? await track.load(.naturalSize, .preferredTransform) else { return nil }
        let shown = loaded.0.applying(loaded.1)
        let w = abs(shown.width), h = abs(shown.height)
        guard w > 0, h > 0 else { return nil }
        return w / h
    }

    /// The bytes under the clip's own name (AVPlayer goes by the extension).
    private static func write(_ data: Data, name: String) throws -> URL {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("chat-video", isDirectory: true)
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let file = dir.appendingPathComponent(name)
        try data.write(to: file, options: .atomic)
        return file
    }
}
