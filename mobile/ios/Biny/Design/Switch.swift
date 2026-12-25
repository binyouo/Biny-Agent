// Every on/off switch in the app: the system green when on, whatever tint
// the screen around it uses. Screens tint with Theme.accent (graphite, a
// silver in dark), and a bare Toggle takes that — an "on" switch that read
// as off next to the green ones (the worktree sheet, 2026-12-10). A
// `.tint(.green)` on the Toggle itself also turns its Label's icon green, so
// the green goes on the switch alone and the label keeps the accent.
//
// Put `.toggleStyle(.binySwitch)` on each switch (or a container of
// switches only). Never on a window or anything holding a Menu: a Toggle
// in a menu under this style draws as a greyed-out item (SwitchesUITests).

import SwiftUI
import UIKit

extension Theme {
    /// A switch that is on.
    static let switchOn = Color(uiColor: .systemGreen)
}

struct BinySwitchStyle: ToggleStyle {
    func makeBody(configuration: Configuration) -> some View {
        Toggle(isOn: configuration.$isOn) {
            configuration.label.tint(Theme.accent)
        }
        .toggleStyle(.switch)
        .tint(Theme.switchOn)
    }
}

extension ToggleStyle where Self == BinySwitchStyle {
    static var binySwitch: BinySwitchStyle { BinySwitchStyle() }
}
