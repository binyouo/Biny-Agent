import UIKit

/// A picture on its way to an agent: the bytes that go up, and the small copy
/// the field shows. Decoding and encoding stay off the main thread, which a
/// 12-megapixel photo used to hold with the keyboard up and the list moving.
struct AgentPicture: Sendable {
    let data: Data
    let mimeType: String
    let thumbnail: UIImage?

    /// From the photo library. HEIC goes up as JPEG, which every agent can read.
    static func photo(_ data: Data, png: Bool) async -> AgentPicture? {
        await Task.detached(priority: .userInitiated) {
            guard let image = UIImage(data: data) else { return nil }
            return png ? AgentPicture(data: data, mimeType: "image/png", thumbnail: small(image))
                : AgentPicture(data: image.jpegData(compressionQuality: 0.85) ?? data, mimeType: "image/jpeg", thumbnail: small(image))
        }.value
    }

    /// A pasted image goes up as PNG, so a screenshot's text stays sharp;
    /// only one too big for that goes as JPEG.
    static func pasted(_ image: UIImage) async -> AgentPicture? {
        await Task.detached(priority: .userInitiated) {
            if let data = image.pngData(), data.count < 8_000_000 {
                return AgentPicture(data: data, mimeType: "image/png", thumbnail: small(image))
            }
            guard let data = image.jpegData(compressionQuality: 0.85) else { return nil }
            return AgentPicture(data: data, mimeType: "image/jpeg", thumbnail: small(image))
        }.value
    }

    /// Straight from the camera: at most 1600 px on the long side, as JPEG.
    static func taken(_ image: UIImage) async -> AgentPicture? {
        await Task.detached(priority: .userInitiated) {
            AttachmentImage.jpeg(from: image).map { AgentPicture(data: $0, mimeType: "image/jpeg", thumbnail: small(image)) }
        }.value
    }

    /// Bytes that go up as they are (a marked-up picture).
    static func ready(_ data: Data, mimeType: String) async -> AgentPicture {
        await Task.detached(priority: .userInitiated) {
            AgentPicture(data: data, mimeType: mimeType, thumbnail: UIImage(data: data).map(small))
        }.value
    }

    private nonisolated static func small(_ image: UIImage) -> UIImage {
        image.preparingThumbnail(of: CGSize(width: 192, height: 192)) ?? image
    }
}

/// The whole of a picked file, read off the main thread: one in iCloud Drive
/// may still have to come down.
func pickedFile(_ url: URL) async -> Data? {
    await Task.detached(priority: .userInitiated) { try? Data(contentsOf: url) }.value
}
