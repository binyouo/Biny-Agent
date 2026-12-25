// When Biny makes a routine in the chat, the reply ends with it: a card
// with what it is, when it next runs and what it asks each time. Tapped,
// the routine itself opens. Found in the turn's own tool output
// (`biny cron add` prints "✅ Job created: <id> "<name>" [<type>:<schedule>]").

import SwiftUI

struct RoutineMade: Equatable {
    let id: String
    let name: String
    let kind: Routine.Kind
    let schedule: String

    /// The last routine the turn created, if any.
    static func find(in parts: [Part]) -> RoutineMade? {
        for p in parts.reversed() where p.kind == .tool {
            if let made = parse(Self.text(p.output)) { return made }
        }
        return nil
    }

    static func parse(_ s: String) -> RoutineMade? {
        guard let r = s.range(of: "Job created: ") else { return nil }
        let line = s[r.upperBound...].prefix { $0 != "\n" }
        // <id> "<name>" [<type>:<schedule>]
        guard let sp = line.firstIndex(of: " ") else { return nil }
        let id = String(line[..<sp])
        let rest = line[sp...]
        guard let q1 = rest.firstIndex(of: "\""), let q2 = rest[rest.index(after: q1)...].firstIndex(of: "\""),
              let b1 = rest[q2...].firstIndex(of: "["), let b2 = rest[b1...].lastIndex(of: "]") else { return nil }
        let name = String(rest[rest.index(after: q1)..<q2])
        let sched = rest[rest.index(after: b1)..<b2]
        guard let colon = sched.firstIndex(of: ":"), let kind = Routine.Kind(rawValue: String(sched[..<colon])) else { return nil }
        guard !id.isEmpty else { return nil }
        return RoutineMade(id: id, name: name, kind: kind, schedule: String(sched[sched.index(after: colon)...]))
    }

    private static func text(_ v: JSONValue) -> String {
        switch v {
        case .string(let s): return s
        case .array(let a): return a.map(text).joined(separator: "\n")
        case .object(let o): return o.values.map(text).joined(separator: "\n")
        default: return ""
        }
    }
}

struct PersonalRoutineCard: View {
    @AppEnvironment private var app
    let made: RoutineMade
    @State private var model = RoutinesModel()
    @State private var open: Routine?

    /// The Mac's copy once it has loaded; until then what the output said.
    private var routine: Routine? { model.routines.first { $0.id == made.id } }
    private var gone: Bool { model.loaded && model.error == nil && routine == nil }

    var body: some View {
        let shown = routine ?? Routine(made: made)
        let look = RoutineLook.of(shown)
        Button {
            guard let routine else { return }
            Haptics.impact(.light)
            open = routine
        } label: {
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 6) {
                    Image(systemName: look.symbol)
                        .font(.system(size: 10, weight: .bold))
                        .foregroundStyle(.white)
                        .frame(width: 20, height: 20)
                        .background(look.tint, in: Circle())
                    Text(gone ? "Routine · Removed" : shown.enabled ? "Routine · Just made" : "Routine · Paused")
                        .font(.system(size: 13))
                        .foregroundStyle(Theme.Personal.muted)
                    Spacer(minLength: 0)
                    if routine != nil {
                        Image(systemName: "chevron.right")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(Theme.Personal.muted)
                    }
                }
                Text("\(shown.name). \(RoutineSchedule.describe(shown)).")
                    .font(.system(size: 16.5, weight: .semibold))
                    .foregroundStyle(Theme.Personal.ink)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 7)
                    .padding(.bottom, 11)
                HStack(alignment: .top, spacing: 8) {
                    if let next = RoutineSchedule.next(shown) {
                        tile("Next", next, big: true)
                    }
                    if !shown.prompt.isEmpty {
                        tile("Each time", shown.prompt, big: false)
                    }
                }
                // The tiles fill the row's height to match each other; the
                // row takes only the taller one's. Without this the chat's
                // hold (the newest exchange is offered the reading area)
                // stretched the card most of a screen tall, blank below.
                .fixedSize(horizontal: false, vertical: true)
            }
            .padding(13)
            .frame(maxWidth: .infinity, alignment: .leading)
            .personalGlass(RoundedRectangle(cornerRadius: 20, style: .continuous), .regular, shadow: false)
            .contentShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
            .opacity(gone ? 0.6 : 1)
        }
        .buttonStyle(.pressable)
        .disabled(routine == nil)
        .padding(.trailing, 40)
        .accessibilityElement(children: .combine)
        .accessibilityHint(routine == nil ? "" : "Opens the routine")
        .task(id: app.connectionGeneration) { await model.load(app.api) }
        .sheet(item: $open) { r in
            RoutineDetailView(routine: r, model: model)
                .presentationDetents([.medium, .large])
                .presentationBackground(Theme.Personal.page)
        }
    }

    private func tile(_ key: LocalizedStringKey, _ value: String, big: Bool) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(key)
                .font(.system(size: 12))
                .foregroundStyle(Theme.Personal.muted)
            Text(value)
                .font(big ? .system(size: 17, weight: .semibold).monospacedDigit() : .system(size: 14, weight: .medium))
                .foregroundStyle(Theme.Personal.ink)
                .lineLimit(big ? 1 : 2)
                .minimumScaleFactor(big ? 0.8 : 1)
        }
        .padding(.horizontal, 11)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .personalChip(RoundedRectangle(cornerRadius: 12, style: .continuous))
    }
}

extension Routine {
    /// What the chat's output said, before the Mac's copy arrives.
    init(made: RoutineMade) {
        self.init(.object([
            "id": .string(made.id), "name": .string(made.name),
            "scheduleType": .string(made.kind.rawValue), "schedule": .string(made.schedule),
            "enabled": .bool(true),
        ]))!
    }
}

extension RoutineSchedule {
    /// "Today 10:00", "Tomorrow 07:30", "Mon 09:00", "in 2 hours": when it
    /// runs next. Nil for schedules this doesn't read.
    static func next(_ r: Routine, now: Date = Date()) -> String? {
        let cal = Calendar.current
        var at: Date?
        switch r.kind {
        case .at:
            at = PersonalDates.parse(r.schedule)
        case .every:
            guard let unit = r.schedule.last, let n = Double(r.schedule.dropLast()) else { return nil }
            let secs: Double = ["s": 1, "m": 60, "h": 3600, "d": 86400][unit].map { $0 * n } ?? 0
            guard secs > 0 else { return nil }
            return now.addingTimeInterval(secs).formatted(.relative(presentation: .named))
        case .cron:
            at = CronExpr(r.schedule)?.next(after: now, cal)
        }
        guard let at else { return nil }
        let time = at.formatted(date: .omitted, time: .shortened)
        if cal.isDateInToday(at) { return String(localized: "Today \(time)") }
        if cal.isDateInTomorrow(at) { return String(localized: "Tomorrow \(time)") }
        if let d = cal.dateComponents([.day], from: now, to: at).day, d < 7 {
            return at.formatted(.dateTime.weekday(.abbreviated)) + " " + time
        }
        return at.formatted(.dateTime.month(.abbreviated).day()) + " " + time
    }
}

/// What a routine had to say, posted into the conversation after it ran
/// out of sight: one card, the routine named on top, the message below.
struct PersonalRoutineReply: View {
    let notice: PersonalNotice
    let text: String
    let at: Date?

    var body: some View {
        let routine = Routine(made: RoutineMade(id: notice.jobId ?? "", name: notice.title ?? "", kind: .at, schedule: ""))
        let look = RoutineLook.of(routine)
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                Image(systemName: look.symbol)
                    .font(.system(size: 10, weight: .bold))
                    .foregroundStyle(.white)
                    .frame(width: 20, height: 20)
                    .background(look.tint, in: Circle())
                Text(notice.title?.isEmpty == false ? notice.title! : String(localized: "Routine"))
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(Theme.Personal.muted)
                    .lineLimit(1)
                Spacer(minLength: 0)
                if let at {
                    Text(at.formatted(date: .omitted, time: .shortened))
                        .font(.system(size: 12).monospacedDigit())
                        .foregroundStyle(Theme.Personal.muted)
                }
            }
            MarkdownText(text: text, streaming: false)
        }
        .padding(13)
        .frame(maxWidth: .infinity, alignment: .leading)
        .personalGlass(RoundedRectangle(cornerRadius: 20, style: .continuous), .regular, shadow: false)
        .padding(.trailing, 40)
        .accessibilityElement(children: .combine)
    }
}
