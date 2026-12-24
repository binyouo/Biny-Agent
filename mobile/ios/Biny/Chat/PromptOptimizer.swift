import Foundation
import Observation

/// Manages in-flight prompt optimization, click-again cancellation, error
/// reporting, and 1-click Undo back to the exact pre-optimization draft
/// (including Biny inline `@reference` tokens).
@MainActor
@Observable
final class PromptOptimizer {
    private(set) var isOptimizing = false
    private(set) var undoOriginal: String?
    private(set) var undoOptimized: String?
    private(set) var undoTokens: [ComposerReferenceToken] = []
    var errorMessage: String?

    var canUndo: Bool { !isOptimizing && undoOriginal != nil }

    private var generation = 0
    private var task: Task<Void, Never>?

    /// Clears undo state once the user manually edits or clears the optimized draft.
    func syncDraft(_ currentText: String) {
        if let expected = undoOptimized, currentText != expected {
            clearUndo()
        }
    }

    func clearUndo() {
        undoOriginal = nil
        undoOptimized = nil
        undoTokens = []
    }

    /// Cancels any in-flight optimization request cleanly.
    func cancel(clearUndo: Bool = false) {
        task?.cancel()
        task = nil
        if isOptimizing {
            generation &+= 1
            isOptimizing = false
        }
        if clearUndo {
            self.clearUndo()
        }
    }

    /// Pops the saved pre-optimization draft & reference tokens for 1-click Undo.
    func popUndo() -> (text: String, tokens: [ComposerReferenceToken])? {
        guard let original = undoOriginal else { return nil }
        let savedTokens = undoTokens
        clearUndo()
        return (original, savedTokens)
    }

    /// Starts optimization for `draft`, or cancels if a request is already running.
    func toggleOptimize(
        draft: String,
        tokens: [ComposerReferenceToken] = [],
        run: @escaping @Sendable (String) async throws -> BinyAPI.PromptOptimizeResult,
        currentText: @escaping @MainActor () -> String,
        apply: @escaping @MainActor (String, [ComposerReferenceToken]) -> Void,
        onError: (@MainActor (String) -> Void)? = nil
    ) {
        if isOptimizing {
            cancel(clearUndo: false)
            return
        }
        guard !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }

        task?.cancel()
        generation &+= 1
        let gen = generation
        isOptimizing = true
        errorMessage = nil
        clearUndo()

        let original = draft
        let savedTokens = tokens
        let materialized = tokens.isEmpty ? draft : ComposerReferences.materialize(draft, tokens: tokens)

        task = Task { [weak self] in
            do {
                let res = try await run(materialized)
                guard let self, !Task.isCancelled, self.generation == gen else { return }
                self.isOptimizing = false
                self.task = nil

                // Do not clobber text the user manually edited or submitted mid-flight.
                guard currentText() == original else { return }
                let trimmed = res.prompt.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !trimmed.isEmpty else { return }

                let (plain, nextTokens) = Self.restoreReferences(from: res.prompt, previous: savedTokens)
                self.undoOriginal = original
                self.undoOptimized = plain
                self.undoTokens = savedTokens
                apply(plain, nextTokens)
            } catch is CancellationError {
                guard let self, self.generation == gen else { return }
                self.isOptimizing = false
                self.task = nil
            } catch {
                guard let self, !Task.isCancelled, self.generation == gen else { return }
                self.isOptimizing = false
                self.task = nil
                let msg = error.localizedDescription.trimmingCharacters(in: .whitespacesAndNewlines)
                let shown = msg.isEmpty ? String(localized: "Failed to optimize prompt") : msg
                self.errorMessage = shown
                onError?(shown)
            }
        }
    }

    /// Unmaterializes inline `@[label](biny://...)` references back into composer
    /// chips while keeping `kind` metadata from pre-optimization tokens.
    static func restoreReferences(
        from optimized: String,
        previous: [ComposerReferenceToken]
    ) -> (text: String, tokens: [ComposerReferenceToken]) {
        let unmat = ComposerReferences.unmaterialize(optimized)
        let byURI = Dictionary(uniqueKeysWithValues: previous.map { ($0.uri, $0) })
        var merged: [ComposerReferenceToken] = unmat.tokens.map { tok in
            if let prev = byURI[tok.uri] {
                return ComposerReferenceToken(label: tok.label, uri: tok.uri, kind: prev.kind)
            }
            return tok
        }
        // Keep any previous token whose @label was preserved in short form.
        for prev in previous {
            if !merged.contains(where: { $0.uri == prev.uri }),
               unmat.text.contains("@" + prev.label) {
                merged.append(prev)
            }
        }
        return (unmat.text, merged)
    }
}
