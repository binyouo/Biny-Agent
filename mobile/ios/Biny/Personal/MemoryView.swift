// About you: what Biny remembers. A headline that says how much and when
// it is tidied, the newest things it learned as panels, the long-held
// ones as a short list, and everything behind one pill.

import SwiftUI

@MainActor @Observable
final class MemoriesModel {
    var items: [Memory] = []
    var total = 0
    var sleep: MemorySleep?
    var loaded = false
    var error: String?

    func load(_ api: BinyAPI?) async {
        guard let api else { return }
        do {
            async let page = api.memories(limit: 300)
            async let sleep = try? api.memorySleep()
            let (items, total) = try await page
            self.items = items
            self.total = total
            self.sleep = await sleep
            error = nil
        } catch {
            if !loaded { self.error = (error as? APIError)?.status == 503 ? String(localized: "Memory is off on the Mac.") : error.localizedDescription }
        }
        loaded = true
    }

    func delete(_ m: Memory, api: BinyAPI?) async {
        guard let api else { return }
        let before = (items, total)
        items.removeAll { $0.id == m.id }
        total = max(0, total - 1)
        do { try await api.deleteMemory(m.id) } catch { items = before.0; total = before.1 }
    }

    var newToday: Int {
        let cal = Calendar.current
        return items.filter { $0.createdAt.map(cal.isDateInToday) ?? false }.count
    }

    /// The newest things learned this week, for the panels.
    var recent: [Memory] {
        let week = Date().addingTimeInterval(-7 * 86_400)
        return Array(items.filter { ($0.createdAt ?? .distantPast) > week && !$0.content.contains("```") }
            .sorted { ($0.createdAt ?? .distantPast) > ($1.createdAt ?? .distantPast) }
            .prefix(2))
    }

    static func isShort(_ s: String) -> Bool {
        s.count <= 90 && !s.contains("\n") && !s.contains("```")
    }

    /// Long-held, often-used memories.
    var kept: [Memory] {
        let shown = Set(recent.map(\.id))
        // A line someone would say about themselves, not a stored document.
        let pool = items.filter { !shown.contains($0.id) && Self.isShort($0.content) }
        let permanent = pool.filter(\.permanent)
        return Array((permanent.isEmpty ? pool : permanent)
            .sorted { $0.accessCount != $1.accessCount ? $0.accessCount > $1.accessCount : ($0.createdAt ?? .distantPast) < ($1.createdAt ?? .distantPast) }
            .prefix(4))
    }
}

struct MemoryView: View {
    @AppEnvironment private var app
    @State private var model = MemoriesModel()
    @State private var showAll = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                headline
                    .padding(.horizontal, 4)
                    .padding(.bottom, 8)
                if !model.loaded {
                    ForEach(0..<2, id: \.self) { _ in
                        RoundedRectangle(cornerRadius: 24, style: .continuous)
                            .fill(Theme.Personal.glassLight)
                            .frame(height: 110)
                    }
                }
                ForEach(model.recent) { m in
                    MemoryPanel(memory: m)
                }
                if !model.kept.isEmpty {
                    KeptPanel(memories: model.kept)
                }
                if model.total > 0 {
                    Button {
                        Haptics.selection()
                        showAll = true
                    } label: {
                        HStack(spacing: 4) {
                            Text("All \(model.total.formatted())")
                            Image(systemName: "chevron.right").font(.system(size: 12, weight: .semibold))
                        }
                        .font(.system(size: 15, weight: .medium))
                        .foregroundStyle(Theme.Personal.ink)
                        .padding(.leading, 16)
                        .padding(.trailing, 12)
                        .frame(height: 40)
                        .personalGlass(Capsule(), .light)
                        .contentShape(Capsule())
                    }
                    .buttonStyle(.pressable)
                    .frame(maxWidth: .infinity)
                    .padding(.top, 4)
                }
            }
            .padding(.horizontal, Theme.Spacing.gutter)
            .padding(.top, 12)
            .padding(.bottom, 32)
        }
        .scrollIndicators(.hidden)
        .background(Theme.Personal.page.ignoresSafeArea())
        .refreshable { await model.load(app.api) }
        .task(id: app.connectionGeneration) { await model.load(app.api) }
        .navigationTitle("About You")
        .navigationBarTitleDisplayMode(.inline)
        .navigationDestination(isPresented: $showAll) { MemoryListView(model: model) }
    }

    @ViewBuilder
    private var headline: some View {
        if let error = model.error {
            TwoTone(lead: String(localized: "Nothing to show."), rest: error)
        } else if model.loaded && model.total == 0 {
            TwoTone(lead: String(localized: "Nothing remembered yet."), rest: String(localized: "Tell Biny what matters to you and it keeps it here."))
        } else if model.loaded {
            TwoTone(lead: model.total == 1 ? String(localized: "Remembers 1 thing.") : String(localized: "Remembers \(model.total.formatted()) things."), rest: tidyLine)
        } else {
            TwoTone(lead: String(localized: "About You"), rest: "")
        }
    }

    private var tidyLine: String {
        let today = model.newToday
        guard let next = model.sleep?.nextRun else {
            return today == 0 ? String(localized: "Nothing new today.") : today == 1 ? String(localized: "1 new today.") : String(localized: "\(today) new today.")
        }
        let added = today == 0 ? String(localized: "nothing new today") : today == 1 ? String(localized: "1 new today") : String(localized: "\(today) new today")
        return String(localized: "Tidied nightly at \(next.formatted(date: .omitted, time: .shortened)), \(added).")
    }
}

/// A memory as a panel: what it is about, when it was learned, and the
/// memory itself with its first sentence carrying the weight.
private struct MemoryPanel: View {
    let memory: Memory

    var body: some View {
        let look = MemoryLook.of(memory)
        let (lead, rest) = MemoryLook.split(memory.content)
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 7) {
                PersonalDot(symbol: look.symbol, tint: look.tint)
                Text(MemoryLook.header(memory, topic: look.topic))
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(Theme.Personal.muted)
                    .lineLimit(1)
            }
            TwoTone(lead: lead, rest: rest, size: 17, restColor: Theme.Personal.muted, restWeight: .medium)
                .lineLimit(5)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .personalGlass(RoundedRectangle(cornerRadius: 24, style: .continuous))
    }
}

private struct KeptPanel: View {
    let memories: [Memory]

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 7) {
                PersonalDot(symbol: "pin.fill", tint: Theme.Personal.red)
                Text("Always kept")
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(Theme.Personal.muted)
            }
            VStack(spacing: 0) {
                ForEach(Array(memories.enumerated()), id: \.element.id) { i, m in
                    Text(m.content)
                        .font(.system(size: 15))
                        .foregroundStyle(Theme.Personal.ink)
                        .lineLimit(2)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.vertical, 9)
                        .overlay(alignment: .bottom) {
                            if i < memories.count - 1 { Rectangle().fill(Theme.Personal.hairline).frame(height: 0.5) }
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
}

/// Every memory, newest first, searchable; swipe one away to forget it.
struct MemoryListView: View {
    @AppEnvironment private var app
    let model: MemoriesModel
    @State private var query = ""

    private var shown: [Memory] {
        let q = query.trimmingCharacters(in: .whitespaces)
        guard !q.isEmpty else { return model.items }
        return model.items.filter { $0.content.localizedCaseInsensitiveContains(q) || $0.tags.contains { $0.localizedCaseInsensitiveContains(q) } }
    }

    var body: some View {
        List {
            ForEach(shown) { m in
                VStack(alignment: .leading, spacing: 4) {
                    Text(m.content)
                        .font(.system(size: 16))
                        .foregroundStyle(Theme.Personal.ink)
                    Text(MemoryLook.header(m, topic: MemoryLook.of(m).topic))
                        .font(.system(size: 13))
                        .foregroundStyle(Theme.Personal.muted)
                }
                .padding(.vertical, 4)
                .listRowBackground(Theme.Personal.glass)
                .swipeActions(edge: .trailing, allowsFullSwipe: true) {
                    Button(role: .destructive) {
                        Haptics.impact(.medium)
                        Task { await model.delete(m, api: app.api) }
                    } label: { Label("Forget", systemImage: "trash") }
                }
            }
            if model.items.count < model.total && query.isEmpty {
                Text("Showing the newest \(model.items.count) of \(model.total).")
                    .font(.footnote)
                    .foregroundStyle(Theme.Personal.mutedOnPage)
                    .listRowBackground(Color.clear)
            }
        }
        .scrollContentBackground(.hidden)
        .background(Theme.Personal.page.ignoresSafeArea())
        .searchable(text: $query, prompt: "Search memories")
        .navigationTitle("Memories")
        .navigationBarTitleDisplayMode(.inline)
    }
}

enum MemoryLook {
    struct Look { let symbol: String; let tint: Color; let topic: String? }

    static func of(_ m: Memory) -> Look {
        let n = (m.tags.joined(separator: " ") + " " + m.content.prefix(120)).lowercased()
        func has(_ words: String...) -> Bool { words.contains { n.contains($0) } }
        if has("travel", "flight", "trip", "hotel", "出行", "航班", "机票", "酒店") { return Look(symbol: "airplane", tint: Theme.Personal.navy, topic: String(localized: "Travel")) }
        if has("email", "mail", "邮件") { return Look(symbol: "envelope.fill", tint: Theme.Personal.blue, topic: String(localized: "People")) }
        if has("person", "people", "colleague", "friend", "family", "mom", "wife", "husband", "同事", "朋友", "妈妈", "家人") {
            return Look(symbol: "person.fill", tint: Theme.Personal.blue, topic: String(localized: "People"))
        }
        if has("schedule", "calendar", "meeting", "birthday", "日历", "会议", "生日") { return Look(symbol: "calendar", tint: Theme.Personal.red, topic: String(localized: "Calendar")) }
        if has("code", "git", "build", "release", "testflight", "deploy", "代码", "发布") { return Look(symbol: "chevron.left.forwardslash.chevron.right", tint: Theme.Personal.graphite, topic: String(localized: "Work")) }
        if has("food", "eat", "diet", "coffee", "吃", "咖啡") { return Look(symbol: "fork.knife", tint: Theme.Personal.amber, topic: String(localized: "Food")) }
        if has("prefer", "like", "always", "never", "喜欢", "不要", "总是") { return Look(symbol: "heart.fill", tint: Theme.Personal.coral, topic: String(localized: "Preferences")) }
        return Look(symbol: "sparkle", tint: Theme.Personal.teal, topic: m.tags.first?.capitalized)
    }

    /// "Travel · Nov 2"
    static func header(_ m: Memory, topic: String?) -> String {
        let when = m.createdAt.map { Calendar.current.isDateInToday($0) ? String(localized: "Today") : $0.formatted(.dateTime.month(.abbreviated).day()) }
        return [topic, when].compactMap { $0 }.joined(separator: " · ")
    }

    /// The first sentence, and the rest.
    static func split(_ text: String) -> (String, String) {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let enders: Set<Character> = ["。", "！", "？", ".", "!", "?", "；", ";"]
        var i = t.startIndex
        while i < t.endIndex {
            let c = t[i]
            let next = t.index(after: i)
            if enders.contains(c), next < t.endIndex, c.isASCII ? t[next] == " " : true {
                let rest = t[next...].trimmingCharacters(in: .whitespaces)
                if !rest.isEmpty && t.distance(from: t.startIndex, to: next) >= 6 { return (String(t[..<next]), rest) }
            }
            i = next
        }
        return (t, "")
    }
}
