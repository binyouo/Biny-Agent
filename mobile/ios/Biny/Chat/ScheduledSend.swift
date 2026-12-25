// Scheduled send: a message the chat sends by itself at a chosen time
// (electron/scheduledSend.ts), as the Mac composer's "Schedule a send…".
// The server holds and fires it, so it goes out with the phone asleep; the
// chat reads it from `metadata.scheduledSend`, which `thread_updated`
// brings to every device (Discord: xiaoyumuxi).

import SwiftUI

struct ScheduledSend: Hashable, Sendable {
    let text: String
    let at: Date
}

extension ScheduledSend {
    /// A herdr pane's `scheduled_send` ({text, at, created_at}, ms epoch):
    /// the same send, held by the computer for an agent chat.
    init?(herdr j: JSONValue?) {
        guard let j, let text = j["text"]?.string, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              let at = j["at"]?.double, at > 0 else { return nil }
        self.init(text: text, at: Date(timeIntervalSince1970: at / 1000))
    }
}

extension ChatThread {
    var scheduledSend: ScheduledSend? {
        guard let s = raw["metadata"]?["scheduledSend"], let text = s["text"]?.string,
              !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, let at = s["at"]?.double else { return nil }
        return ScheduledSend(text: text, at: Date(timeIntervalSince1970: at / 1000))
    }
}

extension ScheduledSend {
    /// "15:00", or "Dec 15, 15:00" when not today.
    static func when(_ at: Date) -> String {
        at.formatted(date: Calendar.current.isDateInToday(at) ? .omitted : .abbreviated, time: .shortened)
    }
}

/// Text and time for the chat's send: what is set already, else "Continue"
/// an hour from now — the case it is for is a usage limit that resets at 3pm.
/// `draft` (the composer's words) takes the text's place when given.
struct ScheduledSendSheet: View {
    let current: ScheduledSend?
    let schedule: (String, Date) async -> Bool
    let cancel: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var text: String
    @State private var at: Date
    @State private var busy = false

    private static let presets: [(LocalizedStringKey, TimeInterval)] = [
        ("30 min", 30 * 60), ("1 hour", 3600), ("3 hours", 3 * 3600), ("5 hours", 5 * 3600),
    ]

    init(current: ScheduledSend?, draft: String? = nil, schedule: @escaping (String, Date) async -> Bool, cancel: @escaping () -> Void) {
        self.current = current
        self.schedule = schedule
        self.cancel = cancel
        _text = State(initialValue: draft ?? current?.text ?? String(localized: "Continue"))
        _at = State(initialValue: current?.at ?? Date().addingTimeInterval(3600))
    }

    private var trimmed: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Message", text: $text, axis: .vertical)
                        .lineLimit(1...5)
                }
                Section {
                    DatePicker("Time", selection: $at, in: Date()...Date().addingTimeInterval(30 * 86400))
                    HStack(spacing: 8) {
                        ForEach(Array(Self.presets.enumerated()), id: \.offset) { _, p in
                            Button(p.0) {
                                Haptics.selection()
                                at = Date().addingTimeInterval(p.1)
                            }
                            .buttonStyle(.bordered)
                            .controlSize(.small)
                        }
                    }
                }
                if current != nil {
                    Section {
                        Button("Cancel Scheduled Send", role: .destructive) {
                            cancel()
                            dismiss()
                        }
                    }
                }
            }
            .navigationTitle("Schedule a Send")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Schedule") {
                        busy = true
                        Task {
                            let ok = await schedule(trimmed, at)
                            busy = false
                            if ok { dismiss() }
                        }
                    }
                    .disabled(trimmed.isEmpty || busy)
                }
            }
        }
        .presentationDetents([.medium, .large])
    }
}

/// Over the composer while a send waits: what goes out and when, Send Now
/// and a cancel; a tap edits it.
struct ScheduledSendStrip: View {
    let send: ScheduledSend
    let edit: () -> Void
    let sendNow: () -> Void
    let cancel: () -> Void

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "clock")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Theme.Text.secondary)
            Text(String(localized: "Sends “\(send.text)” at \(ScheduledSend.when(send.at))"))
                .font(.footnote.weight(.medium))
                .foregroundStyle(Theme.Text.primary)
                .lineLimit(1)
                .truncationMode(.middle)
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
                .onTapGesture {
                    Haptics.selection()
                    edit()
                }
            Button("Send Now") {
                Haptics.selection()
                sendNow()
            }
            .font(.footnote.weight(.semibold))
            .foregroundStyle(Theme.accent)
            Button {
                Haptics.selection()
                cancel()
            } label: {
                Image(systemName: "xmark")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(Theme.Text.tertiary)
                    .frame(width: 24, height: 24)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel("Cancel Scheduled Send")
        }
        .padding(.leading, 12)
        .padding(.trailing, 8)
        .frame(height: 38)
        .floatingChrome(Capsule(), interactive: false)
        .accessibilityIdentifier("scheduledSendStrip")
    }
}
