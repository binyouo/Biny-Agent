import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// 选取到的一个附件，交给 SessionModel.attach 上传。
struct PickedAttachment {
    let name: String
    let mimeType: String
    let data: Data
    let thumbnail: UIImage?
}

/// 把照片、相机和文件转换成可上传的附件。
/// 图片会作为原生媒体交给模型，主机只接受 PNG、JPEG、GIF、WebP；照片（常见 HEIC）统一转成 JPEG，
/// 并把长边缩到 2560 以内，减少上传时间。
enum AttachmentLoader {
    private static let uploadableImages: Set<String> = ["image/png", "image/jpeg", "image/gif", "image/webp"]
    private static let maxImageSide: CGFloat = 2560

    static func photo(_ image: UIImage, name: String) -> PickedAttachment? {
        let scaled = image.scaledDown(toFit: maxImageSide)
        guard let data = scaled.jpegData(compressionQuality: 0.85) else { return nil }
        return PickedAttachment(name: name, mimeType: "image/jpeg", data: data, thumbnail: scaled.scaledDown(toFit: 400))
    }

    private static let stampFormat: DateFormatter = {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyyMMdd-HHmmss"
        return formatter
    }()

    static func photoName(_ index: Int = 0) -> String {
        let stamp = stampFormat.string(from: .now)
        return index == 0 ? "IMG-\(stamp).jpg" : "IMG-\(stamp)-\(index).jpg"
    }

    /// 照片库里的一项：视频按文件读取（先查大小，不把超限的视频读进内存），其余按图片处理。
    static func photosItem(_ item: PhotosPickerItem, index: Int) async throws -> PickedAttachment {
        if item.supportedContentTypes.contains(where: { $0.conforms(to: .movie) }) {
            guard let movie = try await item.loadTransferable(type: PickedMovie.self) else { throw LoadError("无法读取这个视频。") }
            defer { try? FileManager.default.removeItem(at: movie.url) }
            return try file(movie.url)
        }
        guard let data = try await item.loadTransferable(type: Data.self), let image = UIImage(data: data),
              let picked = photo(image, name: photoName(index)) else { throw LoadError("无法读取这张照片。") }
        return picked
    }

    /// 文件 App 里选的文件：受支持的图片原样上传，其它图片格式转成 JPEG，非图片按原类型上传。
    static func file(_ url: URL) throws -> PickedAttachment {
        let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
        if size > SessionModel.maxAttachmentBytes { throw LoadError("\(url.lastPathComponent) 超过 50 MB。") }
        let data = try Data(contentsOf: url)
        let type = UTType(filenameExtension: url.pathExtension) ?? .data
        guard type.conforms(to: .image) else {
            return PickedAttachment(name: url.lastPathComponent, mimeType: type.preferredMIMEType ?? "application/octet-stream", data: data, thumbnail: nil)
        }
        guard let image = UIImage(data: data) else { throw LoadError("无法读取图片 \(url.lastPathComponent)。") }
        if let mime = type.preferredMIMEType, uploadableImages.contains(mime) {
            return PickedAttachment(name: url.lastPathComponent, mimeType: mime, data: data, thumbnail: image.scaledDown(toFit: 400))
        }
        guard let converted = photo(image, name: url.deletingPathExtension().lastPathComponent + ".jpg") else { throw LoadError("无法转换图片 \(url.lastPathComponent)。") }
        return converted
    }

    /// 剪贴板里能作为附件粘贴的内容。只看类型不读内容，不会触发系统的粘贴确认。
    enum Pasteable {
        case image, file
        var title: String { self == .image ? "粘贴图片" : "粘贴文件" }
    }

    static var pasteable: Pasteable? {
        if UIPasteboard.general.hasImages { return .image }
        return pastedFileType(in: UIPasteboard.general.types) == nil ? nil : .file
    }

    /// 复制的文件会带上它的内容类型；纯文字和链接不算文件。
    static func pastedFileType(in types: [String]) -> UTType? {
        types.compactMap { UTType($0) }.first { $0.conforms(to: .data) && !$0.conforms(to: .text) && !$0.conforms(to: .url) && !$0.conforms(to: .rtfd) && $0.preferredFilenameExtension != nil }
    }

    static func paste() async throws -> PickedAttachment {
        let board = UIPasteboard.general
        if board.hasImages {
            guard let image = board.image, let picked = photo(image, name: photoName()) else { throw LoadError("无法读取剪贴板里的图片。") }
            return picked
        }
        guard let type = pastedFileType(in: board.types), let provider = board.itemProviders.first else { throw LoadError("剪贴板里没有可以粘贴的文件。") }
        let name = provider.suggestedName ?? "粘贴的文件"
        return try await withCheckedThrowingContinuation { continuation in
            _ = provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, _ in
                // 临时文件在回调返回后就会删除，所以在这里读完。
                continuation.resume(with: Result {
                    guard let url else { throw LoadError("无法读取剪贴板里的文件。") }
                    let picked = try file(url)
                    let fileName = (name as NSString).pathExtension.isEmpty ? "\(name).\(url.pathExtension)" : name
                    return PickedAttachment(name: fileName, mimeType: picked.mimeType, data: picked.data, thumbnail: picked.thumbnail)
                })
            }
        }
    }

    struct LoadError: LocalizedError {
        let message: String
        init(_ message: String) { self.message = message }
        var errorDescription: String? { message }
    }
}

/// 照片库里的视频先由系统复制到临时目录，再按文件读取。
private struct PickedMovie: Transferable {
    let url: URL

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(importedContentType: .movie) { received in
            let copy = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
                .appendingPathExtension(received.file.pathExtension)
            try FileManager.default.copyItem(at: received.file, to: copy)
            return PickedMovie(url: copy)
        }
    }
}

private extension UIImage {
    func scaledDown(toFit side: CGFloat) -> UIImage {
        let longest = max(size.width, size.height)
        guard longest > side else { return self }
        let ratio = side / longest
        let format = UIGraphicsImageRendererFormat.default()
        format.scale = 1
        return UIGraphicsImageRenderer(size: CGSize(width: size.width * ratio, height: size.height * ratio), format: format).image { _ in
            draw(in: CGRect(origin: .zero, size: CGSize(width: size.width * ratio, height: size.height * ratio)))
        }
    }
}

/// 系统相机拍一张照片。
struct CameraPicker: UIViewControllerRepresentable {
    let onImage: (UIImage) -> Void
    @Environment(\.dismiss) private var dismiss

    static var available: Bool { UIImagePickerController.isSourceTypeAvailable(.camera) }

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let controller = UIImagePickerController()
        controller.sourceType = .camera
        controller.delegate = context.coordinator
        return controller
    }

    func updateUIViewController(_ controller: UIImagePickerController, context: Context) {}

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let parent: CameraPicker
        init(_ parent: CameraPicker) { self.parent = parent }

        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            if let image = info[.originalImage] as? UIImage { parent.onImage(image) }
            parent.dismiss()
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { parent.dismiss() }
    }
}

/// 输入框上方的待发附件：显示缩略图或文件名与上传进度，可以移除；上传失败的轻点重试。
struct AttachmentTray: View {
    let session: SessionModel

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(session.attachments) { item in
                    tile(item)
                        .overlay(alignment: .topTrailing) {
                            Button { session.removeAttachment(item.id) } label: {
                                Image(systemName: "xmark").font(.caption2.weight(.bold)).foregroundStyle(Palette.text)
                                    .frame(width: 20, height: 20).background(Circle().fill(Palette.controlActive))
                                    .padding(4)
                                    .tapTarget(alignment: .topTrailing)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("移除 \(item.name)")
                        }
                }
            }
            .padding(.horizontal, 16)
        }
        .transition(.move(edge: .bottom).combined(with: .opacity))
    }

    @ViewBuilder private func tile(_ item: PendingAttachment) -> some View {
        let shape = RoundedRectangle(cornerRadius: 14, style: .continuous)
        Group {
            if let thumbnail = item.thumbnail {
                Image(uiImage: thumbnail).resizable().scaledToFill().frame(width: 64, height: 64)
            } else {
                VStack(spacing: 4) {
                    Image(systemName: "doc").font(.title3).foregroundStyle(Palette.secondary)
                    Text(item.name).font(.caption2).foregroundStyle(Palette.text).lineLimit(1).truncationMode(.middle)
                }
                .padding(.horizontal, 6)
                .frame(width: 96, height: 64)
                .background(Palette.bubble)
            }
        }
        .clipShape(shape)
        .overlay {
            switch item.state {
            case .waiting, .uploading:
                ZStack {
                    shape.fill(.black.opacity(0.45))
                    if case .uploading(let progress) = item.state {
                        ProgressView(value: progress).progressViewStyle(.circular).tint(.white)
                    } else {
                        ProgressView().tint(.white)
                    }
                }
            case .failed:
                Button { session.retryAttachment(item.id) } label: {
                    ZStack {
                        shape.fill(.black.opacity(0.55))
                        Image(systemName: "arrow.clockwise").font(.headline).foregroundStyle(Palette.red)
                    }
                }
                .buttonStyle(.plain)
                .accessibilityLabel("上传失败，轻点重试")
            case .ready:
                EmptyView()
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(item.name)
    }
}
