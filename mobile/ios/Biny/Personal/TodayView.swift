// Today: what came of everything Biny did on the user's behalf — routines,
// work handed to her, routed messages, herdr chats — one row a run, not a
// message, so a day's output reads at a glance instead of by scrolling the
// conversation back. What waits for the user comes first; the runs that
// had nothing to say fold into one row at the end. A row opens the message
// it left in the conversation. The Mac's /api/personal/today answers it all
// in one request (server-go/internal/personal/today.go).

import SwiftUI

struct PersonalTodayRow: Identifiable, Equatable, Sendable {
    let id: String
    let kind: String
    let title: String
    let status: String
    let summary: String
    let at: Date?
    let messageId: String?
    /// The conversation the message is in (the main one), when the Mac found it there.
    let threadId: String?
    let runThreadId: String?
    let herdrPaneId: String?
    /// A failed run: quota | rateLimit | auth | network | overloaded (nil when the Mac can't tell).
    let failure: String?
    let retries: Int
    let files: [EndResource]

    init?(_ j: JSONValue) {
        guard let id = j["id"]?.string else { return nil }
        func text(_ k: String) -> String? { j[k]?.string.flatMap { $0.isEmpty ? nil : $0 } }
        self.id = id
        kind = text("kind") ?? "routine"
        title = text("title") ?? ""
        status = text("status") ?? "done"
        summary = text("summary") ?? ""
        at = text("at").flatMap(PersonalDates.parse)
        messageId = text("messageId")
        threadId = text("threadId")
        runThreadId = text("runThreadId")
        herdrPaneId = text("herdrPaneId")
        failure = text("failure")
        retries = j["retries"]?.int ?? 0
        files = (j["files"]?.array ?? []).compactMap { f in
            var o = f.object ?? [:]
            o["type"] = "file"
            return EndResource(.object(o))
        }
    }

    var symbol: String {
        switch kind {
        case "dispatch": "paperplane"
        case "inbound": "envelope"
        case "approval": "hand.raised"
        case "herdr": "terminal"
        default: "alarm"
        }
    }

    var kindLabel: String {
        switch kind {
        case "dispatch": String(localized: "Dispatched")
        case "inbound": String(localized: "Message")
        case "approval": String(localized: "Needs your OK")
        case "herdr": String(localized: "Needs input")
        default: String(localized: "Routine")
        }
    }

    /// What waits on the user says so, in a word beside a small mark; a
    /// finished run says nothing about itself.
    var statusLabel: String? {
        switch status {
        case "failed": String(localized: "Failed")
        case "pending": String(localized: "Needs your OK")
        case "blocked": String(localized: "Needs input")
        case "waiting": String(localized: "Waiting for you")
        default: nil
        }
    }

    var statusSymbol: String {
        switch status {
        case "failed": "exclamationmark.circle.fill"
        case "pending": "hand.raised.fill"
        case "blocked": "ellipsis.bubble.fill"
        default: "clock.fill"
        }
    }

    /// Muted, never alarm-red: the mark says it, the colour only hints.
    var tint: Color {
        switch status {
        case "failed": Theme.Personal.rust
        case "pending", "blocked", "waiting": Theme.Personal.ochre
        default: Theme.Personal.muted
        }
    }

    /// The row's second line. A failure is said in the reader's words —
    /// never the raw "[Failed after 3 retries] AI_APICallError…" — unless
    /// the run wrote its reason in a sentence of its own.
    var detail: String {
        guard status == "failed" else { return summary.isEmpty ? kindLabel : summary }
        switch failure {
        case "quota": return String(localized: "Out of quota")
        case "rateLimit": return String(localized: "Rate limited")
        case "auth": return String(localized: "Key rejected or expired")
        case "network": return String(localized: "Couldn't connect")
        case "overloaded": return String(localized: "Service busy")
        default: break
        }
        if summary.unicodeScalars.contains(where: { (0x3040...0x30FF).contains($0.value) || (0x4E00...0x9FFF).contains($0.value) }) {
            return summary
        }
        if retries > 0 { return String(localized: "Still failing after \(retries) retries") }
        return String(localized: "Didn't finish")
    }
}

struct PersonalToday: Equatable, Sendable {
    var running = 0
    var attention: [PersonalTodayRow] = []
    var items: [PersonalTodayRow] = []
    var quiet: [PersonalTodayRow] = []

    init() {}

    init(_ j: JSONValue?) {
        running = j?["running"]?.int ?? 0
        attention = (j?["attention"]?.array ?? []).compactMap(PersonalTodayRow.init)
        items = (j?["items"]?.array ?? []).compactMap(PersonalTodayRow.init)
        quiet = (j?["quiet"]?.array ?? []).compactMap(PersonalTodayRow.init)
    }

    var isEmpty: Bool { attention.isEmpty && items.isEmpty }
}

extension BinyAPI {
    /// `days` whole days ending with `date` (the phone's own day). nil when
    /// the Mac's Biny predates the page (404).
    func personalToday(date: Date, days: Int) async throws -> PersonalToday? {
        let tz = TimeZone.current.secondsFromGMT(for: date) / 60
        let r = try await backend.get("/api/personal/today" + Self.query([
            ("date", TodaySpan.day(date)), ("days", String(days)), ("tz", String(tz)),
        ]))
        if r.status == 404 { return nil }
        return PersonalToday(try check(r).json)
    }
}

enum TodaySpan: Hashable, CaseIterable {
    case today, yesterday, earlier

    /// The last day it covers, and how many days back from there.
    func window(now: Date = .now) -> (date: Date, days: Int) {
        let cal = Calendar.current
        switch self {
        case .today: return (now, 1)
        case .yesterday: return (cal.date(byAdding: .day, value: -1, to: now) ?? now, 1)
        case .earlier: return (cal.date(byAdding: .day, value: -2, to: now) ?? now, 7)
        }
    }

    var title: String {
        switch self {
        case .today: String(localized: "Today")
        case .yesterday: String(localized: "Yesterday")
        case .earlier: String(localized: "Earlier")
        }
    }

    var empty: LocalizedStringKey {
        switch self {
        case .today: "Nothing yet today"
        case .yesterday: "Nothing yesterday"
        case .earlier: "Nothing in these days"
        }
    }

    static func day(_ d: Date) -> String {
        let c = Calendar.current.dateComponents([.year, .month, .day], from: d)
        return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }
}

@MainActor @Observable
final class PersonalTodayModel {
    var span: TodaySpan = .today
    private(set) var pages: [TodaySpan: PersonalToday] = [:]
    var needsMacUpdate = false
    var error: String?

    var page: PersonalToday? { pages[span] }

    func load(_ api: BinyAPI?) async {
        guard let api else { return }
        let span = self.span
        let w = span.window()
        do {
            if let page = try await api.personalToday(date: w.date, days: w.days) {
                pages[span] = page
                needsMacUpdate = false
            } else {
                needsMacUpdate = true
            }
            error = nil
        } catch {
            if error.isCancellation { return }
            if pages[span] == nil { self.error = error.localizedDescription }
        }
    }

    #if DEBUG
    func devSeed(_ page: PersonalToday) {
        pages = [.today: page]
    }
    #endif
}


/// The day as a letterbox, not a log: the date it is and what came of it,
/// what waits for the user first (the one thing marked), then the day's
/// output by the part of the day it came in, and the runs with nothing to
/// say folded into a card of their own. Every card is the same glass, the
/// same corner, the same inset; rows are one height and their hairlines
/// start under the text, never at the card's edge.
struct TodayView: View {
    @AppEnvironment private var app
    let model: PersonalTodayModel
    var open: (PersonalTodayRow) -> Void
    @State private var showQuiet = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: TodayMetrics.sectionGap) {
                TodayHead(model: model)
                content
            }
            .padding(.horizontal, Theme.Spacing.gutter)
            .padding(.top, 14)
            .padding(.bottom, 40)
            .frame(maxWidth: Theme.Spacing.readable)
            .frame(maxWidth: .infinity)
            .animation(Motion.snappy, value: model.page)
            .animation(Motion.snappy, value: showQuiet)
        }
        .scrollIndicators(.hidden)
        .refreshable { await model.load(app.api) }
        // A run starting, waiting or ending ticks personalTick: the page follows.
        .task(id: LoadKey(span: model.span, online: app.status.isOnline, tick: app.personalTick)) {
            #if DEBUG
            if ProcessInfo.processInfo.environment["BINY_DEV_TODAY"] != nil { return }
            #endif
            guard app.status.isOnline else { return }
            await model.load(app.api)
        }
        .onChange(of: model.span) { _, _ in showQuiet = false }
    }

    private struct LoadKey: Equatable { let span: TodaySpan; let online: Bool; let tick: Int }

    @ViewBuilder
    private var content: some View {
        if model.needsMacUpdate {
            TodayEmpty(symbol: "arrow.down.circle", title: Text("Update Biny on your Mac"))
        } else if let page = model.page {
            if !page.attention.isEmpty {
                section(TodaySectionHeader(title: Text("Needs you"), count: page.attention.count), rows: page.attention)
            }
            if page.isEmpty {
                TodayEmpty(symbol: "tray", title: Text(model.span.empty))
            } else if model.span == .earlier {
                ForEach(Self.byDay(page.items), id: \.day) { group in
                    section(TodaySectionHeader(title: Text(group.day.formatted(.dateTime.month().day().weekday()))), rows: group.rows)
                }
            } else {
                ForEach(Self.byPartOfDay(page.items), id: \.part) { group in
                    section(TodaySectionHeader(title: Text(group.part.title)), rows: group.rows)
                }
            }
            if !page.quiet.isEmpty { quiet(page.quiet) }
        } else if let error = model.error {
            TodayEmpty(symbol: "wifi.exclamationmark", title: Text(verbatim: error))
        } else {
            VStack(alignment: .leading, spacing: 8) {
                RoundedRectangle(cornerRadius: 4, style: .continuous)
                    .fill(Theme.Personal.glassLight)
                    .frame(width: 64, height: 10)
                    .padding(.leading, TodayMetrics.inset)
                TodayCard {
                    ForEach(0..<3, id: \.self) { i in
                        HStack(spacing: TodayMetrics.iconGap) {
                            RoundedRectangle(cornerRadius: 9, style: .continuous).fill(Theme.Personal.well)
                                .frame(width: TodayMetrics.icon, height: TodayMetrics.icon)
                            VStack(alignment: .leading, spacing: 7) {
                                Capsule().fill(Theme.Personal.well).frame(width: 120, height: 10)
                                Capsule().fill(Theme.Personal.well).frame(maxWidth: .infinity).frame(height: 9)
                            }
                        }
                        .padding(.vertical, TodayMetrics.rowPad)
                        .overlay(alignment: .bottom) { if i < 2 { TodayHairline() } }
                    }
                }
            }
        }
    }

    private func section(_ header: TodaySectionHeader, rows: [PersonalTodayRow]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            header
            TodayCard { rowList(rows) }
        }
    }

    private func rowList(_ rows: [PersonalTodayRow], dim: Bool = false) -> some View {
        ForEach(Array(rows.enumerated()), id: \.element.id) { i, row in
            TodayRowView(row: row, dim: dim) { open(row) }
                .overlay(alignment: .bottom) { if i < rows.count - 1 { TodayHairline() } }
        }
    }

    /// "2 more with nothing to report": its own card, the rows opening
    /// inside it under a hairline.
    private func quiet(_ rows: [PersonalTodayRow]) -> some View {
        TodayCard {
            Button {
                Haptics.selection()
                showQuiet.toggle()
            } label: {
                HStack(spacing: TodayMetrics.iconGap) {
                    TodayIcon(symbol: "moon.zzz", tint: Theme.Personal.muted, tinted: false)
                    Text("\(rows.count) more with nothing to report")
                        .font(.system(size: 15, weight: .medium))
                        .foregroundStyle(Theme.Personal.muted)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Image(systemName: "chevron.down")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(Theme.Personal.muted)
                        .rotationEffect(.degrees(showQuiet ? 180 : 0))
                }
                .padding(.vertical, TodayMetrics.rowPad)
                .contentShape(Rectangle())
            }
            .buttonStyle(.pressableRow)
            .accessibilityAddTraits(showQuiet ? .isSelected : [])
            if showQuiet {
                TodayHairline()
                rowList(rows, dim: true)
                    .transition(.opacity)
            }
        }
    }

    private static func byDay(_ rows: [PersonalTodayRow]) -> [(day: Date, rows: [PersonalTodayRow])] {
        var out: [(day: Date, rows: [PersonalTodayRow])] = []
        for r in rows {
            let day = Calendar.current.startOfDay(for: r.at ?? .distantPast)
            if let i = out.firstIndex(where: { $0.day == day }) { out[i].rows.append(r) } else { out.append((day, [r])) }
        }
        return out
    }

    /// Newest first, as the rows come: Evening, Afternoon, Morning, Late night.
    static func byPartOfDay(_ rows: [PersonalTodayRow]) -> [(part: PartOfDay, rows: [PersonalTodayRow])] {
        var out: [(part: PartOfDay, rows: [PersonalTodayRow])] = []
        for r in rows {
            let part = PartOfDay(r.at ?? .now)
            if let i = out.firstIndex(where: { $0.part == part }) { out[i].rows.append(r) } else { out.append((part, [r])) }
        }
        return out
    }
}

enum PartOfDay: Int, Hashable {
    case night, morning, afternoon, evening

    init(_ d: Date) {
        switch Calendar.current.component(.hour, from: d) {
        case 0..<6: self = .night
        case 6..<12: self = .morning
        case 12..<18: self = .afternoon
        default: self = .evening
        }
    }

    var title: LocalizedStringKey {
        switch self {
        case .night: "Late night"
        case .morning: "Morning"
        case .afternoon: "Afternoon"
        case .evening: "Evening"
        }
    }
}

/// One measure for every card and row on the page.
enum TodayMetrics {
    static let radius: CGFloat = 20
    /// A card's side inset, and the section headers' indent to match it.
    static let inset: CGFloat = 14
    static let icon: CGFloat = 30
    static let iconGap: CGFloat = 12
    static let rowPad: CGFloat = 12
    static let sectionGap: CGFloat = 22
}

/// The date the page is about and what came of it, the span switch beside it.
private struct TodayHead: View {
    let model: PersonalTodayModel

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .center, spacing: 12) {
                headline
                Spacer(minLength: 0)
                TodaySpanSwitch(span: Bindable(model).span)
            }
            VStack(alignment: .leading, spacing: 12) {
                headline
                TodaySpanSwitch(span: Bindable(model).span)
            }
        }
        .padding(.horizontal, 4)
    }

    private var headline: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(verbatim: title)
                .font(.system(size: 22, weight: .semibold))
                .tracking(-0.4)
                .foregroundStyle(Theme.Personal.ink)
                .lineLimit(1)
                .contentTransition(.opacity)
            Text(verbatim: tally)
                .font(.system(size: 13, weight: .medium))
                .foregroundStyle(Theme.Personal.mutedOnPage)
                .lineLimit(1)
                .contentTransition(.opacity)
        }
        .fixedSize()
        .accessibilityElement(children: .combine)
    }

    private var title: String {
        let w = model.span.window()
        if model.span == .earlier {
            let from = Calendar.current.date(byAdding: .day, value: -(w.days - 1), to: w.date) ?? w.date
            return (from..<w.date).formatted(.interval.month(.abbreviated).day())
        }
        return w.date.formatted(.dateTime.month(.abbreviated).day().weekday(.abbreviated))
    }

    /// "1 waiting on you · 4 done · 1 in progress"; blank while loading.
    private var tally: String {
        guard let page = model.page else { return " " }
        var parts: [String] = []
        if !page.attention.isEmpty { parts.append(String(localized: "\(page.attention.count) waiting on you")) }
        parts.append(String(localized: "\(page.items.count) done"))
        if page.running > 0 { parts.append(String(localized: "\(page.running) in progress")) }
        return parts.joined(separator: " · ")
    }
}

/// Today | Yesterday | Earlier: a slim glass segmented control, as wide as
/// its words.
private struct TodaySpanSwitch: View {
    @Binding var span: TodaySpan
    @Namespace private var chip

    var body: some View {
        HStack(spacing: 0) {
            ForEach(TodaySpan.allCases, id: \.self) { s in
                let on = span == s
                Button {
                    guard !on else { return }
                    Haptics.selection()
                    withAnimation(Motion.snappy) { span = s }
                } label: {
                    Text(s.title)
                        .font(.system(size: 13, weight: on ? .semibold : .medium))
                        .foregroundStyle(on ? Theme.Personal.ink : Theme.Personal.muted)
                        .padding(.horizontal, 12)
                        .frame(height: 28)
                        .background {
                            if on {
                                Capsule().fill(Theme.Personal.chip)
                                    .overlay { Capsule().strokeBorder(Theme.Personal.chipEdge, lineWidth: 0.5) }
                                    .matchedGeometryEffect(id: "chip", in: chip)
                            }
                        }
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(on ? .isSelected : [])
            }
        }
        .padding(2)
        .personalGlass(Capsule(), .light)
        .fixedSize()
    }
}

/// A section's name over its card, set in from the card's edge like the
/// rows under it; Needs you carries its count.
private struct TodaySectionHeader: View {
    let title: Text
    var count: Int? = nil

    var body: some View {
        HStack(spacing: 6) {
            title
                .font(.system(size: 13, weight: .semibold))
                .tracking(0.2)
                .foregroundStyle(count == nil ? Theme.Personal.mutedOnPage : Theme.Personal.ink)
            if let count {
                Text(verbatim: "\(count)")
                    .font(.system(size: 11, weight: .bold).monospacedDigit())
                    .foregroundStyle(Theme.Personal.onPrimary)
                    .padding(.horizontal, 6)
                    .frame(minWidth: 18, minHeight: 18)
                    .background(Theme.Personal.ochre, in: Capsule())
            }
        }
        .padding(.leading, TodayMetrics.inset)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }
}

private struct TodayCard<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        VStack(spacing: 0) { content }
            .padding(.horizontal, TodayMetrics.inset)
            .frame(maxWidth: .infinity, alignment: .leading)
            .personalGlass(RoundedRectangle(cornerRadius: TodayMetrics.radius, style: .continuous))
    }
}

/// A rule between rows: from under the text to the card's inset.
private struct TodayHairline: View {
    var body: some View {
        Rectangle().fill(Theme.Personal.hairline).frame(height: 0.5)
            .padding(.leading, TodayMetrics.icon + TodayMetrics.iconGap)
    }
}

private struct TodayIcon: View {
    let symbol: String
    let tint: Color
    let tinted: Bool

    var body: some View {
        Image(systemName: symbol)
            .font(.system(size: 13, weight: .semibold))
            .foregroundStyle(tinted ? tint : Theme.Personal.muted)
            .frame(width: TodayMetrics.icon, height: TodayMetrics.icon)
            .background(tinted ? tint.opacity(0.14) : Theme.Personal.well, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
            .accessibilityHidden(true)
    }
}

/// Empty, loading failed, or the Mac too old: still a card, never bare text.
private struct TodayEmpty: View {
    let symbol: String
    let title: Text

    var body: some View {
        TodayCard {
            VStack(spacing: 10) {
                Image(systemName: symbol)
                    .font(.system(size: 24, weight: .regular))
                    .foregroundStyle(Theme.Personal.muted.opacity(0.8))
                title
                    .font(.system(size: 15, weight: .medium))
                    .foregroundStyle(Theme.Personal.muted)
                    .multilineTextAlignment(.center)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 32)
        }
    }
}

/// One run: what it was and when, then one line of what came of it (or,
/// when it waits on the user, a small mark and a word saying so), and the
/// files it sent.
private struct TodayRowView: View {
    let row: PersonalTodayRow
    var dim = false
    let open: () -> Void

    private var opens: Bool { row.messageId != nil || row.herdrPaneId != nil || row.runThreadId != nil }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button {
                guard opens else { return }
                open()
            } label: {
                HStack(alignment: .top, spacing: TodayMetrics.iconGap) {
                    TodayIcon(symbol: row.symbol, tint: row.tint, tinted: row.statusLabel != nil)
                    VStack(alignment: .leading, spacing: 3) {
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            Text(row.title.isEmpty ? row.kindLabel : row.title)
                                .font(.system(size: 15, weight: .medium))
                                .foregroundStyle(Theme.Personal.ink)
                                .lineLimit(1)
                                .frame(maxWidth: .infinity, alignment: .leading)
                            if let at = row.at {
                                Text(at.formatted(date: .omitted, time: .shortened))
                                    .font(.system(size: 12, weight: .medium).monospacedDigit())
                                    .foregroundStyle(Theme.Personal.muted.opacity(0.85))
                                    .lineLimit(1)
                                    .layoutPriority(1)
                            }
                        }
                        detail
                            .font(.system(size: 14))
                            .foregroundStyle(Theme.Personal.muted)
                            .lineLimit(1)
                            .truncationMode(.tail)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
                .padding(.vertical, TodayMetrics.rowPad)
                .contentShape(Rectangle())
            }
            .buttonStyle(.pressableRow)
            .disabled(!opens)
            if !row.files.isEmpty { files.padding(.bottom, TodayMetrics.rowPad) }
        }
        .opacity(dim ? 0.62 : 1)
    }

    /// "⚠︎ Failed · Rate limited": the mark in the row's colour, the words grey.
    private var detail: Text {
        guard let label = row.statusLabel else { return Text(verbatim: row.detail) }
        return Text(Image(systemName: row.statusSymbol)).font(.system(size: 11, weight: .semibold)).foregroundColor(row.tint)
            + Text(verbatim: " " + label).fontWeight(.medium)
            + Text(verbatim: "  ·  " + row.detail)
    }

    /// Up to three, the rest as "+N": a row stays a row.
    private var files: some View {
        let shown = row.files.prefix(3)
        return ViewThatFits(in: .horizontal) {
            chips(Array(shown), more: row.files.count - shown.count)
            chips(Array(shown.prefix(2)), more: row.files.count - min(2, shown.count))
            chips(Array(shown.prefix(1)), more: row.files.count - 1)
        }
        .padding(.leading, TodayMetrics.icon + TodayMetrics.iconGap)
    }

    private func chips(_ list: [EndResource], more: Int) -> some View {
        HStack(spacing: 6) {
            ForEach(list) { f in
                if let route = f.route {
                    SentFileCard(name: f.name, route: route, compact: true)
                }
            }
            if more > 0 {
                Text("+\(more)")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(Theme.Personal.muted)
                    .padding(.horizontal, 8)
                    .frame(height: 28)
                    .background(Theme.Personal.well, in: Capsule())
            }
        }
        .fixedSize()
    }
}
