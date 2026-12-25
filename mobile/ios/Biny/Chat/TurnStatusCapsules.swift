// While a turn runs, the
// state of it floats just above the composer as glass capsules, on the
// same line as the scroll-to-end button: how long it has been working,
// and the subagents still out.

import SwiftUI

struct TurnStatusCapsules: View {
    /// Handed in, never read from the environment: this sits in the
    /// composer's safeAreaBar, a hosting context of its own, and an iPad
    /// going to the Home Screen resizes the window for its snapshot and
    /// updates it before the environment reaches it. `@Environment(
    /// ThreadModel.self)` force-unwraps, and that crashed the app in the
    /// background (as AppModel did, see AppEnvironment).
    let model: ThreadModel
    /// A bot is speaking in this thread and the speaking capsule over the
    /// composer already says the turn is running ("<name> is thinking" with
    /// its own timer, in a bot room and a bot DM alike): a second timer up
    /// here would say the same thing twice, so it stays out of the way.
    var hidesWorking: Bool = false
    let openSubagents: () -> Void

    /// When the running turn began: the last message you sent.
    private var startedAt: Date? { Self.turnStart(model.messages) }

    /// The clock a running turn counts from, wherever it is shown: its own
    /// capsule, or the speaking capsule of a bot room or bot DM.
    static func turnStart(_ messages: [ChatMessage]) -> Date? {
        messages.last(where: { $0.role == .user })?.createdAt
    }

    private var runningSubagents: Int {
        guard model.isGenerating, let last = model.messages.last, last.role == .assistant else { return 0 }
        return last.parts.filter { SubagentCall.isSubagent($0) && SubagentCall(part: $0).isActiveInTurn }.count
    }

    var body: some View {
        HStack(spacing: 8) {
            if model.isGenerating && !hidesWorking {
                HStack(spacing: 7) {
                    ThinkingOrb(size: 14)
                    Text("Working")
                        .font(.footnote.weight(.semibold))
                    if let startedAt {
                        TimelineView(.periodic(from: startedAt, by: 1)) { ctx in
                            HStack(spacing: 7) {
                                Text(Self.elapsed(from: startedAt, to: ctx.date))
                                if let rate = model.speed.rate(at: ctx.date) {
                                    Text("\(Int(rate.rounded())) tok/s")
                                        .transition(.opacity)
                                }
                            }
                            .font(.footnote)
                            .monospacedDigit()
                            .foregroundStyle(.secondary)
                        }
                    }
                }
                .padding(.leading, 11)
                .padding(.trailing, 13)
                .frame(height: 36)
                .capsuleChrome()
                .transition(.scale(scale: 0.94).combined(with: .opacity))
                .accessibilityElement(children: .combine)
            }
            if runningSubagents > 0 {
                Button {
                    Haptics.selection()
                    openSubagents()
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "person.2")
                            .font(.footnote.weight(.semibold))
                        Text("\(runningSubagents)")
                            .font(.footnote.weight(.semibold))
                            .monospacedDigit()
                    }
                    .padding(.horizontal, 13)
                    .frame(height: 36)
                    .capsuleChrome()
                    .contentShape(Capsule())
                }
                .buttonStyle(.pressable)
                .transition(.scale(scale: 0.94).combined(with: .opacity))
                .accessibilityLabel("\(runningSubagents) subagents running")
            }
        }
        .foregroundStyle(Theme.Text.primary)
        .animation(Motion.snappy, value: model.isGenerating)
        .animation(Motion.snappy, value: runningSubagents)
    }

    static func elapsed(from start: Date, to now: Date) -> String {
        let s = max(0, Int(now.timeIntervalSince(start)))
        return s >= 3600 ? String(format: "%d:%02d:%02d", s / 3600, s / 60 % 60, s % 60) : String(format: "%d:%02d", s / 60, s % 60)
    }
}

private extension View {
    /// The connection note's glass: a light backing so the words stay
    /// clear of the messages passing under it, lifted off them.
    func capsuleChrome() -> some View {
        background(Theme.Surface.background.opacity(0.72), in: Capsule())
            .floatingChrome(Capsule(), interactive: false)
            .shadow(color: Theme.shade(0.12), radius: 10, y: 3)
    }
}

/// A message waiting for the running reply to end, above
/// the field in the editing and reply banners' frame. Send now steers the
/// running turn with it instead.
struct QueuedStrip: View {
    let text: String
    let sendNow: () -> Void
    let remove: () -> Void

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "clock").font(.caption.weight(.semibold)).foregroundStyle(Theme.accent)
            Text(text).font(.caption).foregroundStyle(.secondary).lineLimit(1)
            Spacer(minLength: 0)
            Button(action: sendNow) {
                Image(systemName: "arrow.up")
                    .font(.caption.weight(.bold))
                    .foregroundStyle(Theme.accent)
                    .frame(width: 28, height: 28)
                    .contentShape(Circle())
            }
            .buttonStyle(.pressable)
            .accessibilityLabel("Send now")
            Button(action: remove) {
                Image(systemName: "xmark")
                    .font(.caption.weight(.bold))
                    .foregroundStyle(.secondary)
                    .frame(width: 28, height: 28)
                    .contentShape(Circle())
            }
            .buttonStyle(.pressable)
            .accessibilityLabel("Remove from queue")
        }
        .padding(.leading, 12)
        .padding(.trailing, 4)
        .padding(.vertical, 6)
        .background(Theme.Surface.code, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .padding(.horizontal, Theme.Spacing.gutter)
        .padding(.top, 6)
    }
}

/// "Branching…" over the composer while a Branch is on its way.
struct BranchingCapsule: View {
    var body: some View {
        HStack(spacing: 7) {
            ProgressView().controlSize(.mini)
            Text("Branching…").font(.footnote.weight(.semibold))
        }
        .padding(.leading, 11)
        .padding(.trailing, 13)
        .frame(height: 36)
        .capsuleChrome()
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("branchingCapsule")
    }
}
