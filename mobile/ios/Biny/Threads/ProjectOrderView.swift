// Arrange projects for this phone. The list follows the Mac's sidebar
// order until the reader drags something here; from then on the phone
// keeps its own order (the Mac's is left alone) until "Restore Computer Order".

import SwiftUI

struct ProjectOrderView: View {
    @AppEnvironment private var app
    @Environment(\.dismiss) private var dismiss

    /// Projects in the order the list currently shows them.
    private var projects: [Workspace] {
        ThreadGrouping.ordered(app.projectWorkspaces, order: app.projectOrder, id: \.id, name: \.displayName)
    }

    private var followsMac: Bool { app.phoneProjectOrder == nil }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(projects) { ws in
                        HStack(spacing: 12) {
                            Image(systemName: "folder")
                                .font(.system(size: 15))
                                .foregroundStyle(.secondary)
                                .frame(width: 22)
                            Text(ws.displayName)
                                .foregroundStyle(Theme.Text.primary)
                                .lineLimit(1)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        .listRowBackground(Theme.Surface.cell)
                    }
                    .onMove { from, to in
                        var ids = projects.map(\.id)
                        ids.move(fromOffsets: from, toOffset: to)
                        Haptics.selection()
                        withAnimation(Motion.snappy) { app.setPhoneProjectOrder(ids) }
                    }
                } footer: {
                    Text(followsMac
                        ? "Following the order on your computer. Drag to arrange projects for this device only."
                        : "Arranged on this device. Your computer keeps its own order.")
                }
                Section {
                    Button("Restore Computer Order") {
                        Haptics.selection()
                        withAnimation(Motion.snappy) { app.setPhoneProjectOrder(nil) }
                    }
                    .disabled(followsMac)
                    .listRowBackground(Theme.Surface.cell)
                }
            }
            .environment(\.editMode, .constant(.active))
            .scrollContentBackground(.hidden)
            .background(Theme.Surface.grouped)
            .navigationTitle("Projects")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
        }
        .presentationDetents([.medium, .large])
        .tint(Theme.accent)
    }
}
