import UIKit

/// One generator per kind, kept and prepared: a new one each tap had to
/// wake the Taptic Engine first, so the tick came a beat after the finger
/// (postmortem/374).
enum Haptics {
    @MainActor private static let selectionGen = UISelectionFeedbackGenerator()
    @MainActor private static var impactGens: [UIImpactFeedbackGenerator.FeedbackStyle: UIImpactFeedbackGenerator] = [:]
    @MainActor private static let notifyGen = UINotificationFeedbackGenerator()

    @MainActor static func selection() {
        selectionGen.selectionChanged()
        selectionGen.prepare()
    }

    @MainActor static func impact(_ style: UIImpactFeedbackGenerator.FeedbackStyle = .medium) {
        let gen = impactGens[style] ?? {
            let g = UIImpactFeedbackGenerator(style: style)
            impactGens[style] = g
            return g
        }()
        gen.impactOccurred()
        gen.prepare()
    }

    @MainActor static func notify(_ type: UINotificationFeedbackGenerator.FeedbackType) {
        notifyGen.notificationOccurred(type)
        notifyGen.prepare()
    }
}
