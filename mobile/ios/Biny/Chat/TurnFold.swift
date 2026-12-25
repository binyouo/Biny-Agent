// One tap folds or opens every activity segment of a turn — its tool calls
// and its thinking, in every reply to a user message up to the next one
// (Discord: lxcontract). The thread keeps each segment's fold (the reader's
// choice, nil until one is made), so the user message's button can set them
// all; each segment's own header still toggles just itself. The button sits
// under the user message, so the segments it folds are all below it and it
// stays where it was tapped.

import SwiftUI

enum TurnFold {
    struct Segment: Equatable {
        let id: String
        /// A call waits on the reader's OK: the segment stays open.
        let waitsOnApproval: Bool
        /// Its tool calls and thinking blocks.
        var units: Int = 1
        /// The turn still streams: the segment shows open until folded.
        var openByDefault: Bool = false
    }

    struct Control {
        /// Something of the turn shows open: the tap folds it all.
        let anyOpen: Bool
        let toggle: () -> Void
    }

    /// A segment's fold key: the reply's id and its group's.
    static func key(_ message: String, _ group: String) -> String { message + "/" + group }

    /// Any tool call or thinking block, a lone one included: a turn that
    /// did something without the button read as a bug (Discord: lxcontract).
    /// A reply of text alone has nothing to fold.
    static func shows(_ segments: [Segment]) -> Bool {
        segments.contains { $0.units > 0 }
    }

    /// What ActivitySegment shows: the reader's choice, else its default
    /// (open while the turn streams), always open while it waits on approval.
    static func isOpen(_ s: Segment, choices: [String: Bool], defaultOpen: Bool) -> Bool {
        s.waitsOnApproval || (choices[s.id] ?? (defaultOpen || s.openByDefault))
    }

    /// A segment held open by an approval can't fold, so it doesn't count:
    /// otherwise the button would read "Collapse all" for good.
    static func anyOpen(_ segments: [Segment], choices: [String: Bool], defaultOpen: Bool) -> Bool {
        segments.contains { !$0.waitsOnApproval && isOpen($0, choices: choices, defaultOpen: defaultOpen) }
    }

    /// The tap: anything open folds every segment, else every one opens.
    static func toggled(_ segments: [Segment], choices: [String: Bool], defaultOpen: Bool) -> [String: Bool] {
        let open = !anyOpen(segments, choices: choices, defaultOpen: defaultOpen)
        var out = choices
        for s in segments { out[s.id] = open }
        return out
    }
}

/// The fold-all / open-all button: two chevrons that point together to
/// fold, apart to open.
struct TurnFoldButton: View {
    let control: TurnFold.Control

    var body: some View {
        Button {
            Haptics.selection()
            control.toggle()
        } label: {
            // The chevrons and their words: the bare chevrons went unnoticed.
            HStack(spacing: 4) {
                VStack(spacing: -1.5) {
                    Image(systemName: control.anyOpen ? "chevron.down" : "chevron.up")
                    Image(systemName: control.anyOpen ? "chevron.up" : "chevron.down")
                }
                .font(.system(size: 8.5, weight: .semibold))
                Text(control.anyOpen ? "Collapse all" : "Expand all")
                    .font(.caption)
            }
            .foregroundStyle(.secondary)
            .padding(.horizontal, 6)
            .frame(minHeight: 32)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}
