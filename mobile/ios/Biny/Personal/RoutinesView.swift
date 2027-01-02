// Routines: the Mac's scheduled jobs, as things Biny does for you on a
// clock. One frosted card each — what, when, how the last run went — and
// a switch. Making one is a sentence in the chat, so the page ends with
// that, not a form.

import SwiftUI

@MainActor @Observable
final class RoutinesModel {
    var routines: [Routine] = []
    var loaded = false
    var error: String?

    func load(_ api: BinyAPI?) async {
        guard let api else { return }
        do {
            let list = try await api.routines()
            routines = list.sorted { a, b in
                if a.enabled != b.enabled { return a.enabled }
                return RoutineSchedule.sortKey(a) < RoutineSchedule.sortKey(b)
            }
            error = nil
        } catch {
            if error.isCancellation { return }
            if !loaded { self.error = error.localizedDescription }
        }
        loaded = true
    }

    func set(_ r: Routine, enabled: Bool, api: BinyAPI?) async {
        guard let api, let i = routines.firstIndex(where: { $0.id == r.id }) else { return }
        routines[i].enabled = enabled
        do {
            if let fresh = try await api.setRoutine(r.id, enabled: enabled), let j = routines.firstIndex(where: { $0.id == r.id }) {
                routines[j] = fresh
            }
        } catch {
            // The Mac said no: put the switch back where it is.
            if let j = routines.firstIndex(where: { $0.id == r.id }) { routines[j].enabled = !enabled }
            Haptics.notify(.error)
        }
    }

    func delete(_ r: Routine, api: BinyAPI?) async {
        guard let api else { return }
        let before = routines
        routines.removeAll { $0.id == r.id }
        do { try await api.deleteRoutine(r.id) } catch { routines = before }
    }

    func setEffort(_ r: Routine, effort: String?, api: BinyAPI?) async {
        guard let api, let i = routines.firstIndex(where: { $0.id == r.id }) else { return }
        let before = routines[i].reasoningEffort
        routines[i].reasoningEffort = effort
        do {
            let patch: JSONValue = .object(["payload": .object(["reasoningEffort": .string(effort ?? "")])])
            if let fresh = try await api.updateRoutine(r.id, patch: patch), let j = routines.firstIndex(where: { $0.id == r.id }) {
                routines[j] = fresh
            }
        } catch {
            if let j = routines.firstIndex(where: { $0.id == r.id }) { routines[j].reasoningEffort = before }
            Haptics.notify(.error)
        }
    }
}

struct RoutinesView: View {
    @AppEnvironment private var app
    @State private var model = RoutinesModel()
    @State private var activity = PersonalActivityModel()
    @State private var open: Routine?
    /// "New": the chat is where a routine is made.
    var onNew: () -> Void = {}

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                headline
                    .padding(.horizontal, 4)
                    .padding(.bottom, 18)
                PersonalActivitySection(model: activity)
                    .padding(.bottom, activity.available || activity.needsMacUpdate ? 18 : 0)
                if !model.loaded {
                    ForEach(0..<3, id: \.self) { _ in
                        RoundedRectangle(cornerRadius: 22, style: .continuous)
                            .fill(Theme.Personal.glassLight)
                            .frame(height: 76)
                            .padding(.bottom, 8)
                    }
                } else {
                    LazyVStack(spacing: 8) {
                        ForEach(model.routines) { r in
                            RoutineCard(routine: r) { on in
                                Haptics.selection()
                                Task { await model.set(r, enabled: on, api: app.api) }
                            } open: { open = r }
                        }
                    }
                }
                newCard.padding(.top, 14)
            }
            .padding(.horizontal, Theme.Spacing.gutter)
            .padding(.top, 28)
            .padding(.bottom, 32)
            .animation(Motion.snappy, value: model.routines)
            .animation(Motion.snappy, value: activity.approvals)
        }
        // Background runs move while this page is open; keep it current.
        .task(id: app.connectionGeneration) {
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(15))
                if Task.isCancelled { break }
                await activity.load(app.api)
            }
        }
        .scrollIndicators(.hidden)
        .refreshable {
            async let routines: Void = model.load(app.api)
            async let personal: Void = activity.load(app.api)
            _ = await (routines, personal)
        }
        .task(id: app.connectionGeneration) {
            async let personal: Void = activity.load(app.api)
            await model.load(app.api)
            await personal
            #if DEBUG
            if ProcessInfo.processInfo.environment["BINY_DEV_SCREEN"] == "routine" { open = model.routines.first }
            #endif
        }
        .sheet(item: $open) { r in
            RoutineDetailView(routine: r, model: model)
                .presentationDetents([.medium, .large])
                .presentationBackground(Theme.Personal.page)
        }
    }

    @ViewBuilder
    private var headline: some View {
        let on = model.routines.filter(\.enabled).count
        if let error = model.error {
            TwoTone(lead: String(localized: "Routines aren't reachable."), rest: error)
        } else if model.loaded && model.routines.isEmpty {
            TwoTone(lead: String(localized: "No routines yet."), rest: String(localized: "Ask Biny to do something on a schedule and it shows up here."))
        } else if model.loaded {
            TwoTone(lead: on == 1 ? String(localized: "1 routine.") : String(localized: "\(on) routines."),
                    rest: String(localized: "Biny tells you in the chat when one is done."))
        } else {
            TwoTone(lead: String(localized: "Routines"), rest: "")
        }
    }

    private var newCard: some View {
        Button {
            Haptics.impact(.light)
            onNew()
        } label: {
            HStack(spacing: 8) {
                Text("New")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(Theme.Personal.ink)
                    .padding(.horizontal, 12)
                    .frame(height: 36)
                    .personalChip(RoundedRectangle(cornerRadius: 12, style: .continuous))
                Text("Or just say it in the chat")
                    .font(.system(size: 15))
                    .foregroundStyle(Theme.Personal.ink)
                    .lineLimit(1)
                    .minimumScaleFactor(0.85)
                Spacer(minLength: 0)
            }
            .padding(.leading, 9)
            .padding(.trailing, 14)
            .frame(height: 54)
            .personalGlass(RoundedRectangle(cornerRadius: 21, style: .continuous))
            .contentShape(RoundedRectangle(cornerRadius: 21, style: .continuous))
        }
        .buttonStyle(.pressable)
    }
}

private struct RoutineCard: View {
    let routine: Routine
    let toggle: @MainActor (Bool) -> Void
    let open: @MainActor () -> Void

    var body: some View {
        let look = RoutineLook.of(routine)
        HStack(spacing: 12) {
            Button(action: open) {
                HStack(spacing: 12) {
                    PersonalTile(symbol: look.symbol, tint: look.tint)
                        .saturation(routine.enabled ? 1 : 0.2)
                    VStack(alignment: .leading, spacing: 3) {
                        Text(routine.name)
                            .font(.system(size: 16, weight: .semibold))
                            .foregroundStyle(Theme.Personal.ink)
                            .lineLimit(1)
                        Text(RoutineSchedule.line(routine))
                            .font(.system(size: 13).monospacedDigit())
                            .foregroundStyle(Theme.Personal.muted)
                            .lineLimit(1)
                    }
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.pressableRow)
            Toggle(routine.name, isOn: Binding(get: { routine.enabled }, set: { toggle($0) }))
                .labelsHidden()
                .toggleStyle(.binySwitch)
        }
        .padding(.leading, 12)
        .padding(.trailing, 14)
        .frame(minHeight: 76)
        .personalGlass(RoundedRectangle(cornerRadius: 22, style: .continuous))
    }
}

/// What a routine is about, guessed from its name: a glyph and a colour,
/// so a list of them can be told apart at a glance.
enum RoutineLook {
    struct Look { let symbol: String; let tint: Color }

    static func of(_ r: Routine) -> Look {
        // The name decides; the prompt only when the name says nothing.
        if let look = match(r.name.lowercased()) { return look }
        if let look = match(String(r.prompt.prefix(80)).lowercased()) { return look }
        let palette = [Theme.Personal.blue, Theme.Personal.teal, Theme.Personal.violet, Theme.Personal.amber, Theme.Personal.coral]
        let h = r.id.unicodeScalars.reduce(0) { ($0 &* 31 &+ Int($1.value)) & 0xffff }
        return Look(symbol: r.kind == .every ? "arrow.clockwise" : "clock.fill", tint: palette[h % palette.count])
    }

    private static func match(_ n: String) -> Look? {
        func has(_ words: String...) -> Bool { words.contains { n.contains($0) } }
        if has("morning", "brief", "digest", "早", "汇总", "日报") { return Look(symbol: "sun.max.fill", tint: Theme.Personal.amber) }
        if has("memory", "sleep", "night", "记忆", "整理", "夜") { return Look(symbol: "moon.fill", tint: Theme.Personal.violet) }
        if has("depend", "update", "upgrade", "git", "pr ", "release", "build", "依赖", "发布") { return Look(symbol: "arrow.triangle.branch", tint: Theme.Personal.graphite) }
        if has("read", "article", "news", "rss", "读", "文章", "新闻") { return Look(symbol: "book.fill", tint: Theme.Personal.coral) }
        if has("bill", "invoice", "archive", "receipt", "账单", "归档", "发票") { return Look(symbol: "archivebox.fill", tint: Theme.Personal.teal) }
        if has("mail", "email", "inbox", "邮件") { return Look(symbol: "envelope.fill", tint: Theme.Personal.blue) }
        if has("calendar", "meeting", "日历", "会议") { return Look(symbol: "calendar", tint: Theme.Personal.red) }
        if has("flight", "travel", "trip", "机票", "出行") { return Look(symbol: "airplane", tint: Theme.Personal.navy) }
        return nil
    }
}

/// Cron and interval schedules, said the way a person would.
enum RoutineSchedule {
    private static let weekdays = [String(localized: "Sun"), String(localized: "Mon"), String(localized: "Tue"), String(localized: "Wed"), String(localized: "Thu"), String(localized: "Fri"), String(localized: "Sat")]

    static func describe(_ r: Routine) -> String {
        switch r.kind {
        case .every:
            return every(r.schedule)
        case .at:
            guard let d = PersonalDates.parse(r.schedule) else { return r.schedule }
            return d.formatted(.dateTime.month(.abbreviated).day().hour().minute())
        case .cron:
            return cron(r.schedule) ?? r.schedule
        }
    }

    /// "Daily 07:30 · Ran 2 hours ago", or "… · Paused".
    static func line(_ r: Routine) -> String {
        let when = describe(r)
        if !r.enabled { return String(localized: "\(when) · Paused") }
        if let last = r.lastRunAt {
            return when + " · " + last.formatted(.relative(presentation: .named, unitsStyle: .abbreviated))
        }
        return String(localized: "\(when) · Not run yet")
    }

    /// Enabled-first lists are then ordered by time of day.
    static func sortKey(_ r: Routine) -> String {
        guard r.kind == .cron else { return "9" + r.name }
        let f = r.schedule.split(separator: " ")
        guard f.count >= 5, let m = Int(f[0]), let h = Int(f[1]) else { return "8" + r.name }
        return String(format: "%d%02d%02d", f[4] == "*" && f[2] == "*" ? 0 : 1, h, m)
    }

    private static func every(_ s: String) -> String {
        let n = String(s.dropLast())
        switch s.last {
        case "m": return n == "1" ? String(localized: "Every minute") : String(localized: "Every \(n) min")
        case "h": return n == "1" ? String(localized: "Every hour") : String(localized: "Every \(n) hours")
        case "d": return n == "1" ? String(localized: "Every day") : String(localized: "Every \(n) days")
        case "s": return String(localized: "Every \(n) s")
        default: return String(localized: "Every \(s)")
        }
    }

    private static func cron(_ s: String) -> String? {
        guard let c = CronExpr(s) else { return nil }
        let time: String
        if c.minutes.count == 1, c.hours.count == 1 {
            time = String(format: "%02d:%02d", c.hours[0], c.minutes[0])
        } else if c.minutes.count == 1, c.hours.count == 24 {
            time = c.minutes[0] == 0 ? String(localized: "hourly") : String(format: String(localized: "hourly at :%02d"), c.minutes[0])
        } else if c.minutes.count == 1, c.hours.count <= 4 {
            time = c.hours.map { String(format: "%02d:%02d", $0, c.minutes[0]) }.joined(separator: ", ")
        } else if let step = CronExpr.step(c.minutes, mod: 60) ?? (c.minutes.count == 1 ? 60 : nil),
                  let hourStep = CronExpr.step(c.hours, mod: 24) ?? (c.hours.count == 1 ? 1 : nil),
                  step == 60 ? true : hourStep == 1 {
            // A steady beat: every N minutes (or N hours), maybe inside a window.
            let every = step == 60 ? (hourStep == 1 ? String(localized: "hourly") : String(localized: "every \(hourStep) hours"))
                : step == 1 ? String(localized: "every minute") : String(localized: "every \(step) min")
            // A window that is really the whole day is no window.
            if c.hours.count == 24 || (step == 60 && c.hours.first! < hourStep && c.hours.last! >= 24 - hourStep) { time = every }
            else {
                let from = String(format: "%02d:%02d", c.hours.first!, c.minutes.first!)
                let to = String(format: "%02d:%02d", c.hours.last!, c.minutes.last!)
                time = String(localized: "\(every) from \(from) to \(to)")
            }
        } else {
            return nil
        }
        let days: String?
        if c.monthsRestricted { return nil }
        if c.domRestricted {
            guard !c.dowRestricted, c.days.count == 1 else { return nil }
            days = String(localized: "Monthly on the \(ordinal(c.days[0]))")
        } else if !c.dowRestricted {
            days = nil
        } else if c.weekdays == [1, 2, 3, 4, 5] {
            days = String(localized: "Weekdays")
        } else if c.weekdays == [0, 6] {
            days = String(localized: "Weekends")
        } else {
            days = c.weekdays.map { weekdays[$0] }.joined(separator: ", ")
        }
        guard let days else {
            // "Daily 07:30", "Every 10 min from 09:00 to 19:50"
            return c.minutes.count == 1 && c.hours.count <= 4 ? String(localized: "Daily \(time)") : time.prefix(1).uppercased() + time.dropFirst()
        }
        return days + (c.minutes.count == 1 && c.hours.count <= 4 ? " " : ", ") + time
    }

    private static func ordinal(_ n: Int) -> String {
        switch (n % 10, n % 100) {
        case (1, let t) where t != 11: return String(localized: "\(n)st")
        case (2, let t) where t != 12: return String(localized: "\(n)nd")
        case (3, let t) where t != 13: return String(localized: "\(n)rd")
        default: return String(localized: "\(n)th")
        }
    }
}

/// One routine: what it asks Biny, when, how its last runs went; run it
/// now or remove it.
struct RoutineDetailView: View {
    private static let canonicalEfforts = ["off", "low", "medium", "high", "xhigh", "max", "ultra", "persistent"]

    @AppEnvironment private var app
    @Environment(\.dismiss) private var dismiss
    let routine: Routine
    let model: RoutinesModel
    @State private var runs: [RoutineRun] = []
    @State private var running = false
    @State private var confirmDelete = false

    private var current: Routine {
        model.routines.first { $0.id == routine.id } ?? routine
    }

    static func effortOptions(for routine: Routine, models: [ModelInfo]) -> [String] {
        let modelLevels = routine.model.flatMap { id in models.first { $0.id == id }?.reasoningLevels } ?? []
        var base: [String] = []
        if !modelLevels.isEmpty {
            for level in ["off"] + modelLevels where !base.contains(level) {
                base.append(level)
            }
        } else {
            base = Self.canonicalEfforts
        }
        if let cur = routine.reasoningEffort, !base.contains(cur) {
            base.append(cur)
        }
        return base
    }

    private var effortOptions: [String] {
        Self.effortOptions(for: current, models: app.models)
    }

    var body: some View {
        let current = self.current
        let look = RoutineLook.of(current)
        let modelLabel = current.model.map { id in app.models.first { $0.id == id }?.name ?? id }
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                HStack(spacing: 12) {
                    PersonalTile(symbol: look.symbol, tint: look.tint)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(current.name).font(.system(size: 20, weight: .semibold)).foregroundStyle(Theme.Personal.ink)
                        Text(RoutineSchedule.describe(current)).font(.system(size: 14).monospacedDigit()).foregroundStyle(Theme.Personal.muted)
                    }
                }
                .padding(.top, 22)

                if !current.prompt.isEmpty {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("What Biny does").font(.system(size: 13, weight: .medium)).foregroundStyle(Theme.Personal.muted)
                        Text(current.prompt)
                            .font(.system(size: 15))
                            .foregroundStyle(Theme.Personal.ink)
                            .textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 10)
                            .background(Theme.Personal.well, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    }
                    .padding(14)
                    .personalGlass(RoundedRectangle(cornerRadius: 24, style: .continuous))
                }

                VStack(spacing: 0) {
                    if let modelLabel {
                        HStack(spacing: 12) {
                            Text("Model").font(.system(size: 15, weight: .medium)).foregroundStyle(Theme.Personal.ink)
                            Spacer(minLength: 0)
                            Text(modelLabel).font(.system(size: 15)).foregroundStyle(Theme.Personal.muted).lineLimit(1)
                        }
                        .padding(.vertical, 8)
                        .overlay(alignment: .bottom) { Rectangle().fill(Theme.Personal.hairline).frame(height: 0.5) }
                    }
                    HStack(spacing: 12) {
                        Text("Thinking").font(.system(size: 15, weight: .medium)).foregroundStyle(Theme.Personal.ink)
                        Spacer(minLength: 0)
                        Picker("Thinking", selection: Binding(
                            get: { current.reasoningEffort ?? "" },
                            set: { level in
                                Haptics.selection()
                                Task { await model.setEffort(current, effort: level.isEmpty ? nil : level, api: app.api) }
                            }
                        )) {
                            Text("Automatic").tag("")
                            ForEach(effortOptions, id: \.self) { level in
                                Text(ModelPickerView.label(level)).tag(level)
                            }
                        }
                        .labelsHidden()
                        .tint(Theme.Personal.ink)
                        .disabled(!app.status.isOnline)
                    }
                    .padding(.vertical, 8)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 6)
                .personalGlass(RoundedRectangle(cornerRadius: 24, style: .continuous))

                if !runs.isEmpty {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Recent runs").font(.system(size: 13, weight: .medium)).foregroundStyle(Theme.Personal.muted)
                        VStack(spacing: 0) {
                            ForEach(Array(runs.prefix(5).enumerated()), id: \.element.id) { i, run in
                                HStack(alignment: .firstTextBaseline, spacing: 12) {
                                    Text(run.startedAt?.formatted(.dateTime.month(.defaultDigits).day().hour(.twoDigits(amPM: .omitted)).minute()) ?? "—")
                                        .lineLimit(1)
                                        .font(.system(size: 13).monospacedDigit())
                                        .foregroundStyle(Theme.Personal.muted)
                                        .frame(width: 92, alignment: .leading)
                                    Text(run.error ?? run.result ?? (run.completedAt == nil ? String(localized: "Running…") : String(localized: "Done")))
                                        .font(.system(size: 15))
                                        .foregroundStyle(run.error == nil ? Theme.Personal.ink : Theme.Text.destructive)
                                        .lineLimit(2)
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                }
                                .padding(.vertical, 9)
                                .overlay(alignment: .bottom) {
                                    if i < min(runs.count, 5) - 1 { Rectangle().fill(Theme.Personal.hairline).frame(height: 0.5) }
                                }
                            }
                        }
                        .padding(.horizontal, 12)
                        .padding(.vertical, 2)
                        .background(Theme.Personal.well, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    }
                    .padding(14)
                    .personalGlass(RoundedRectangle(cornerRadius: 24, style: .continuous))
                }

                HStack(spacing: 8) {
                    Button {
                        Haptics.impact(.light)
                        running = true
                        Task {
                            try? await app.api?.runRoutineNow(current.id)
                            running = false
                            await model.load(app.api)
                            dismiss()
                        }
                    } label: {
                        Group {
                            if running { ProgressView().tint(Theme.Personal.onPrimary) } else { Text("Run now") }
                        }
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundStyle(Theme.Personal.onPrimary)
                        .frame(maxWidth: .infinity)
                        .frame(height: 50)
                        .background(Theme.Personal.primary, in: Capsule())
                    }
                    .buttonStyle(.pressable)
                    .disabled(running || !app.status.isOnline)

                    Button(role: .destructive) { confirmDelete = true } label: {
                        Image(systemName: "trash")
                            .font(.system(size: 17, weight: .medium))
                            .foregroundStyle(Theme.Text.destructive)
                            .frame(width: 50, height: 50)
                            .personalGlass(Circle())
                    }
                    .buttonStyle(.pressable)
                    .accessibilityLabel("Delete routine")
                }
            }
            .padding(.horizontal, Theme.Spacing.gutter)
            .padding(.bottom, 24)
        }
        .task { runs = (try? await app.api?.routineRuns(current.id)) ?? [] }
        .confirmationDialog("Delete “\(current.name)”?", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("Delete", role: .destructive) {
                Task { await model.delete(current, api: app.api); dismiss() }
            }
        }
    }
}

/// A five-field cron expression, read into the values each field allows.
struct CronExpr {
    let minutes: [Int], hours: [Int], days: [Int], months: [Int], weekdays: [Int]
    let domRestricted: Bool, dowRestricted: Bool, monthsRestricted: Bool

    init?(_ s: String) {
        let f = s.split(separator: " ").map(String.init)
        guard f.count == 5,
              let mi = Self.field(f[0], 0, 59), let h = Self.field(f[1], 0, 23),
              let d = Self.field(f[2], 1, 31), let mo = Self.field(f[3], 1, 12),
              let w = Self.field(f[4], 0, 7) else { return nil }
        minutes = mi; hours = h; days = d; months = mo
        weekdays = Array(Set(w.map { $0 % 7 })).sorted()
        domRestricted = f[2] != "*" && f[2] != "?"
        dowRestricted = f[4] != "*" && f[4] != "?"
        monthsRestricted = f[3] != "*"
    }

    /// "*", "5", "1-5", "*/10", "9-19/2", "1,3,5".
    private static func field(_ s: String, _ lo: Int, _ hi: Int) -> [Int]? {
        var out = Set<Int>()
        for part in s.split(separator: ",") {
            let bits = part.split(separator: "/", maxSplits: 1)
            let step = bits.count == 2 ? Int(bits[1]) : 1
            guard let step, step > 0 else { return nil }
            var a = lo, b = hi
            let range = bits[0]
            if range == "*" || range == "?" {
            } else if let dash = range.firstIndex(of: "-") {
                guard let x = Int(range[..<dash]), let y = Int(range[range.index(after: dash)...]) else { return nil }
                a = x; b = y
            } else {
                guard let x = Int(range) else { return nil }
                a = x; b = bits.count == 2 ? hi : x
            }
            guard a >= lo, b <= hi, a <= b else { return nil }
            out.formUnion(stride(from: a, through: b, by: step))
        }
        return out.isEmpty ? nil : out.sorted()
    }

    /// The gap when values tick evenly through the whole range (0,10,…,50 → 10).
    static func step(_ v: [Int], mod: Int) -> Int? {
        guard v.count >= 2 else { return nil }
        let g = v[1] - v[0]
        for i in 1..<v.count where v[i] - v[i - 1] != g { return nil }
        return g
    }

    func matches(day d: Date, _ cal: Calendar) -> Bool {
        let c = cal.dateComponents([.day, .month, .weekday], from: d)
        guard months.contains(c.month!) else { return false }
        let domOK = days.contains(c.day!), dowOK = weekdays.contains(c.weekday! - 1)
        // Cron: when both day fields are set, either one is enough.
        if domRestricted && dowRestricted { return domOK || dowOK }
        return domOK && dowOK
    }

    func next(after now: Date, _ cal: Calendar = .current) -> Date? {
        let start = cal.startOfDay(for: now)
        for i in 0..<400 {
            guard let day = cal.date(byAdding: .day, value: i, to: start), matches(day: day, cal) else { continue }
            for h in hours {
                for m in minutes {
                    if let t = cal.date(bySettingHour: h, minute: m, second: 0, of: day), t > now { return t }
                }
            }
        }
        return nil
    }
}
