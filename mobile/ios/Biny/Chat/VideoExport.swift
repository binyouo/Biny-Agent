import AVFoundation
import CoreTransferable
import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers

// A video picked from the photo library, made sendable: re-encoded as an
// MP4 at a size the link and the computer can take (a phone's 4K HEVC
// runs to hundreds of MB a minute), with a still for the attachment chip.

/// The library's file, copied out of the picker's sandbox before it goes away.
private struct PickedMovie: Transferable {
    let url: URL

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(contentType: .movie) { SentTransferredFile($0.url) } importing: { received in
            let dir = FileManager.default.temporaryDirectory.appendingPathComponent("picked-\(UUID().uuidString)", isDirectory: true)
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            let copy = dir.appendingPathComponent(received.file.lastPathComponent)
            try FileManager.default.copyItem(at: received.file, to: copy)
            return PickedMovie(url: copy)
        }
    }
}

struct ExportedVideo {
    let url: URL
    /// The original's name with an .mp4 extension, e.g. IMG_1234.mp4.
    let name: String
    let bytes: Int
    let thumbnail: UIImage?

    /// Removes the temporary files once the video is sent or dropped.
    func discard() {
        try? FileManager.default.removeItem(at: url.deletingLastPathComponent())
    }
}

struct VideoExportError: LocalizedError {
    let errorDescription: String?
}

enum VideoExport {
    static func isVideo(_ item: PhotosPickerItem) -> Bool {
        item.supportedContentTypes.contains { $0.conforms(to: .movie) }
    }

    /// `preset` caps the frame size; a smaller original keeps its own.
    static func mp4(from item: PhotosPickerItem, preset: String = AVAssetExportPreset1280x720) async throws -> ExportedVideo {
        guard let movie = try await item.loadTransferable(type: PickedMovie.self) else {
            throw VideoExportError(errorDescription: String(localized: "Couldn't read the video."))
        }
        let source = movie.url
        let dir = source.deletingLastPathComponent()
        let name = source.deletingPathExtension().lastPathComponent + ".mp4"
        let out = dir.appendingPathComponent("export-" + name)
        let asset = AVURLAsset(url: source)
        do {
            guard let session = AVAssetExportSession(asset: asset, presetName: preset) else {
                throw VideoExportError(errorDescription: String(localized: "This video can't be converted."))
            }
            session.shouldOptimizeForNetworkUse = true
            if #available(iOS 18, *) {
                try await session.export(to: out, as: .mp4)
            } else {
                session.outputURL = out
                session.outputFileType = .mp4
                await session.export()
                if let error = session.error { throw error }
            }
            try? FileManager.default.removeItem(at: source)
            let bytes = (try? out.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
            return ExportedVideo(url: out, name: name, bytes: bytes, thumbnail: await still(of: AVURLAsset(url: out)))
        } catch {
            try? FileManager.default.removeItem(at: dir)
            throw error
        }
    }

    private static func still(of asset: AVAsset) async -> UIImage? {
        let generator = AVAssetImageGenerator(asset: asset)
        generator.appliesPreferredTrackTransform = true
        generator.maximumSize = CGSize(width: 384, height: 384)
        guard let frame = try? await generator.image(at: .zero).image else { return nil }
        return UIImage(cgImage: frame)
    }
}

/// The play mark over a video's still.
struct VideoBadge: View {
    var body: some View {
        Image(systemName: "play.fill")
            .font(.system(size: 11, weight: .bold))
            .foregroundStyle(.white)
            .padding(6)
            .background(.black.opacity(0.45), in: Circle())
    }
}
