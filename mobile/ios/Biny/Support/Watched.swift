import os
import SwiftUI

/// Lets a `body` follow something that isn't a view's own state, by name: a
/// view that read `name` is built again when `name` is told to have changed,
/// and no other view is.
///
/// Rows and terminals used to pick up such values by luck: any write to
/// UserDefaults built every view with an `@AppStorage` again (PM-468).
final class Watched: Observable, Sendable {
    private static let shared = Watched()
    private let registrar = ObservationRegistrar()
    /// Only names the key path; the value is never used.
    private subscript(name: String) -> Bool { false }

    static func read(_ name: String) {
        shared.registrar.access(shared, keyPath: \.[name])
    }

    static func changed(_ name: String) {
        shared.registrar.withMutation(of: shared, keyPath: \.[name]) {}
    }
}

/// A string kept in UserDefaults and read through a static (the terminal's
/// font, the personal chat's id): read in a `body`, that view follows it.
enum Stored {
    /// What each key last held, to tell which of them a write changed.
    private static let seen = OSAllocatedUnfairLock(initialState: [String: String?]())

    static func string(_ key: String) -> String? {
        StoredWrites.watch()
        Watched.read("defaults." + key)
        let now = UserDefaults.standard.string(forKey: key)
        seen.withLock { if $0[key] == nil { $0[key] = .some(now) } }
        return now
    }

    static func refresh() {
        let changed = seen.withLock { seen in
            seen.compactMap { key, was -> String? in
                let now = UserDefaults.standard.string(forKey: key)
                guard now != was else { return nil }
                seen[key] = .some(now)
                return key
            }
        }
        for key in changed { Watched.changed("defaults." + key) }
    }
}

/// Which chats hold an unsent message, for the pen on their rows. Told a
/// moment after the typing pauses, so the first letter doesn't pay for it.
@MainActor
enum DraftPens {
    private static var changed: Set<String> = []
    private static var telling: Task<Void, Never>?

    nonisolated static func read(_ id: String) { Watched.read("draft." + id) }

    nonisolated static func change(_ id: String) {
        Task { @MainActor in
            changed.insert(id)
            telling?.cancel()
            telling = Task {
                try? await Task.sleep(for: .milliseconds(350))
                guard !Task.isCancelled else { return }
                let ids = changed
                changed = []
                for id in ids { Watched.changed("draft." + id) }
            }
        }
    }
}
