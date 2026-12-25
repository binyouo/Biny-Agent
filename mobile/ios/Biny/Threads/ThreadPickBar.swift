import SwiftUI

/// The chats list's select mode, at the foot of the list: how many are
/// picked, Favorite (Unfavorite when every one already is), Delete, and Done.
/// The desktop sidebar's Select Mode on a phone (Discord: ɴᴇᴋᴏ).
struct ThreadPickBar: View {
    let count: Int
    let allFavorited: Bool
    let favorite: () -> Void
    let delete: () -> Void
    let done: () -> Void

    var body: some View {
        HStack(spacing: 2) {
            Text("\(count) selected")
                .font(.subheadline)
                .monospacedDigit()
                .foregroundStyle(Theme.Text.secondary)
                .lineLimit(1)
                .contentTransition(.numericText())
                .padding(.trailing, 10)
            icon(allFavorited ? "star.slash" : "star", allFavorited ? "Unfavorite" : "Favorite", tint: Theme.Text.primary, action: favorite)
                .disabled(count == 0)
            icon("trash", "Delete", tint: Theme.Text.destructive, action: delete)
                .disabled(count == 0)
            icon("xmark", "Done", tint: Theme.Text.primary, action: done)
        }
        .padding(.leading, 18)
        .padding(.trailing, 4)
        .frame(height: 48)
        .floatingChrome(Capsule())
        .transition(.floatUp)
    }

    private func icon(_ name: String, _ label: LocalizedStringKey, tint: Color, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: name)
                .font(.body.weight(.medium))
                .foregroundStyle(tint)
                .frame(width: 40, height: 40)
                .contentShape(Rectangle())
        }
        .buttonStyle(.pressable)
        .accessibilityLabel(Text(label))
    }
}
