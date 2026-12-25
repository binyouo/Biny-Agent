import SwiftUI

// Retry and Edit on a sent message, as Biny's own chat has them (and the
// desktop's, desktop-native/internal/herdr/resend.go): the conversation
// goes back to before the message (Rewind, conversation only: the code
// stays as it is), and the message, as it was or as changed, goes to the
// agent again once it is back.

@MainActor
enum HerdrResend {
    /// How long a resend waits for a stopped agent to settle, and for the
    /// reopened one to take a message.
    static let wait: Duration = .seconds(15)
    static let step: Duration = .milliseconds(500)

    /// `op`, asked again every `step` while it fails in a way `transient`
    /// calls passing, for up to `wait`; then its last failure.
    static func retrying<T>(for wait: Duration = wait, every step: Duration = step,
                            while transient: (Error) -> Bool,
                            _ op: () async throws -> T) async throws -> T {
        let deadline = ContinuousClock.now + wait
        while true {
            do {
                return try await op()
            } catch {
                guard transient(error), !Task.isCancelled, ContinuousClock.now < deadline else { throw error }
                try await Task.sleep(for: step)
            }
        }
    }

    /// The rewind was refused because the agent still works (it was just
    /// told to stop).
    nonisolated static func busy(_ error: Error) -> Bool {
        (error as? HerdrRewind.Failure)?.code == "agent_busy"
    }

    /// The agent, reopened on the cut session, doesn't take a message yet.
    nonisolated static func notReady(_ error: Error) -> Bool {
        (error as? AgentError)?.code == "agent_not_ready"
    }
}

/// A sent message back in the composer, to be changed and sent again in
/// its place.
struct HerdrEdit: Identifiable {
    let id = UUID()
    let messageID: String
    let text: String
    /// The passages it opened with, back over the composer.
    let quotes: [AgentQuote]
}

/// A resend that didn't go: why, and the words to put back in the field
/// (the message, once the chat no longer holds it).
struct ResendFailure: Equatable {
    let id = UUID()
    let message: String
    let text: String?
}

extension EnvironmentValues {
    /// Send a message again in its place (its id), where the chat can be rewound.
    @Entry var herdrRetry: ((String) -> Void)? = nil
    /// Put a message back in the composer to change and send again.
    @Entry var herdrEdit: ((String) -> Void)? = nil
}
