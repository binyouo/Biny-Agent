// A small live picture of the Mac's sidebar browser floating over the
// chat once the agent has opened a page there — the thing it built, or
// the site it is working through — so the result is in front of the user
// without opening the workspace. Tap it to open the Browser tab and take
// over; close it for this turn. Same interaction as the Mac's own
// picture-in-picture when its sidebar is closed.

import SwiftUI
import WebRTC

struct BrowserPIP: View {
    let live: BrowserLiveModel
    let threadId: String
    let onOpen: () -> Void
    let onClose: () -> Void

    var body: some View {
        PIPFrame(label: "Browser page", closeLabel: "Hide browser", onOpen: onOpen, onClose: onClose) {
            if live.frame != nil || live.videoTrack != nil {
                page
            } else {
                placeholder
            }
        }
        .onAppear { live.retain(threadId: threadId) }
        .onDisappear { live.release() }
    }

    /// The page at its own aspect: the video once it draws, the last JPEG
    /// until then. Not interactive — a tap opens the Browser tab.
    private var page: some View {
        let aspect = live.frameSize.width > 0 && live.frameSize.height > 0
            ? live.frameSize.width / live.frameSize.height
            : (live.frame.map { $0.size.width / max($0.size.height, 1) } ?? 4 / 3)
        return Color.clear
            .aspectRatio(aspect, contentMode: .fit)
            .overlay {
                ZStack {
                    if let frame = live.frame, !live.rtcActive {
                        Image(uiImage: frame).resizable()
                    }
                    if let track = live.videoTrack {
                        RTCVideoSurface(track: track) { live.videoDrew() }
                            .id(live.videoEpoch)
                            .opacity(live.rtcActive ? 1 : 0)
                    }
                }
            }
            .clipped()
            .background(Theme.Surface.background)
            .transaction { $0.animation = nil }
    }

    private var placeholder: some View {
        Theme.Surface.background
            .aspectRatio(4 / 3, contentMode: .fit)
            .overlay {
                if !live.connected, live.lastError != nil {
                    Image(systemName: "wifi.exclamationmark").foregroundStyle(Theme.Text.tertiary)
                } else if live.connected, !live.bound {
                    Image(systemName: "globe").foregroundStyle(Theme.Text.tertiary)
                } else {
                    ProgressView()
                }
            }
    }
}
