import SwiftUI

/// Catch the Cat: a cat sits in the middle of a board of points; put a stone
/// on one each turn and it takes a step along its shortest way to the edge.
/// Fence it in and it curls up; let it reach the edge and it's gone. The
/// idea is Chat Noir's, credited on the page; the board, the cat and the
/// code are our own. One page (`AgentGames/cat/`, shared with Android) in
/// a web view; the header shows how many were caught and the app keeps the
/// board under way (X: @iamforu_).
struct CatTrap: View {
    /// The header's line under the title, from the page.
    @Binding var score: String
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        GamePage(game: .cat, score: $score, dark: scheme == .dark)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Theme.Text.primary.opacity(0.04))
    }
}
