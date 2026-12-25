// Native clipboard image paste for iOS composers (Biny chat and Herdr agents).
// Handles UIPasteboard (Paste menu, keyboard shortcut bar, hardware ⌘V) and
// NSItemProvider delivery (paste(itemProviders:), UITextPasteDelegate, drops)
// across PNG, JPEG, HEIC, WebP, GIF, TIFF, BMP and UIImage payloads while
// leaving plain-text paste untouched.

import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// An image extracted from the clipboard or a paste/drop item provider.
enum PastedImage: Sendable {
    case data(Data)
    case image(UIImage)

    /// Decoded `UIImage` for pipelines that upload PNG/JPEG from a `UIImage`
    /// (e.g. Herdr agent composer).
    func uiImage() -> UIImage? {
        switch self {
        case .image(let image): return image
        case .data(let data): return UIImage(data: data)
        }
    }

    /// Downscaled EXIF-oriented JPEG bytes using the exact same pipeline as
    /// the photo picker (`AttachmentImage`).
    func attachmentJPEG() -> Data? {
        switch self {
        case .data(let data):
            if let jpeg = AttachmentImage.jpeg(from: data) { return jpeg }
            return UIImage(data: data).flatMap { AttachmentImage.jpeg(from: $0) }
        case .image(let image):
            return AttachmentImage.jpeg(from: image)
        }
    }
}

enum ClipboardImagePaste {
    /// Preferred representation order when a single clipboard item offers
    /// multiple image encodings (e.g. Photos puts PNG, JPEG and TIFF on one
    /// item). Choosing one prevents duplicate attachments and avoids forcing
    /// slow TIFF transcodes.
    private static let preferredOrder: [String] = [
        UTType.png.identifier,
        UTType.jpeg.identifier,
        UTType.heic.identifier,
        UTType.webP.identifier,
        UTType.gif.identifier,
        UTType.tiff.identifier,
        UTType.bmp.identifier,
    ]

    /// Image UTTypes declared on composer `UIPasteConfiguration`.
    static let imageTypeIdentifiers: [String] = {
        var seen = Set<String>()
        var result: [String] = []
        func add(_ id: String) {
            if seen.insert(id).inserted { result.append(id) }
        }
        add(UTType.image.identifier)
        for id in preferredOrder { add(id) }
        for id in UIImage.readableTypeIdentifiersForItemProvider { add(id) }
        return result
    }()

    /// Combined image + plain-text UTTypes for composer text views so iOS
    /// advertises image paste on the keyboard toolbar and Edit menu without
    /// breaking normal plain-text paste.
    static let textAndImageTypeIdentifiers: [String] = {
        var seen = Set<String>()
        var result: [String] = []
        func add(_ id: String) {
            if seen.insert(id).inserted { result.append(id) }
        }
        for id in imageTypeIdentifiers { add(id) }
        for id in NSString.readableTypeIdentifiersForItemProvider { add(id) }
        for type in [UTType.utf8PlainText, .plainText, .text, .url] { add(type.identifier) }
        return result
    }()

    @MainActor
    static func pasteConfiguration(acceptingImages: Bool) -> UIPasteConfiguration {
        if acceptingImages {
            return UIPasteConfiguration(acceptableTypeIdentifiers: textAndImageTypeIdentifiers)
        }
        return UIPasteConfiguration(forAccepting: NSString.self)
    }

    static func isImageTypeIdentifier(_ identifier: String) -> Bool {
        guard let type = UTType(identifier) else { return false }
        return type.conforms(to: .image)
    }

    static func preferredImageTypeIdentifier(in identifiers: [String]) -> String? {
        for preferred in preferredOrder {
            if identifiers.contains(preferred) { return preferred }
        }
        return identifiers.first(where: isImageTypeIdentifier)
    }

    static func hasImage(_ provider: NSItemProvider) -> Bool {
        provider.hasItemConformingToTypeIdentifier(UTType.image.identifier)
            || provider.registeredTypeIdentifiers.contains(where: isImageTypeIdentifier)
            || provider.canLoadObject(ofClass: UIImage.self)
    }

    /// Checks whether `pasteboard` holds at least one image without reading
    /// its data (so iOS does not trigger the "Allow Paste" permission prompt).
    @MainActor
    static func pasteboardHasImages(_ pasteboard: UIPasteboard = .general) -> Bool {
        if pasteboard.hasImages { return true }
        return pasteboard.types.contains(where: isImageTypeIdentifier)
    }

    /// Extracts at most one image per pasteboard item (up to `limit`),
    /// preferring raw image `Data` (PNG/JPEG/HEIC/WebP/GIF/TIFF/BMP) and
    /// falling back to `UIImage` when needed.
    @MainActor
    static func extractImages(from pasteboard: UIPasteboard = .general, limit: Int = 8) -> [PastedImage] {
        guard limit > 0 else { return [] }
        let count = pasteboard.numberOfItems
        var results: [PastedImage] = []
        if count > 0, let itemTypes = pasteboard.types(forItemSet: IndexSet(integersIn: 0..<count)) {
            for (index, types) in itemTypes.enumerated() where results.count < limit {
                guard let imageType = preferredImageTypeIdentifier(in: types) else { continue }
                let set = IndexSet(integer: index)
                if let data = pasteboard.data(forPasteboardType: imageType, inItemSet: set)?.first {
                    if AttachmentImage.isDecodable(data) {
                        results.append(.data(data))
                        continue
                    }
                    if let image = UIImage(data: data) {
                        results.append(.image(image))
                        continue
                    }
                }
                if let value = pasteboard.values(forPasteboardType: imageType, inItemSet: set)?.first {
                    if let image = value as? UIImage {
                        results.append(.image(image))
                    } else if let data = value as? Data, AttachmentImage.isDecodable(data) {
                        results.append(.data(data))
                    }
                }
            }
        }
        if results.isEmpty, pasteboard.hasImages, let images = pasteboard.images, !images.isEmpty {
            return Array(images.prefix(limit)).map(PastedImage.image)
        }
        return results
    }

    /// Loads image payloads from `NSItemProvider`s (preserving order) via raw
    /// image data first, falling back to `UIImage` object loading.
    @MainActor
    static func loadImages(
        from providers: [NSItemProvider],
        limit: Int = 8,
        completion: @escaping @MainActor ([PastedImage]) -> Void
    ) {
        let imageProviders = Array(providers.filter(hasImage).prefix(max(0, limit)))
        guard !imageProviders.isEmpty else {
            completion([])
            return
        }

        @MainActor
        final class Collector {
            let providers: [NSItemProvider]
            var slots: [PastedImage?]
            var remaining: Int
            let completion: @MainActor ([PastedImage]) -> Void

            init(providers: [NSItemProvider], completion: @escaping @MainActor ([PastedImage]) -> Void) {
                self.providers = providers
                self.slots = Array(repeating: nil, count: providers.count)
                self.remaining = providers.count
                self.completion = completion
            }

            func finish(index: Int, payload: PastedImage?) {
                slots[index] = payload
                remaining -= 1
                if remaining == 0 {
                    completion(slots.compactMap { $0 })
                }
            }

            func fallbackUIImage(index: Int) {
                let provider = providers[index]
                guard provider.canLoadObject(ofClass: UIImage.self) else {
                    finish(index: index, payload: nil)
                    return
                }
                _ = provider.loadObject(ofClass: UIImage.self) { object, _ in
                    let img = object as? UIImage
                    Task { @MainActor in
                        self.finish(index: index, payload: img.map(PastedImage.image))
                    }
                }
            }
        }

        let collector = Collector(providers: imageProviders, completion: completion)
        for (index, provider) in imageProviders.enumerated() {
            if let typeId = preferredImageTypeIdentifier(in: provider.registeredTypeIdentifiers)
                ?? (provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) ? UTType.image.identifier : nil) {
                _ = provider.loadDataRepresentation(forTypeIdentifier: typeId) { data, _ in
                    let payload: PastedImage? = data.flatMap { d in
                        if AttachmentImage.isDecodable(d) { return .data(d) }
                        return UIImage(data: d).map(PastedImage.image)
                    }
                    Task { @MainActor in
                        if let payload {
                            collector.finish(index: index, payload: payload)
                        } else {
                            collector.fallbackUIImage(index: index)
                        }
                    }
                }
            } else {
                collector.fallbackUIImage(index: index)
            }
        }
    }
}

/// Natural-language chat composer text view backed by `PastingTextView` so
/// Biny chat accepts clipboard image paste (keyboard paste button, Edit menu,
/// ⌘V, item providers) directly alongside normal typing and text paste.
struct ChatComposerField: UIViewRepresentable {
    @Binding var text: String
    var maxLines = 6
    var textColor: UIColor = .label
    var accessibilityLabel: String
    var accessibilityIdentifier = "composerField"
    /// Raised to put the cursor in the field.
    var focusRequest = 0
    var onBeginEditing: (() -> Void)? = nil
    var onEndEditing: (() -> Void)? = nil
    /// Return on a hardware keyboard; Shift-Return still breaks the line.
    var onReturn: (() -> Void)? = nil
    /// Esc on a hardware keyboard; true when it was used.
    var onEscape: (() -> Bool)? = nil
    /// VoiceOver custom action for Dictate.
    var onDictate: (() -> Void)? = nil
    /// The picked references and skills in the text, drawn as badges.
    var pieces: (String) -> [ComposerMarks.Mark] = { _ in [] }
    var onPastePayloads: ([PastedImage]) -> Void

    func makeUIView(context: Context) -> PastingTextView {
        let view = PastingTextView()
        view.delegate = context.coordinator
        view.backgroundColor = .clear
        view.font = .preferredFont(forTextStyle: .body)
        view.adjustsFontForContentSizeCategory = true
        view.textColor = textColor
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        view.isScrollEnabled = false
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        view.placeholder.isHidden = true
        view.accessibilityIdentifier = accessibilityIdentifier
        view.accessibilityLabel = accessibilityLabel
        view.onPastePayloads = onPastePayloads
        view.onEscape = onEscape
        view.marks.pieces = pieces
        view.text = text
        context.coordinator.attach(view)
        applyCustomActions(to: view)
        return view
    }

    func updateUIView(_ view: PastingTextView, context: Context) {
        context.coordinator.parent = self
        view.textColor = textColor
        view.accessibilityIdentifier = accessibilityIdentifier
        view.accessibilityLabel = accessibilityLabel
        view.onPastePayloads = onPastePayloads
        view.onEscape = onEscape
        applyCustomActions(to: view)
        if context.coordinator.focusRequest != focusRequest {
            context.coordinator.focusRequest = focusRequest
            DispatchQueue.main.async {
                if view.window != nil { view.becomeFirstResponder() }
            }
        }
        view.marks.pieces = pieces
        context.coordinator.update(text)
        view.marks.refresh()
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView view: PastingTextView, context: Context) -> CGSize? {
        let width = proposal.width ?? 200
        let line = view.font?.lineHeight ?? 22
        let fitting = view.fit(width: width)
        var height = min(max(fitting, line), line * CGFloat(maxLines))
        if let offered = proposal.height, offered.isFinite { height = max(min(height, offered), line) }
        return CGSize(width: width, height: ceil(height))
    }

    func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

    private func applyCustomActions(to view: PastingTextView) {
        if let onDictate {
            view.accessibilityCustomActions = [
                UIAccessibilityCustomAction(name: "Dictate") { _ in
                    onDictate()
                    return true
                }
            ]
        } else {
            view.accessibilityCustomActions = nil
        }
    }

    final class Coordinator: NSObject, UITextViewDelegate {
        var parent: ChatComposerField
        var focusRequest: Int
        private var lastBoundText: String
        private var boundTextChanged = false
        private var typedText: TypedText?

        init(parent: ChatComposerField) {
            self.parent = parent
            self.focusRequest = parent.focusRequest
            self.lastBoundText = parent.text
        }

        func attach(_ view: PastingTextView) {
            typedText = TypedText(
                binding: { [weak self] in self?.parent.$text },
                shown: { [weak view] in view?.text },
                write: { [weak self, weak view] text, last in
                    guard let self, let view, view.markedTextRange == nil || last || boundTextChanged else { return }
                    view.text = text
                    // Typing undo recorded against the old text must not outlive it:
                    // undone after the text was replaced in code, it edits ranges past
                    // the end and aborts in NSTextStorage.
                    view.undoManager?.removeAllActions()
                    view.invalidateIntrinsicContentSize()
                    view.marks.refresh()
                })
        }

        func update(_ text: String) {
            boundTextChanged = text != lastBoundText
            lastBoundText = text
            typedText?.update(text)
        }

        func textViewDidBeginEditing(_ view: UITextView) {
            parent.onBeginEditing?()
        }

        func textViewDidEndEditing(_ view: UITextView) {
            parent.onEndEditing?()
        }

        func textView(_ view: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
            guard text == "\n", let view = view as? PastingTextView, view.hardwareReturn, let onReturn = parent.onReturn else { return true }
            view.hardwareReturn = false
            onReturn()
            return false
        }

        func textViewDidChangeSelection(_ view: UITextView) {
            (view as? PastingTextView)?.marks.caretMoved()
        }

        func textViewDidChange(_ view: UITextView) {
            typedText?.type(view.text ?? "")
            view.invalidateIntrinsicContentSize()
        }
    }
}
