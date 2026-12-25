// A small live picture of the Mac's screen floating over the chat while
// the agent is working the desktop, the way a video call shrinks to a
// corner: drag it to any corner, tap it to open the Screen page and take
// over, or close it for this turn.

import SwiftUI

struct ScreenPIP: View {
    let live: ScreenLiveModel
    let onOpen: () -> Void
    let onClose: () -> Void

    @State private var zoom = PageZoom()

    var body: some View {
        PIPFrame(label: "Computer screen", closeLabel: "Hide screen", onOpen: onOpen, onClose: onClose) {
            if live.hasPicture {
                ScreenStage(live: live, zoom: $zoom, interactive: false)
            } else {
                Color.black
                    .aspectRatio(16 / 9, contentMode: .fit)
                    .overlay {
                        if live.connected || live.lastError == nil {
                            ProgressView().tint(.white)
                        } else {
                            Image(systemName: "wifi.exclamationmark").foregroundStyle(.white.opacity(0.7))
                        }
                    }
            }
        }
        .onAppear { live.retain() }
        .onDisappear { live.release() }
    }
}
