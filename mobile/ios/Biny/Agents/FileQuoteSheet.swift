// Picking a passage of a file in an agent's folder for the agent's
// composer (AgentFileQuote): the file as it is on disk, so the lines a
// selection covers are the file's own. The menu over a selection opens
// with Quote and Add as Reference, then the system's own (Copy, Translate,
// Look Up…), as the desktop's dock opens its popup with them.

import SwiftUI
import UIKit

struct FileQuoteSheet: View {
    let text: String
    let path: String
    let onPick: (AgentFileQuote) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var selection = NSRange(location: 0, length: 0)

    private var picked: String {
        guard selection.length > 0, NSMaxRange(selection) <= (text as NSString).length else { return "" }
        return (text as NSString).substring(with: selection).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var body: some View {
        NavigationStack {
            FileSelectableText(text: text, selection: $selection) { kind in pick(kind) }
                .background(Theme.Surface.background)
                .navigationTitle((path as NSString).lastPathComponent)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Done") { dismiss() }
                    }
                    ToolbarItemGroup(placement: .bottomBar) {
                        if picked.isEmpty {
                            Text("Select a passage").foregroundStyle(.secondary)
                        } else {
                            Button { pick(.reference) } label: {
                                HStack(spacing: 6) { Image(systemName: "paperclip"); Text("Add as Reference") }
                            }
                            .accessibilityIdentifier("fileQuote.reference")
                            Spacer()
                            Button { pick(.quote) } label: {
                                HStack(spacing: 6) { Image(systemName: "text.quote"); Text("Quote") }
                                    .fontWeight(.semibold)
                            }
                            .accessibilityIdentifier("fileQuote.quote")
                        }
                    }
                }
        }
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
    }

    private func pick(_ kind: AgentFileQuote.Kind) {
        let passage = picked
        guard !passage.isEmpty else { return }
        let lines = AgentFileQuote.lines(of: selection, in: text)
        Haptics.selection()
        dismiss()
        onPick(AgentFileQuote(kind: kind, path: path, start: lines.start, end: lines.end, text: passage))
    }
}

/// The file read-only in a text view, in the code face, selectable.
private struct FileSelectableText: UIViewRepresentable {
    let text: String
    @Binding var selection: NSRange
    let onPick: (AgentFileQuote.Kind) -> Void

    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.isEditable = false
        view.isSelectable = true
        view.backgroundColor = .clear
        let body = UIFont.preferredFont(forTextStyle: .callout)
        view.font = UIFont.monospacedSystemFont(ofSize: body.pointSize, weight: .regular)
        view.adjustsFontForContentSizeCategory = true
        view.textColor = .label
        view.textContainerInset = UIEdgeInsets(top: 12, left: 16, bottom: 32, right: 16)
        view.textContainer.lineFragmentPadding = 0
        view.alwaysBounceVertical = true
        view.accessibilityIdentifier = "fileQuote.text"
        view.delegate = context.coordinator
        #if DEBUG
        // A passage selected for a simulator run, as a reader would hold
        // it: BINY_DEV_FILE_QUOTE_SELECT (the UI test's selection).
        if let pick = ProcessInfo.processInfo.environment["BINY_DEV_FILE_QUOTE_SELECT"], !pick.isEmpty {
            let coordinator = context.coordinator
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) {
                let r = (view.text as NSString).range(of: pick)
                guard r.location != NSNotFound else { return }
                view.becomeFirstResponder()
                view.selectedRange = r
                coordinator.textViewDidChangeSelection(view)
            }
        }
        #endif
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        context.coordinator.parent = self
        guard context.coordinator.shown != text else { return }
        context.coordinator.shown = text
        view.text = text
    }

    func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

    final class Coordinator: NSObject, UITextViewDelegate {
        var parent: FileSelectableText
        var shown: String?
        init(parent: FileSelectableText) { self.parent = parent }

        func textViewDidChangeSelection(_ view: UITextView) {
            let r = view.selectedRange
            if r != parent.selection { parent.selection = r }
        }

        func textView(_ view: UITextView, editMenuForTextIn range: NSRange, suggestedActions: [UIMenuElement]) -> UIMenu? {
            guard range.length > 0 else { return nil }
            let quote = UIAction(title: String(localized: "Quote"), image: UIImage(systemName: "text.quote")) { [weak self] _ in
                self?.parent.selection = view.selectedRange
                self?.parent.onPick(.quote)
            }
            let reference = UIAction(title: String(localized: "Add as Reference"), image: UIImage(systemName: "paperclip")) { [weak self] _ in
                self?.parent.selection = view.selectedRange
                self?.parent.onPick(.reference)
            }
            return UIMenu(children: [quote, reference] + suggestedActions)
        }
    }
}
