// The composer's text view: a pasted image goes to the chat instead of the text.

import SwiftUI
import UIKit
import UniformTypeIdentifiers

final class PastingTextView: UITextView, UITextPasteDelegate {
    /// One was made this launch (FirstUse makes the first if no page has).
    private(set) static var made = false
    var pasteboard: UIPasteboard = .general
    var onPastePayloads: (([PastedImage]) -> Void)? {
        didSet { updatePasteConfiguration() }
    }
    var onEscape: (() -> Bool)?
    let placeholder = UILabel()
    /// A bare Return is down on a hardware keyboard, with no word being
    /// composed: the newline it is about to type is a send instead. While
    /// an input method composes, Return commits the word, not a newline.
    var hardwareReturn = false
    /// Links, commands and mentions drawn as one piece each.
    private(set) lazy var marks = ComposerMarksPainter(self)
    /// The height the text needs at each width asked about since it last
    /// changed. UIKit keeps only the last answer, and a page asks about a few
    /// widths in turn on every pass: a keyboard on its way up laid the same
    /// words out again each time (PM-472).
    private var fits: [CGFloat: CGFloat] = [:]
    nonisolated(unsafe) private var edits: (any NSObjectProtocol)?

    private var acceptsImages: Bool { onPastePayloads != nil }

    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        if markedTextRange == nil, presses.contains(where: { $0.key?.keyCode == .keyboardEscape }), onEscape?() == true { return }
        if let key = presses.first(where: { $0.key?.keyCode == .keyboardReturnOrEnter })?.key {
            hardwareReturn = key.modifierFlags.isDisjoint(with: [.shift, .alternate, .control, .command]) && markedTextRange == nil
        }
        super.pressesBegan(presses, with: event)
    }

    override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        if presses.contains(where: { $0.key?.keyCode == .keyboardReturnOrEnter }) { hardwareReturn = false }
        super.pressesEnded(presses, with: event)
    }

    override func pressesCancelled(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        if presses.contains(where: { $0.key?.keyCode == .keyboardReturnOrEnter }) { hardwareReturn = false }
        super.pressesCancelled(presses, with: event)
    }

    override init(frame: CGRect, textContainer: NSTextContainer?) {
        super.init(frame: frame, textContainer: textContainer)
        Self.made = true
        placeholder.font = .preferredFont(forTextStyle: .body)
        placeholder.adjustsFontForContentSizeCategory = true
        placeholder.textColor = .placeholderText
        placeholder.numberOfLines = 1
        placeholder.translatesAutoresizingMaskIntoConstraints = false
        addSubview(placeholder)
        NSLayoutConstraint.activate([
            placeholder.leadingAnchor.constraint(equalTo: frameLayoutGuide.leadingAnchor),
            placeholder.centerYAnchor.constraint(equalTo: frameLayoutGuide.centerYAnchor),
            placeholder.widthAnchor.constraint(lessThanOrEqualTo: frameLayoutGuide.widthAnchor),
        ])
        pasteDelegate = self
        updatePasteConfiguration()
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (view: PastingTextView, _) in view.marks.draw() }
        registerForTraitChanges([UITraitPreferredContentSizeCategory.self, UITraitLegibilityWeight.self]) { (view: PastingTextView, _) in view.fits = [:] }
        // Typing, a paste, a word being composed, a badge's drawing: all of
        // them go through the storage.
        edits = NotificationCenter.default.addObserver(forName: NSTextStorage.didProcessEditingNotification, object: textStorage, queue: nil) { [weak self] _ in
            MainActor.assumeIsolated { self?.fits = [:] }
        }
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    deinit { edits.map(NotificationCenter.default.removeObserver) }

    override var font: UIFont? { didSet { fits = [:] } }

    /// The height all of the text needs at this width.
    func fit(width: CGFloat) -> CGFloat {
        if let known = fits[width] { return known }
        let height = sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height
        fits[width] = height
        return height
    }

    func updatePlaceholder() {
        placeholder.isHidden = !text.isEmpty || (placeholder.text?.isEmpty ?? true)
    }

    private func updatePasteConfiguration() {
        pasteConfiguration = ClipboardImagePaste.pasteConfiguration(acceptingImages: acceptsImages)
    }

    private func deliverPastedImages(_ payloads: [PastedImage]) {
        guard !payloads.isEmpty else { return }
        onPastePayloads?(payloads)
    }

    /// Scrolls exactly when the text is taller than the field as laid out.
    /// Deciding from the line cap left the field unscrollable whenever it was
    /// given less room than that: what was below its edge could not be
    /// reached, and only the start of a long message showed.
    override func layoutSubviews() {
        super.layoutSubviews()
        guard bounds.width > 0 else { return }
        defer { marks.draw() }
        let needed = fit(width: bounds.width)
        let scrolls = needed > bounds.height + 0.5
        guard isScrollEnabled != scrolls else { return }
        isScrollEnabled = scrolls
        if scrolls {
            // Where the cursor is stays in view as the field starts scrolling.
            if isFirstResponder { scrollRangeToVisible(selectedRange) }
        } else {
            contentOffset = .zero
        }
    }

    override var text: String! {
        didSet { updatePlaceholder() }
    }

    override func caretRect(for position: UITextPosition) -> CGRect {
        marks.caret(super.caretRect(for: position), at: position)
    }

    override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
        // `pasteboardHasImages` inspects only `hasImages` and `types`, so iOS
        // shows no paste permission notice.
        if action == #selector(paste(_:)), acceptsImages, ClipboardImagePaste.pasteboardHasImages(pasteboard) {
            return true
        }
        return super.canPerformAction(action, withSender: sender)
    }

    override func paste(_ sender: Any?) {
        if acceptsImages, ClipboardImagePaste.pasteboardHasImages(pasteboard) {
            let payloads = ClipboardImagePaste.extractImages(from: pasteboard)
            if !payloads.isEmpty {
                // A copied image often carries its file name or URL as text too;
                // the image is what was meant.
                deliverPastedImages(payloads)
                return
            }
        }
        super.paste(sender)
    }

    override func canPaste(_ itemProviders: [NSItemProvider]) -> Bool {
        if acceptsImages, itemProviders.contains(where: ClipboardImagePaste.hasImage) {
            return true
        }
        return super.canPaste(itemProviders)
    }

    override func paste(itemProviders: [NSItemProvider]) {
        if acceptsImages {
            let imageProviders = itemProviders.filter(ClipboardImagePaste.hasImage)
            if !imageProviders.isEmpty {
                ClipboardImagePaste.loadImages(from: imageProviders) { [weak self] payloads in
                    self?.deliverPastedImages(payloads)
                }
                return
            }
        }
        super.paste(itemProviders: itemProviders)
    }

    func textPasteConfigurationSupporting(
        _ textPasteConfigurationSupporting: any UITextPasteConfigurationSupporting,
        transform item: any UITextPasteItem
    ) {
        guard acceptsImages, ClipboardImagePaste.hasImage(item.itemProvider) else {
            item.setDefaultResult()
            return
        }
        item.setNoResult()
        ClipboardImagePaste.loadImages(from: [item.itemProvider]) { [weak self] payloads in
            self?.deliverPastedImages(payloads)
        }
    }
}
