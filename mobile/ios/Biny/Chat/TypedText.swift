import SwiftUI

/// Keeps what is typed into a UIKit field when SwiftUI is behind.
///
/// A key changes the field at once, and its binding takes effect in a later
/// update. On a busy main thread an update can still bring the text from
/// before the key: written back, it took out the letters just typed, put the
/// caret at the end and threw a composition away (postmortem/421). So while
/// something typed is on its way, a different text in an update is not
/// written. Once the update is over the binding itself says who wrote last:
/// the field, or something else, such as a send that cleared it.
@MainActor
final class TypedText {
    /// What was typed last, until an update brings it.
    private var typed: String?
    /// The binding took it. One written to while an update runs doesn't.
    private var taken = true
    private var settling = false

    private let binding: () -> Binding<String>?
    private let shown: () -> String?
    /// Puts another text in the field. The second value: it was written
    /// after what was typed, so it holds over a composition too.
    private let write: (String, Bool) -> Void

    init(binding: @escaping () -> Binding<String>?, shown: @escaping () -> String?, write: @escaping (String, Bool) -> Void) {
        self.binding = binding
        self.shown = shown
        self.write = write
    }

    /// The field holds `text` after a key.
    func type(_ text: String) {
        guard let bound = binding() else { return }
        typed = text
        if bound.wrappedValue != text { bound.wrappedValue = text }
        taken = bound.wrappedValue == text
        if !taken { settleAfterUpdate() }
    }

    /// An update brings `text`.
    func update(_ text: String) {
        if text == shown() {
            typed = nil
        } else if typed == nil {
            write(text, false)
        } else {
            settleAfterUpdate()
        }
    }

    private func settleAfterUpdate() {
        guard !settling else { return }
        settling = true
        DispatchQueue.main.async { [self] in
            settling = false
            settle()
        }
    }

    private func settle() {
        guard let typed, let bound = binding(), let now = shown() else { return }
        guard bound.wrappedValue != now else { return }
        if !taken {
            // Once more, with no update running.
            taken = true
            self.typed = now
            bound.wrappedValue = now
        } else if bound.wrappedValue != typed {
            self.typed = nil
            write(bound.wrappedValue, true)
        }
    }
}
