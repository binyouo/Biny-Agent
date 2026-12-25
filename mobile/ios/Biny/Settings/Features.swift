// Settings → Features to Show: the computer's Settings → General →
// Features to show (desktop features_shown.go), for what the phone has of
// them. The unchecked ones are the computer's general.hiddenFeatures; an
// unchecked one only loses its button here (X: @Ecc1esia_).

import SwiftUI

/// A feature the phone can leave out, by its id on the desktop.
enum Feature: String, CaseIterable, Identifiable {
    case bots, boards, legion
    case goals, scheduledSend, promptOptimize
    case git, terminal, browser, outputs, simulator

    var id: String { rawValue }

    static var groups: [(title: LocalizedStringKey, items: [Feature])] {
        [
            ("Lists", [.bots, .boards, .legion]),
            ("Chat", [.goals, .scheduledSend, .promptOptimize]),
            ("Tools", [.git, .terminal, .browser, .outputs, .simulator]),
        ]
    }

    var label: String {
        switch self {
        case .bots: String(localized: "Bots & Rooms")
        case .boards: String(localized: "Boards")
        case .legion: String(localized: "legion.home.title", defaultValue: "Legion")
        case .goals: String(localized: "Goals & Loops")
        case .scheduledSend: String(localized: "Schedule a Send")
        case .promptOptimize: String(localized: "Optimize prompt")
        case .git: String(localized: "Changes & Git")
        case .terminal: String(localized: "Terminal")
        case .browser: String(localized: "Browser")
        case .outputs: String(localized: "Outputs")
        case .simulator: String(localized: "Simulators")
        }
    }

    /// hidden with f shown or not, every other id (a newer Biny's, the
    /// desktop's own) as it was.
    static func setting(_ f: Feature, shown: Bool, in hidden: [String]) -> [String] {
        let rest = hidden.filter { $0 != f.rawValue }
        return shown ? rest : rest + [f.rawValue]
    }

    /// How many of the phone's own are left out.
    static func hiddenCount(_ hidden: [String]) -> Int {
        allCases.filter { hidden.contains($0.rawValue) }.count
    }
}

/// 电脑没有对应接口时要隐藏的操作。同样由 hiddenFeatures 给出，但不是用户能选的功能，不列在这一页。
enum HostAction: String {
    case providers, projectEditing, dedupeReplies
}

extension AppSettings {
    func shows(_ f: Feature) -> Bool { !hiddenFeatures.contains(f.rawValue) }
    func offers(_ a: HostAction) -> Bool { !hiddenFeatures.contains(a.rawValue) }
}

extension BinyAPI {
    func setHiddenFeatures(_ ids: [String]) async throws -> AppSettings {
        let r = try check(await backend.put("/api/settings", json: .object(["general": .object(["hiddenFeatures": .array(ids.map { .string($0) })])])))
        return AppSettings(r.json)
    }
}

struct FeaturesSettings: View {
    @AppEnvironment private var app

    var body: some View {
        Form {
            ForEach(Array(Feature.groups.enumerated()), id: \.offset) { _, group in
                Section(group.title) {
                    ForEach(group.items) { f in
                        Toggle(f.label, isOn: Binding(
                            get: { app.settings.shows(f) },
                            set: { Haptics.selection(); app.setFeature(f, shown: $0) }
                        ))
                        .toggleStyle(.binySwitch)
                        .accessibilityIdentifier("features.\(f.rawValue)")
                    }
                }
            }
        }
        .navigationTitle("Features to Show")
        .navigationBarTitleDisplayMode(.inline)
    }
}
