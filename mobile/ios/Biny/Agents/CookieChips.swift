import SwiftUI
import UIKit

/// Chocolate Chips: pick the hard dark chips out of a cookie, gently, or
/// the chip snaps; melt what you saved over hot water and pour it into a
/// mould. The game is one page with its photographs
/// (`AgentGames/cookie/`, shared with Android), drawn in a web view; the
/// sheet's header shows its score and the app keeps its save.
struct CookieChips: View {
    /// The header's line under the title, from the page.
    @Binding var score: String
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        GamePage(game: .cookie, score: $score, dark: scheme == .dark)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Theme.Text.primary.opacity(0.04))
    }
}
