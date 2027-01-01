import SwiftUI

/// A phone's search field over the list, shown by pulling the list down
/// past its top.
struct SidebarSearchField: View {
    @Binding var query: String
    var focused: FocusState<Bool>.Binding
    var identifier: String
    let cancel: () -> Void

    var body: some View {
        HStack(spacing: 8) {
            HStack(spacing: 6) {
                Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                TextField("Search", text: $query)
                    .focused(focused)
                    .submitLabel(.search)
                    .autocorrectionDisabled()
                    .textInputAutocapitalization(.never)
                    .onSubmit { focused.wrappedValue = false }
                    .accessibilityIdentifier(identifier)
                if !query.isEmpty {
                    Button {
                        query = ""
                    } label: {
                        Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Clear Search")
                }
            }
            .padding(.horizontal, 10)
            .frame(height: 36)
            .background(Color(.tertiarySystemFill), in: Capsule())
            .contentShape(Capsule())
            .onTapGesture { focused.wrappedValue = true }
            if focused.wrappedValue || !query.isEmpty {
                Button("Cancel", action: cancel)
                    .transition(.opacity)
            }
        }
        .animation(Motion.snappy, value: focused.wrappedValue)
    }
}

extension ThreadsLayout {
    var symbol: String {
        switch self {
        case .recents: "clock"
        case .projects: "folder"
        case .gtd: "checklist"
        }
    }
}
