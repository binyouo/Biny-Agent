// The paired computers, as menu items: pick one to drive its Biny, or pair
// one more. Each place that has room for it (the chat list's title on a
// phone, a button in an iPad's sidebar, the personal home's header) hands
// in where "Add a Device" goes.

import SwiftUI

struct MacSwitcherItems: View {
    @AppEnvironment private var app
    @AppStorage("agents.computer") private var agentsComputer = ""
    let onAdd: () -> Void

    var body: some View {
        // One checkable item per computer rather than an inline Picker: a
        // menu draws a Toggle's second Text as its subtitle, a Picker row's
        // not, and that line says whether the computer is online, so one
        // that is away is seen before it is picked (Discord: jjb).
        Section {
            ForEach(app.pairings) { p in
                Toggle(isOn: Binding(get: { app.pairing?.id == p.id }, set: { _ in pick(p.id) })) {
                    // Flat, not in a Label: a menu takes a Label's title as
                    // one line and drops its second Text.
                    Text(p.title)
                    if let line = app.presenceLine(p) { Text(line) }
                    Image(systemName: "desktopcomputer")
                }
            }
        }
        // Chats are each computer's own, but herdr lists every computer's
        // agents as one: that list is a pick here too, not a detour through
        // one computer's herdr page (X: @Orz_C).
        if app.agentComputers.count > 1 {
            Button {
                Haptics.selection()
                agentsComputer = ""
                app.requestedThreadId = AgentRoute.home
            } label: {
                Label("All Computers", systemImage: "square.stack")
            }
        }
        Button(action: onAdd) { Label("Add a Device", systemImage: "plus") }
    }

    private func pick(_ id: String) {
        // Picking one computer narrows herdr's list to it, as its own menu
        // does: a Mac picked up top that left every Mac's agents listed
        // read as the filter being broken (Discord: xsw).
        if app.agentComputers.count > 1, app.agentComputers.contains(where: { $0.id == id }) { agentsComputer = id }
        guard id != app.pairing?.id else { return }
        Haptics.selection()
        app.switchTo(id)
    }
}

/// The computer on screen's name, where a title names whose conversations
/// these are; nil with only one paired, where the usual title stays.
extension AppModel {
    var switcherTitle: String? {
        #if DEBUG
        // BINY_DEV_SWITCHER_TITLE: a second computer paired, on this one.
        if let dev = ProcessInfo.processInfo.environment["BINY_DEV_SWITCHER_TITLE"] { return dev }
        #endif
        return pairings.count > 1 ? pairing?.title : nil
    }
}

/// The add-a-device page over whatever opened it; pairing switches to the
/// new computer, which rebuilds the stack and so closes it.
struct AddMacSheet: ViewModifier {
    @Binding var shown: Bool

    func body(content: Content) -> some View {
        content.sheet(isPresented: $shown) {
            PairingView(onDone: { shown = false })
        }
    }
}

extension View {
    func addMacSheet(_ shown: Binding<Bool>) -> some View {
        modifier(AddMacSheet(shown: shown))
    }
}
