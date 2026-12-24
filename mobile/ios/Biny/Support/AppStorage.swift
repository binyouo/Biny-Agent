import Combine
import os
import SwiftUI

/// `@AppStorage`, waking a view only when the value under its own key changes.
///
/// SwiftUI's builds every view holding one again after any write to
/// UserDefaults, whatever the key: a draft kept while typing, a page
/// remembered, a chat marked read. The chat list holds fourteen and herdr's
/// twenty-one, so each such write built both again (PM-376, 390, 393, 468).
/// This one has the same name and the same inits, so it is the one the app's
/// views get. Reads come from memory.
@propertyWrapper
@MainActor
struct AppStorage<Value>: DynamicProperty {
    @ObservedObject private var cell: StoredCell<Value>

    var wrappedValue: Value {
        get { cell.value }
        nonmutating set { cell.value = newValue }
    }

    var projectedValue: Binding<Value> { $cell.value }

    fileprivate init(_ key: String, _ fallback: Value, _ kind: @autoclosure () -> StoredKind<Value>) {
        cell = StoredCells.cell(key, fallback, kind)
    }
}

extension AppStorage {
    init(wrappedValue: Value, _ key: String) where Value == Bool {
        self.init(key, wrappedValue, StoredKind { $0.object(forKey: $1) == nil ? nil : $0.bool(forKey: $1) } pack: { $0 })
    }
    init(wrappedValue: Value, _ key: String) where Value == Int {
        self.init(key, wrappedValue, StoredKind { $0.object(forKey: $1) == nil ? nil : $0.integer(forKey: $1) } pack: { $0 })
    }
    init(wrappedValue: Value, _ key: String) where Value == Double {
        self.init(key, wrappedValue, StoredKind { $0.object(forKey: $1) == nil ? nil : $0.double(forKey: $1) } pack: { $0 })
    }
    init(wrappedValue: Value, _ key: String) where Value == String {
        self.init(key, wrappedValue, StoredKind { $0.string(forKey: $1) } pack: { $0 })
    }
    init(wrappedValue: Value, _ key: String) where Value: RawRepresentable, Value.RawValue == String {
        self.init(key, wrappedValue, StoredKind { $0.string(forKey: $1).flatMap(Value.init(rawValue:)) } pack: { $0.rawValue })
    }
    init(_ key: String) where Value == String? {
        self.init(key, nil, StoredKind { .some($0.string(forKey: $1)) } pack: { $0 })
    }
    init<R: RawRepresentable>(_ key: String) where Value == R?, R.RawValue == String {
        self.init(key, nil, StoredKind { .some($0.string(forKey: $1).flatMap(R.init(rawValue:))) } pack: { $0?.rawValue })
    }
}

/// How one kind of value is read from UserDefaults (nil: nothing usable is
/// stored) and what is written there for it (nil: the key is removed).
struct StoredKind<Value> {
    let read: (UserDefaults, String) -> Value?
    let pack: (Value) -> Any?
}

@MainActor
private protocol Refreshable: AnyObject {
    func refresh()
}

/// The value under one key, shared by every view that asks for it.
@MainActor
final class StoredCell<Value>: ObservableObject, Refreshable {
    private let key: String
    private let fallback: Value
    private let kind: StoredKind<Value>
    private var held: Value

    fileprivate init(_ key: String, _ fallback: Value, _ kind: StoredKind<Value>) {
        (self.key, self.fallback, self.kind) = (key, fallback, kind)
        held = kind.read(.standard, key) ?? fallback
    }

    var value: Value {
        get { held }
        set {
            take(newValue)
            // A key not stored yet is written even with its fallback: "never
            // chosen" and "chosen, and the same" are told apart elsewhere.
            let raw = kind.pack(newValue), stored = UserDefaults.standard.object(forKey: key)
            if !Self.same(raw, stored) { UserDefaults.standard.set(raw, forKey: key) }
        }
    }

    fileprivate func refresh() { take(kind.read(.standard, key) ?? fallback) }

    private func take(_ new: Value) {
        guard !Self.same(kind.pack(new), kind.pack(held)) else { return }
        objectWillChange.send()
        held = new
    }

    private static func same(_ a: Any?, _ b: Any?) -> Bool {
        switch (a, b) {
        case (nil, nil): true
        case let (a?, b?): (a as AnyObject).isEqual(b)
        default: false
        }
    }
}

@MainActor
enum StoredCells {
    private struct ID: Hashable {
        let key: String
        let type: ObjectIdentifier
    }

    private static var cells: [ID: [any Refreshable]] = [:]

    fileprivate static func cell<Value>(_ key: String, _ fallback: Value, _ kind: () -> StoredKind<Value>) -> StoredCell<Value> {
        let id = ID(key: key, type: ObjectIdentifier(Value.self))
        // Two views may give one key different fallbacks: a cell for each.
        for case let hit as StoredCell<Value> in cells[id] ?? [] where hit.falls(to: fallback) { return hit }
        StoredWrites.watch()
        let new = StoredCell(key, fallback, kind())
        cells[id, default: []].append(new)
        return new
    }

    fileprivate static func refresh() {
        for list in cells.values { for cell in list { cell.refresh() } }
    }
}

/// The one place that hears of writes to UserDefaults.
enum StoredWrites {
    /// Set while a write made off the main thread waits to be looked at.
    private static let waiting = OSAllocatedUnfairLock(initialState: false)
    private static let watching: Void = {
        // Told on the thread that wrote, before `set` returns: a value written
        // straight to UserDefaults on the main thread is here for the next line.
        NotificationCenter.default.addObserver(forName: UserDefaults.didChangeNotification, object: nil, queue: nil) { _ in
            if Thread.isMainThread {
                MainActor.assumeIsolated { refresh() }
            } else if !waiting.withLock({ was in defer { was = true }; return was }) {
                DispatchQueue.main.async {
                    waiting.withLock { $0 = false }
                    refresh()
                }
            }
        }
    }()

    static func watch() { _ = watching }

    @MainActor private static func refresh() {
        StoredCells.refresh()
        Stored.refresh()
    }
}

private extension StoredCell {
    func falls(to other: Value) -> Bool { Self.same(kind.pack(fallback), kind.pack(other)) }
}
