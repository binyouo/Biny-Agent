// Time in the Agents list: when each chat last moved, the sections the
// settled chats fall into by it, and the time × project grid the scrubber
// at the list's right edge opens.

import Foundation

/// The sections of the settled chats, newest first.
enum AgentTimeSection: Int, CaseIterable, Identifiable {
    case today, yesterday, week, earlier

    var id: Int { rawValue }

    var title: String {
        switch self {
        case .today: String(localized: "Today")
        case .yesterday: String(localized: "Yesterday")
        case .week: String(localized: "Previous 7 Days")
        case .earlier: String(localized: "Earlier")
        }
    }

    /// A chat with no time (a shell, or no session file) is in Earlier.
    static func of(_ date: Date?, now: Date = .now, calendar: Calendar = .current) -> AgentTimeSection {
        guard let date else { return .earlier }
        let today = calendar.startOfDay(for: now)
        if date >= today { return .today }
        if let y = calendar.date(byAdding: .day, value: -1, to: today), date >= y { return .yesterday }
        if let w = calendar.date(byAdding: .day, value: -6, to: today), date >= w { return .week }
        return .earlier
    }

    /// The list row's time: the clock today, then "Yesterday", the weekday
    /// within the week, the date after that.
    static func rowTime(_ date: Date, now: Date = .now, calendar: Calendar = .current) -> String {
        switch of(date, now: now, calendar: calendar) {
        case .today: return date.formatted(date: .omitted, time: .shortened)
        case .yesterday: return String(localized: "Yesterday")
        case .week: return date.formatted(.dateTime.weekday(.abbreviated))
        case .earlier:
            let sameYear = calendar.isDate(date, equalTo: now, toGranularity: .year)
            return sameYear ? date.formatted(.dateTime.month(.defaultDigits).day()) : date.formatted(date: .numeric, time: .omitted)
        }
    }
}

/// The scrubber's grid: a row for each stretch of time, finer near now
/// (today, yesterday, each day of the week, then each month); a column
/// for every chat, then one per project, the busiest first.
struct AgentScrubGrid: Equatable {
    struct Row: Equatable, Identifiable {
        var id: String
        var title: String
        var start: Date
        var end: Date
        func contains(_ d: Date) -> Bool { d >= start && d < end }
    }

    struct Column: Equatable, Identifiable {
        /// Nil for every project.
        var workspaceID: String?
        var title: String
        var id: String { workspaceID ?? "" }
    }

    struct Item: Equatable {
        var tabID: String
        var workspaceID: String
        var date: Date?
    }

    var rows: [Row] = []
    var columns: [Column] = []
    /// counts[row][column]
    var counts: [[Int]] = []
    /// For each row and column, the newest chat there, the one the list lands on.
    var first: [[String?]] = []

    var maxCount: Int { counts.flatMap { $0 }.max() ?? 0 }

    init() {}

    init(items: [Item], workspaces: [HerdrWorkspace], maxColumns: Int = 6, now: Date = .now, calendar: Calendar = .current) {
        let all = Self.stretches(oldest: items.compactMap(\.date).min(), hasUndated: items.contains { $0.date == nil }, now: now, calendar: calendar)
        var perSpace: [String: Int] = [:]
        for item in items { perSpace[item.workspaceID, default: 0] += 1 }
        let names = Dictionary(workspaces.map { ($0.id, $0.title) }, uniquingKeysWith: { a, _ in a })
        let spaces = perSpace.sorted { $0.value != $1.value ? $0.value > $1.value : (names[$0.key] ?? "") < (names[$1.key] ?? "") }
            .prefix(perSpace.count > 1 ? maxColumns : 0)
            .map { Column(workspaceID: $0.key, title: names[$0.key] ?? $0.key) }
        let cols = [Column(workspaceID: nil, title: String(localized: "All"))] + spaces
        var counts = Array(repeating: Array(repeating: 0, count: cols.count), count: all.count)
        var first = Array(repeating: Array<String?>(repeating: nil, count: cols.count), count: all.count)
        // Newest first, so the first chat met in a cell is its newest.
        let sorted = items.sorted { ($0.date ?? .distantPast) > ($1.date ?? .distantPast) }
        for item in sorted {
            guard let r = all.firstIndex(where: { $0.contains(item.date ?? .distantPast) }) else { continue }
            for (c, col) in cols.enumerated() where col.workspaceID == nil || col.workspaceID == item.workspaceID {
                counts[r][c] += 1
                if first[r][c] == nil { first[r][c] = item.tabID }
            }
        }
        // Stretches with no chat at all stay out: the grid is for finding.
        let kept = all.indices.filter { counts[$0][0] > 0 }
        rows = kept.map { all[$0] }
        columns = cols
        self.counts = kept.map { counts[$0] }
        self.first = kept.map { first[$0] }
    }

    /// The row in `column` nearest to `row` that has a chat: empty cells
    /// are passed over.
    func nearestFilled(row: Int, column: Int) -> Int? {
        guard !rows.isEmpty, columns.indices.contains(column) else { return nil }
        let row = min(max(row, 0), rows.count - 1)
        for d in 0..<rows.count {
            for r in [row - d, row + d] where rows.indices.contains(r) && counts[r][column] > 0 { return r }
        }
        return nil
    }

    private static func stretches(oldest: Date?, hasUndated: Bool, now: Date, calendar: Calendar) -> [Row] {
        let today = calendar.startOfDay(for: now)
        var out: [Row] = []
        func day(_ n: Int) -> Date { calendar.date(byAdding: .day, value: -n, to: today) ?? today }
        out.append(Row(id: "today", title: String(localized: "Today"), start: today, end: .distantFuture))
        out.append(Row(id: "yesterday", title: String(localized: "Yesterday"), start: day(1), end: today))
        for n in 2...6 {
            out.append(Row(id: "day\(n)", title: day(n).formatted(.dateTime.weekday(.wide)), start: day(n), end: day(n - 1)))
        }
        // Then a row per month, back to the oldest chat.
        var end = day(6)
        var monthStart = calendar.dateInterval(of: .month, for: end.addingTimeInterval(-1))?.start ?? end
        let floor = oldest ?? end
        var guardCount = 0
        while end > floor, guardCount < 120 {
            let sameYear = calendar.isDate(monthStart, equalTo: now, toGranularity: .year)
            let title = sameYear ? monthStart.formatted(.dateTime.month(.wide)) : monthStart.formatted(.dateTime.month(.abbreviated).year())
            out.append(Row(id: "m\(Int(monthStart.timeIntervalSince1970))", title: title, start: monthStart, end: end))
            end = monthStart
            monthStart = calendar.date(byAdding: .month, value: -1, to: monthStart) ?? monthStart
            guardCount += 1
        }
        if hasUndated {
            out.append(Row(id: "undated", title: String(localized: "Earlier"), start: .distantPast, end: end))
        }
        return out
    }
}
