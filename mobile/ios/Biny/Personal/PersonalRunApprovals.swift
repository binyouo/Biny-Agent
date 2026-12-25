// A tool call one of Biny's background runs waits on, over the personal
// chat's composer: the run works in a chat of its own, and its Allow /
// Deny used to show only in there, with nothing on the personal chat
// saying it was waiting (Discord: fan). The session's name above the card
// opens that chat.

import SwiftUI

struct PersonalRunApprovals: View {
    let mainId: String
    @AppEnvironment private var app

    var body: some View {
        let waiting = app.personalRunApprovals(mainId: mainId)
        if let a = waiting.first {
            VStack(alignment: .leading, spacing: 6) {
                Button {
                    Haptics.selection()
                    if let t = a.threadId { app.open(threadId: t, push: true) }
                } label: {
                    HStack(spacing: 4) {
                        Text(title(a.threadId))
                            .lineLimit(1)
                        if waiting.count > 1 {
                            Text(verbatim: "+\(waiting.count - 1)")
                        }
                        Image(systemName: "chevron.right")
                            .font(.system(size: 8, weight: .bold))
                            .opacity(0.7)
                    }
                    .font(.footnote)
                    .foregroundStyle(Theme.Personal.muted)
                    .padding(.horizontal, 4)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(a.threadId == nil)
                ApprovalCard(request: a)
                    .id(a.requestId)
            }
            .transition(.opacity)
        }
    }

    private func title(_ tid: String?) -> String {
        if let tid, let r = app.personalRuns.run(id: nil, thread: tid), !r.title.isEmpty { return r.title }
        if let tid, let t = app.threads.first(where: { $0.id == tid })?.displayTitle, !t.isEmpty { return t }
        return String(localized: "Session")
    }
}
