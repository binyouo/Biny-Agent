// A card's files on its page (docs/board.md, Attachments): pictures as
// thumbnails that open full screen, other files as rows that open in the
// file preview. Read-only: files are added and removed on the desktop.

import SwiftUI
import UIKit

struct BoardAttachmentsSection: View {
    let card: BoardCard
    let lightbox: Lightbox

    private var images: [BoardAttachment] { card.attachments.filter(\.isImage) }
    private var files: [BoardAttachment] { card.attachments.filter { !$0.isImage } }

    var body: some View {
        if !card.attachments.isEmpty {
            Section("Files") {
                if !images.isEmpty {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 84, maximum: 140), spacing: 8)], spacing: 8) {
                        ForEach(images) { a in
                            BoardThumb(path: BoardAPI.attachmentPath(card: card.id, a.id, thumb: 512), name: a.name) { image in
                                open(a, image)
                            }
                        }
                    }
                    .padding(.vertical, 6)
                }
                ForEach(files) { a in
                    SentFileCard(name: a.name, route: BoardAPI.attachmentPath(card: card.id, a.id), detail: a.size, row: true)
                }
            }
        }
    }

    private func full(_ a: BoardAttachment) -> String { BoardAPI.attachmentPath(card: card.id, a.id) }

    /// The viewer starts on the thumbnail and brings the file itself; a
    /// swipe pages through the card's other pictures.
    private func open(_ a: BoardAttachment, _ thumb: UIImage) {
        let urls = images.map(full)
        lightbox.gallery = { urls }
        lightbox.show(thumb, url: full(a))
    }
}

/// One picture's square thumbnail.
private struct BoardThumb: View {
    let path: String
    let name: String
    let open: (UIImage) -> Void
    @AppEnvironment private var app
    @State private var image: UIImage?
    @State private var failed = false

    var body: some View {
        Button {
            if let image { open(image) }
        } label: {
            Theme.Surface.code
                .aspectRatio(1, contentMode: .fit)
                .overlay {
                    if let image {
                        Image(uiImage: image).resizable().scaledToFill()
                    } else if failed {
                        Image(systemName: "photo").foregroundStyle(Theme.Text.tertiary)
                    } else {
                        ProgressView()
                    }
                }
                .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                .contentShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        }
        .buttonStyle(.pressable)
        .disabled(image == nil)
        .accessibilityLabel(Text(name))
        .accessibilityHint("Opens full screen")
        .task(id: path) {
            image = await ImageCache.shared.image(for: path, api: app.boardsAPI)
            failed = image == nil
        }
    }
}
