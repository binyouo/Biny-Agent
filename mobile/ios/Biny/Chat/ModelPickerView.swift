// The model sheet: a plain, searchable list (favorites, then providers).
// The model in use sits in a soft highlight with its thinking level beside
// it — a dot meter and the level's name — and the level opens its own page
// with a dot slider, the way Claude's app keeps effort next to the model
// instead of a segmented row above the whole list. It also sits pinned at
// the top, so the level can be changed without finding the model in a long
// list, and picking a model that thinks goes straight to its level
// (Discord: jym, watsonldac).

import SwiftUI

struct ModelPickerView: View {
    @AppEnvironment private var app
    @Environment(\.dismiss) private var dismiss
    /// The open chat, when there is one: picking then switches that chat,
    /// not just the default for new chats.
    var threadId: String? = nil
    var threadModel: String? = nil
    /// The open chat's own thinking level; picking one switches that chat.
    var threadEffort: String? = nil
    /// The open chat's own Fast choice (nil: never chosen).
    var threadFast: Bool? = nil
    @State private var query = ""
    @State private var effortOverride: String?
    @State private var fastOverride: Bool?
    /// The model picked while the sheet is open (it then shows its level).
    @State private var picked: String?
    @State private var path: [EffortRoute] = []

    struct EffortRoute: Hashable {}

    /// Favorites first (as starred on the Mac), then providers A→Z. A starred
    /// model also stays in its provider's section, like the Mac picker.
    private var grouped: [(key: String, title: String, models: [ModelInfo])] {
        let q = query.trimmingCharacters(in: .whitespaces).lowercased()
        let filtered = q.isEmpty ? app.models : app.models.filter { $0.name.lowercased().contains(q) || $0.modelId.lowercased().contains(q) || $0.providerName.lowercased().contains(q) }
        let byId = Dictionary(filtered.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        let favorites = app.settings.favoriteModels.compactMap { byId[$0] }
        let dict = Dictionary(grouping: filtered, by: \.providerName)
        let providers = dict.keys.sorted().map { (key: "provider:\($0)", title: $0, models: dict[$0]!) }
        var groups = favorites.isEmpty ? providers : [(key: "favorites", title: String(localized: "Favorites"), models: favorites)] + providers
        if q.isEmpty, let s = selected {
            groups.insert((key: "current", title: String(localized: "Current"), models: [s]), at: 0)
        }
        return groups
    }

    private var currentId: String? { picked ?? threadModel ?? app.selectedModel }
    private var selected: ModelInfo? { app.models.first { $0.id == currentId } }
    private var effort: String { effortOverride ?? threadEffort ?? app.reasoningEffort ?? "medium" }

    /// Fast as the next turn sends it: the chat's choice, else the last one
    /// made, else the model's own default tier.
    private var fastOn: Bool { fastOverride ?? threadFast ?? app.fastMode ?? (selected?.fastByDefault ?? false) }

    private func setFast(_ on: Bool) {
        guard on != fastOn else { return }
        Haptics.selection()
        fastOverride = on
        app.fastMode = on
        if let threadId { Task { await app.setThreadFast(threadId, to: on) } }
    }

    private func setEffort(_ level: String) {
        guard level != effort else { return }
        Haptics.selection()
        effortOverride = level
        app.reasoningEffort = level
        if let threadId { Task { await app.setThreadEffort(threadId, to: level) } }
    }

    var body: some View {
        let shared = Self.sharedNames(app.models)
        NavigationStack(path: $path) {
            List {
                ForEach(grouped, id: \.key) { group in
                    Section {
                        ForEach(group.models) { m in
                            row(m, inGroup: group.key, shared: shared)
                        }
                        // Fast sits under the model in use, the way the
                        // Mac's composer offers it (Discord: Blues).
                        if group.key == "current", selected?.fast == true {
                            fastRow
                        }
                    } header: {
                        Text(group.title)
                            .font(.footnote.weight(.medium))
                            .foregroundStyle(Theme.Text.secondary)
                            .textCase(nil)
                    }
                }
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .background(Theme.Surface.background)
            .contentMargins(.top, 4, for: .scrollContent)
            .searchable(text: $query, prompt: "Search models")
            .navigationTitle("Model")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button { dismiss() } label: { Image(systemName: "xmark") }
                        .accessibilityLabel("Close")
                }
            }
            .navigationDestination(for: EffortRoute.self) { _ in
                if let s = selected {
                    EffortPage(model: s.name, levels: Self.levels(s), selection: effort, onSelect: setEffort,
                               fast: s.fast ? Binding(get: { fastOn }, set: { setFast($0) }) : nil, done: { dismiss() })
                }
            }
        }
        .task {
            await app.refreshModels()
            await app.refreshSettings()
        }
        .presentationDetents([.medium, .large])
        // A swipe up on the list at half height grows the sheet rather
        // than scrolling the list under a sheet that springs back
        // (Discord: Been, "往上滑…弹一下").
        .presentationContentInteraction(.resizes)
        .presentationDragIndicator(.visible)
        #if DEBUG
        .onAppear {
            if ProcessInfo.processInfo.environment["BINY_DEV_MODELS_EFFORT"] != nil { path = [EffortRoute()] }
        }
        #endif
    }

    /// The model in use: highlighted, with its level beside it. A favorite is
    /// listed twice (Favorites and its provider); only the first one is
    /// highlighted, so the eye lands once.
    @ViewBuilder
    private func row(_ m: ModelInfo, inGroup key: String, shared: Set<String>) -> some View {
        let isCurrent = m.id == currentId && (key == grouped.first(where: { $0.models.contains(m) })?.key)
        let text = Self.rowText(m, shared: shared)
        HStack(spacing: 10) {
            Button {
                guard m.id != currentId else {
                    if m.reasoning { path = [EffortRoute()] }
                    return
                }
                app.selectedModel = m.id
                if let threadId { Task { await app.setThreadModel(threadId, to: m.id) } }
                Haptics.selection()
                guard m.reasoning else { return dismiss() }
                // A model that thinks: its level next, so a switch and a
                // level are one trip, not a second visit to the sheet.
                picked = m.id
                let levels = Self.levels(m)
                if !levels.contains(effort) {
                    setEffort(levels.contains("medium") ? "medium" : levels[levels.count / 2])
                }
                path = [EffortRoute()]
            } label: {
                VStack(alignment: .leading, spacing: 1) {
                    Text(text.title)
                        .font(.body.weight(isCurrent ? .semibold : .regular))
                        .foregroundStyle(Theme.Text.primary)
                        .lineLimit(2)
                    if let detail = text.detail {
                        Text(detail)
                            .font(.caption)
                            .foregroundStyle(Theme.Text.secondary)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }
                }
                .padding(.vertical, text.detail == nil ? 0 : 5)
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(m.id == currentId ? .isSelected : [])
            if isCurrent, m.reasoning {
                Button { path = [EffortRoute()] } label: {
                    HStack(spacing: 8) {
                        EffortMeter(levels: Self.levels(m), selection: effort)
                        Text(Self.label(effort))
                            .font(.subheadline)
                            .foregroundStyle(Theme.Text.secondary)
                        Image(systemName: "chevron.right")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(Theme.Text.tertiary)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Text("Thinking"))
                .accessibilityValue(Text(Self.label(effort)))
                .accessibilityIdentifier("modelEffort")
            }
        }
        .padding(.horizontal, 14)
        .frame(minHeight: 48)
        .background {
            if isCurrent {
                RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Theme.Surface.inlineCode)
            }
        }
        .listRowInsets(EdgeInsets(top: 1, leading: 8, bottom: 1, trailing: 8))
        .listRowSeparator(.hidden)
        .listRowBackground(Color.clear)
    }

    private var fastRow: some View {
        Toggle(isOn: Binding(get: { fastOn }, set: { setFast($0) })) {
            Text("Fast")
                .font(.body)
                .foregroundStyle(Theme.Text.primary)
        }
        .toggleStyle(.binySwitch)
        .padding(.horizontal, 14)
        .frame(minHeight: 44)
        .listRowInsets(EdgeInsets(top: 1, leading: 8, bottom: 1, trailing: 8))
        .listRowSeparator(.hidden)
        .listRowBackground(Color.clear)
        .accessibilityIdentifier("modelFast")
    }

    /// What a row says: the model's name and, under it, what tells it from
    /// another of the same name. A router like Magpie lists one model from
    /// several vendors: its "<name> · <source>" label lost the source to the
    /// row's one line, and two models of one name read as the same row
    /// (X: @iamforu_). The source goes on its own line, and a name its
    /// provider lists twice shows the model's id there too.
    static func rowText(_ m: ModelInfo, shared: Set<String>) -> (title: String, detail: String?) {
        var title = m.name
        var detail: String?
        if let r = m.name.range(of: " · "), r.lowerBound > m.name.startIndex {
            title = String(m.name[..<r.lowerBound])
            detail = String(m.name[r.upperBound...]).trimmingCharacters(in: .whitespaces)
        }
        if shared.contains(sharedKey(m)), m.modelId != title {
            detail = detail.map { "\($0) · \(m.modelId)" } ?? m.modelId
        }
        if detail?.isEmpty == true || detail == title { detail = nil }
        return (title, detail)
    }

    /// The names a provider lists for more than one model.
    static func sharedNames(_ models: [ModelInfo]) -> Set<String> {
        var seen = Set<String>(), shared = Set<String>()
        for m in models where !seen.insert(sharedKey(m)).inserted { shared.insert(sharedKey(m)) }
        return shared
    }

    private static func sharedKey(_ m: ModelInfo) -> String { m.providerId + "\u{1}" + m.name }

    static func levels(_ m: ModelInfo) -> [String] {
        m.reasoningLevels.isEmpty ? ["low", "medium", "high"] : m.reasoningLevels
    }

    static func label(_ level: String) -> String {
        switch level {
        case "none", "off": String(localized: "Off")
        case "minimal": String(localized: "Minimal")
        case "low": String(localized: "Low")
        case "medium": String(localized: "Medium")
        case "high": String(localized: "High")
        case "xhigh": String(localized: "Extra high")
        case "max": String(localized: "Max")
        case "ultra": String(localized: "Ultra")
        case "persistent": String(localized: "Persistent")
        default: level.capitalized
        }
    }
}

/// A row of dots, lit up to the level in use: how hard the model thinks,
/// read at a glance.
private struct EffortMeter: View {
    let levels: [String]
    let selection: String

    var body: some View {
        let at = levels.firstIndex(of: selection) ?? 0
        HStack(spacing: 3) {
            ForEach(levels.indices, id: \.self) { i in
                Capsule()
                    .fill(i <= at ? Theme.Text.primary : Theme.Text.tertiary.opacity(0.45))
                    .frame(width: i == at ? 12 : 5, height: 5)
            }
        }
        .animation(Motion.snappy, value: at)
        .accessibilityHidden(true)
    }
}

/// The thinking level, on its own page: the level's name over a dot slider
/// (tap a dot or slide along it), and one line on what it costs.
private struct EffortPage: View {
    let model: String
    let levels: [String]
    let onSelect: (String) -> Void
    /// Fast, for a model that has it: picking a model that thinks lands
    /// here, so its Fast switch is here too, as in the Mac's thinking
    /// popover (Discord: tangcuyu).
    let fast: Binding<Bool>?
    let done: () -> Void
    @State private var current: String

    init(model: String, levels: [String], selection: String, onSelect: @escaping (String) -> Void, fast: Binding<Bool>? = nil, done: @escaping () -> Void) {
        self.model = model
        self.levels = levels
        self.onSelect = onSelect
        self.fast = fast
        self.done = done
        _current = State(initialValue: levels.contains(selection) ? selection : (levels.first ?? selection))
    }

    var body: some View {
        VStack(spacing: 20) {
            VStack(spacing: 2) {
                Text("Recommended")
                    .font(.caption)
                    .foregroundStyle(Theme.Text.secondary)
                    .opacity(current == "medium" ? 1 : 0)
                Text(ModelPickerView.label(current))
                    .font(.title3.weight(.semibold))
                    .foregroundStyle(Theme.Text.primary)
                    .contentTransition(.numericText())
            }
            EffortSlider(levels: levels, selection: Binding(get: { current }, set: { l in
                withAnimation(Motion.snappy) { current = l }
                onSelect(l)
            }))
            Text("Higher levels think longer before answering: better on hard problems, slower, and they use more of your usage.")
                .font(.footnote)
                .foregroundStyle(Theme.Text.secondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 12)
            if let fast {
                Toggle(isOn: fast) {
                    Text("Fast")
                        .font(.body)
                        .foregroundStyle(Theme.Text.primary)
                }
                .toggleStyle(.binySwitch)
                .frame(minHeight: 44)
                .padding(.top, 8)
                .accessibilityIdentifier("effortFast")
            }
            Spacer()
        }
        .padding(.horizontal, 24)
        .padding(.top, 28)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.Surface.background)
        .navigationTitle(model)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button(action: done) { Image(systemName: "checkmark") }
                    .accessibilityLabel("Done")
                    .accessibilityIdentifier("effortDone")
            }
        }
    }
}

/// A track of evenly spaced stops with a dark pill from the start to the
/// one chosen. A tap lands on the nearest stop; a drag walks across them.
private struct EffortSlider: View {
    let levels: [String]
    @Binding var selection: String
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private let height: CGFloat = 44

    var body: some View {
        GeometryReader { geo in
            let n = max(levels.count, 1)
            let slot = geo.size.width / CGFloat(n)
            let at = levels.firstIndex(of: selection) ?? 0
            ZStack(alignment: .leading) {
                Capsule().fill(Theme.Surface.inlineCode)
                Capsule().fill(Theme.Personal.primary)
                    .frame(width: slot * CGFloat(at + 1))
                ForEach(levels.indices, id: \.self) { i in
                    Circle()
                        .fill(i <= at ? Theme.Personal.onPrimary : Theme.Text.secondary)
                        .frame(width: i == at ? 7 : 5, height: i == at ? 7 : 5)
                        .position(x: slot * (CGFloat(i) + 0.5), y: height / 2)
                }
            }
            .frame(height: height)
            .contentShape(Capsule())
            .gesture(DragGesture(minimumDistance: 0).onChanged { v in
                let i = min(max(Int(v.location.x / slot), 0), n - 1)
                if levels.indices.contains(i), levels[i] != selection { selection = levels[i] }
            })
            .animation(reduceMotion ? nil : .timingCurve(0.23, 1, 0.32, 1, duration: 0.2), value: at)
        }
        .frame(height: height)
        .accessibilityElement()
        .accessibilityLabel(Text("Thinking"))
        .accessibilityValue(Text(ModelPickerView.label(selection)))
        .accessibilityAdjustableAction { dir in
            guard let i = levels.firstIndex(of: selection) else { return }
            switch dir {
            case .increment: if i + 1 < levels.count { selection = levels[i + 1] }
            case .decrement: if i > 0 { selection = levels[i - 1] }
            @unknown default: break
            }
        }
        .accessibilityIdentifier("effortSlider")
    }
}
