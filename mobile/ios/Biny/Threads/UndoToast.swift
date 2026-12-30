// What a swipe on a chat's row did, with a way back, and when a chat put
// off comes back.

import SwiftUI

/// What a swipe just did, and how to take it back.
struct UndoNote {
    let id = UUID()
    let text: String
    let undo: () -> Void
    /// What makes it final once Undo is no longer on offer.
    var commit: (() -> Void)? = nil
}

/// When a chat put off comes back: in an hour, this evening, tomorrow morning.
struct LaterChoice {
    let title: String
    let date: Date

    static func all(from now: Date, calendar: Calendar = .current) -> [LaterChoice] {
        var out = [LaterChoice(title: String(localized: "In 1 Hour"), date: now.addingTimeInterval(3600))]
        if let evening = calendar.date(bySettingHour: 20, minute: 0, second: 0, of: now), evening.timeIntervalSince(now) > 2 * 3600 {
            out.append(LaterChoice(title: String(localized: "This Evening · \(when(evening, now: now))"), date: evening))
        }
        if let day = calendar.date(byAdding: .day, value: 1, to: now), let morning = calendar.date(bySettingHour: 9, minute: 0, second: 0, of: day) {
            out.append(LaterChoice(title: String(localized: "Tomorrow Morning · \(morning.formatted(date: .omitted, time: .shortened))"), date: morning))
        }
        return out
    }

    /// "20:00" today, "Tomorrow 9:00", else the weekday and time.
    static func when(_ date: Date, now: Date = .now, calendar: Calendar = .current) -> String {
        let time = date.formatted(date: .omitted, time: .shortened)
        if calendar.isDate(date, inSameDayAs: now) { return time }
        if let tomorrow = calendar.date(byAdding: .day, value: 1, to: now), calendar.isDate(date, inSameDayAs: tomorrow) {
            return String(localized: "Tomorrow \(time)")
        }
        return date.formatted(.dateTime.weekday(.abbreviated).hour().minute())
    }
}

/// What a swipe just did, with a way back, as a glass capsule over the
/// bottom of the list for a few seconds.
struct UndoToast: View {
    let text: String
    let undo: () -> Void

    var body: some View {
        HStack(spacing: 12) {
            Text(text)
                .font(.subheadline)
                .foregroundStyle(Theme.Text.primary)
                .lineLimit(1)
            Button("Undo", action: undo)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Theme.accent)
                .buttonStyle(.pressable)
        }
        .padding(.leading, 18)
        .padding(.trailing, 16)
        .frame(height: 44)
        .floatingChrome(Capsule())
        .transition(.floatUp)
    }
}
