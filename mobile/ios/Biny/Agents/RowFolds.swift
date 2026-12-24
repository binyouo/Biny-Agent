import SwiftUI

/// Which cards of an agent's conversation the reader opened. A list builds a
/// row again when it scrolls back into view, and a `@State` starts over with
/// it: a tool call opened, scrolled past and come back to was folded again.
@MainActor
final class RowFolds {
    var open: [String: Bool] = [:]
}

extension EnvironmentValues {
    @Entry var rowFolds: RowFolds? = nil
    /// The chat item (or run of steps) a card belongs to.
    @Entry var rowFoldKey: String = ""
}

/// A card's open or folded state, kept in the list's `RowFolds` under its
/// row; anywhere else (a subagent's sheet) it is plain view state.
///
///     @KeptFold("tool") private var open = false
@MainActor
@propertyWrapper
struct KeptFold: DynamicProperty {
    @Environment(\.rowFolds) private var folds
    @Environment(\.rowFoldKey) private var row
    @State private var local: Bool?
    private let name: String
    private let initial: Bool

    init(wrappedValue: Bool, _ name: String) {
        self.name = name
        initial = wrappedValue
    }

    private var slot: String { "\(row)/\(name)" }

    var wrappedValue: Bool {
        get { local ?? folds?.open[slot] ?? initial }
        nonmutating set {
            local = newValue
            folds?.open[slot] = newValue
        }
    }
}
