// Settings → Appearance → App Icon (Discord: Alex): switch Biny's home-screen
// icon between Default (adaptive), Violet, and Dark, and keep in-app icon surfaces (SideSwitch, PairingView) in
// step with the active choice.

import Observation
import SwiftUI
import UIKit

enum AppIconChoice: String, CaseIterable, Identifiable, Sendable {
    case `default` = "default"
    case alt1 = "alt1"
    case dark = "dark"

    var id: String { rawValue }

    /// The `CFBundleAlternateIcons` entry name passed to
    /// `UIApplication.setAlternateIconName(_:)`, or `nil` for the primary icon.
    var alternateIconName: String? {
        switch self {
        case .default: nil
        case .alt1: "AppIconAlt1"
        case .dark: "AppIconDark"
        }
    }

    /// The `Assets.xcassets` image set shown in Settings previews, SideSwitch,
    /// and PairingView (`.appiconset` assets aren't loadable via `Image(_:)`).
    var displayAssetName: String {
        switch self {
        case .default: "AppIcon-Display"
        case .alt1: "AppIconAlt1-Display"
        case .dark: "AppIconDark-Display"
        }
    }

    var title: String {
        switch self {
        case .default: String(localized: "Default")
        case .alt1: String(localized: "Violet")
        case .dark: String(localized: "Dark")
        }
    }

    var subtitle: String {
        switch self {
        case .default: String(localized: "Adapts to light, dark, and tinted home screens")
        case .alt1: String(localized: "Portrait on a violet tile")
        case .dark: String(localized: "Portrait on a dark tile")
        }
    }

    var accessibilityIdentifier: String { "settings.appIcon.\(rawValue)" }

    static func from(alternateIconName: String?) -> AppIconChoice {
        guard let name = alternateIconName else { return .default }
        return allCases.first { $0.alternateIconName == name } ?? .default
    }
}

@MainActor
protocol AppIconBackend: AnyObject {
    var supportsAlternateIcons: Bool { get }
    var alternateIconName: String? { get }
    func setAlternateIconName(_ name: String?) async throws
}

@MainActor
final class UIApplicationAppIconBackend: AppIconBackend {
    var supportsAlternateIcons: Bool { UIApplication.shared.supportsAlternateIcons }
    var alternateIconName: String? { UIApplication.shared.alternateIconName }

    func setAlternateIconName(_ name: String?) async throws {
        try await UIApplication.shared.setAlternateIconName(name)
    }
}

@MainActor
@Observable
final class AppIconStore {
    static let shared = AppIconStore()

    @ObservationIgnored private let backend: AppIconBackend
    private(set) var current: AppIconChoice
    private(set) var applying: AppIconChoice?
    var lastError: String?

    var supportsAlternateIcons: Bool { backend.supportsAlternateIcons }

    init(backend: AppIconBackend = UIApplicationAppIconBackend()) {
        self.backend = backend
        self.current = .from(alternateIconName: backend.alternateIconName)
    }

    func refresh() {
        let actual = AppIconChoice.from(alternateIconName: backend.alternateIconName)
        if current != actual {
            current = actual
        }
    }

    @discardableResult
    func select(_ choice: AppIconChoice) async -> Bool {
        guard applying == nil else { return false }
        if choice == current { return true }
        guard backend.supportsAlternateIcons else {
            lastError = String(localized: "This device doesn't support custom app icons.")
            return false
        }
        applying = choice
        lastError = nil
        defer { applying = nil }
        do {
            try await backend.setAlternateIconName(choice.alternateIconName)
            current = choice
            return true
        } catch {
            refresh()
            lastError = error.localizedDescription
            return false
        }
    }
}

/// A crisp rounded-square preview of an app icon choice, with a hairline border
/// so white-background icons remain distinct on light grouped cells.
/// Always shows `.default` in its light-tile form so Default and Dark remain
/// visually distinct when the app is in Dark Mode.
struct AppIconThumbnail: View {
    let choice: AppIconChoice
    let size: CGFloat

    private var cornerRadius: CGFloat { size * 0.225 }

    @ViewBuilder
    private var iconImage: some View {
        if choice == .default,
           let light = UIImage(named: choice.displayAssetName, in: .main, compatibleWith: UITraitCollection(userInterfaceStyle: .light)) {
            Image(uiImage: light)
                .resizable()
                .scaledToFill()
        } else {
            Image(choice.displayAssetName)
                .resizable()
                .scaledToFill()
        }
    }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        iconImage
            .frame(width: size, height: size)
            .clipShape(shape)
            .overlay(shape.strokeBorder(Theme.Surface.separator, lineWidth: 0.5))
    }
}

/// Settings → Appearance → App Icon.
struct AppIconPicker: View {
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        let store = AppIconStore.shared
        List {
            Section {
                ForEach(AppIconChoice.allCases) { choice in
                    Button {
                        Haptics.selection()
                        Task { await store.select(choice) }
                    } label: {
                        HStack(spacing: SettingsGrid.rowGapX) {
                            AppIconThumbnail(choice: choice, size: 56)
                            VStack(alignment: .leading, spacing: SettingsGrid.subtitleGapY) {
                                Text(choice.title)
                                    .font(.body)
                                    .foregroundStyle(Theme.Text.primary)
                                Text(choice.subtitle)
                                    .font(.caption)
                                    .foregroundStyle(Theme.Text.secondary)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                            Spacer(minLength: SettingsGrid.trailingMinX)
                            if store.applying == choice {
                                ProgressView()
                                    .controlSize(.small)
                            } else {
                                Image(systemName: "checkmark")
                                    .font(.body.weight(.semibold))
                                    .foregroundStyle(Theme.accent)
                                    .opacity(store.current == choice ? 1 : 0)
                            }
                        }
                        .padding(.vertical, 2)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(store.applying != nil || (!store.supportsAlternateIcons && choice != store.current))
                    .accessibilityIdentifier(choice.accessibilityIdentifier)
                    .accessibilityAddTraits(store.current == choice ? .isSelected : [])
                }
            } footer: {
                if !store.supportsAlternateIcons {
                    Text("This device doesn't support custom app icons.")
                } else {
                    Text("Changes Biny's icon on your Home Screen and in the app.")
                }
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .background(Theme.Surface.grouped)
        .listRowBackground(Theme.Surface.cell)
        .navigationTitle("App Icon")
        .navigationBarTitleDisplayMode(.inline)
        .onAppear { store.refresh() }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { store.refresh() }
        }
        .alert(
            "Couldn't change app icon",
            isPresented: Binding(
                get: { store.lastError != nil },
                set: { if !$0 { store.lastError = nil } }
            )
        ) {
            Button("OK", role: .cancel) { store.lastError = nil }
        } message: {
            Text(store.lastError ?? "")
        }
    }
}
