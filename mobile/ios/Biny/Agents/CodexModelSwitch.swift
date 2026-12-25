import Foundation

/// Codex takes `/model <id>` and `/model <id> --reasoning=<level>` as they
/// are sent, so the chat stays where it is; bare `/model` opens its picker
/// on the terminal. Its answer is written on its screen and never into the
/// session, so the chat reads it there: a model it refused would otherwise
/// look switched (X: @Tomyu_2034).
enum CodexModelSwitch {
    enum Answer: Equatable {
        case changed(String)
        case refused(String)
    }

    /// The command that switches at once, with what to switch to.
    static func isSwitch(_ message: String) -> Bool {
        message.drop { $0.isWhitespace }.firstMatch(of: /^\/model\s+\S/) != nil
    }

    /// Codex's answers on its screen, oldest first; one that wraps is one line.
    static func answers(on screen: String) -> [Answer] {
        var notes: [String] = []
        var open = false
        for raw in screen.split(separator: "\n", omittingEmptySubsequences: false) {
            let line = raw.trimmingCharacters(in: .whitespaces)
            if line.hasPrefix("• ") || line.hasPrefix("■ ") {
                notes.append(line)
                open = true
            } else if line.isEmpty || line.first.map({ "›>─╭│╰└⚠".contains($0) }) == true {
                open = false
            } else if open {
                notes[notes.count - 1] += " " + line
            }
        }
        return notes.compactMap { note in
            let words = String(note.dropFirst(2))
            if note.hasPrefix("•") { return words.hasPrefix("Model changed to ") ? .changed(words) : nil }
            let ours = ["Model '", "Unexpected argument"].contains(where: words.hasPrefix)
                || ["/model", "easoning"].contains(where: words.contains)
            return ours ? .refused(words) : nil
        }
    }

    /// What Codex answered between two looks at its screen, whose first
    /// lines may have scrolled away by the second; nil: nothing yet.
    static func answer(before: String, after: String) -> Answer? {
        let old = answers(on: before), new = answers(on: after)
        var kept = min(old.count, new.count)
        while kept > 0, old.suffix(kept) != new.prefix(kept) { kept -= 1 }
        return new.dropFirst(kept).last
    }

    /// Codex's words when it refused the command that `before` was read
    /// ahead of; nil when it switched, or said nothing in a while (it may
    /// be drawing something else): nothing is claimed then.
    @MainActor static func refusal(before: String, every: Duration = .milliseconds(400), looks: Int = 6,
                        screen: () async -> String?) async -> String? {
        for _ in 0..<looks {
            try? await Task.sleep(for: every)
            if Task.isCancelled { return nil }
            guard let now = await screen(), let said = answer(before: before, after: now) else { continue }
            if case .refused(let words) = said { return words }
            return nil
        }
        return nil
    }
}
