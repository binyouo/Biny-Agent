import SwiftUI

/// One model GET /api/herdr/models?agent= lists: its id (what the agent's
/// `--model` takes), the name the agent shows for it, the group it is
/// listed under (pi's provider), what its catalog says of it, and the
/// thinking levels it takes where they are its own.
struct AgentLaunchModel: Identifiable, Hashable, Sendable {
    let id: String
    var label: String?
    var group: String?
    var description: String?
    /// nil: the agent's levels; empty: a model that doesn't think.
    var efforts: [String]?
    var defaultEffort: String?

    init(id: String, label: String? = nil, group: String? = nil, description: String? = nil, efforts: [String]? = nil, defaultEffort: String? = nil) {
        self.id = id
        self.label = label
        self.group = group
        self.description = description
        self.efforts = efforts
        self.defaultEffort = defaultEffort
    }

    init?(_ j: JSONValue) {
        guard let id = j["id"]?.string, AgentLaunch.validModel(id) else { return nil }
        self.id = id
        label = Self.text(j["label"])
        group = Self.text(j["group"])
        description = Self.text(j["description"])
        efforts = j["efforts"]?.array.map { $0.compactMap(\.string).filter { !$0.isEmpty } }
        defaultEffort = Self.text(j["defaultEffort"])
    }

    /// The label, else the id.
    var name: String { label ?? id }

    private static func text(_ j: JSONValue?) -> String? {
        guard let s = j?.string?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty else { return nil }
        return s
    }
}

/// What GET /api/herdr/models says of starting an agent on a model and a
/// thinking level: the models, the levels the agent takes, and the
/// arguments that pick them (`{model}` and `{effort}` stand for the picks,
/// e.g. Codex's `["-c", "model_reasoning_effort={effort}"]`). A host that
/// says nothing of `launch` (an older Biny, or an agent with no flag for
/// it: OpenCode, Amp, Devin) leaves both templates empty, and a new chat
/// offers no pickers (desktop: herdr.AgentLaunch).
struct AgentLaunch: Equatable, Sendable {
    var models: [AgentLaunchModel] = []
    var efforts: [String] = []
    var modelArgs: [String] = []
    var effortArgs: [String] = []
    /// What the agent starts on with no flags, as its own config says;
    /// nil where the host doesn't say (an older Biny).
    var current: Current?
    /// True when fast=1 returned `current` immediately while a cold CLI
    /// model listing (e.g. `agy models`) is still running in the background.
    var loading = false
    /// Global default permission mode reported by the host ("ask" or "bypass")
    /// for supported agents; nil for older hosts.
    var defaultPermissionMode: String? = nil

    /// The model (an id or alias as the config has it: "opus",
    /// "claude-opus-5-5") and the level (lowercase); either may be unknown.
    struct Current: Equatable, Sendable {
        var model: String?
        var effort: String?

        init(model: String? = nil, effort: String? = nil) {
            self.model = model
            self.effort = effort
        }

        init?(_ j: JSONValue?) {
            guard let j, j.object != nil else { return nil }
            let text = { (v: JSONValue?) -> String? in
                guard let s = v?.string?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty else { return nil }
                return s
            }
            model = text(j["model"])
            effort = text(j["effort"])?.lowercased()
        }
    }

    init(models: [AgentLaunchModel] = [], efforts: [String] = [], modelArgs: [String] = [], effortArgs: [String] = [], current: Current? = nil, loading: Bool = false, defaultPermissionMode: String? = nil) {
        self.models = models
        self.efforts = efforts
        self.modelArgs = modelArgs.contains { $0.contains("{model}") } ? modelArgs : []
        self.effortArgs = effortArgs.contains { $0.contains("{effort}") } ? effortArgs : []
        self.current = current
        self.loading = loading
        self.defaultPermissionMode = defaultPermissionMode
    }

    /// The route's answer; an old host's `{models:[…]}` reads as no launch.
    init(_ j: JSONValue?) {
        var seen = Set<String>()
        let models = (j?["models"]?.array ?? []).compactMap(AgentLaunchModel.init).filter { seen.insert($0.id).inserted }
        let strings = { (v: JSONValue?) in (v?.array ?? []).compactMap(\.string).filter { !$0.isEmpty } }
        let launch = j?["launch"]
        let perm = j?["defaultPermissionMode"]?.string.flatMap { $0 == "ask" || $0 == "bypass" ? $0 : nil }
        self.init(models: models, efforts: strings(j?["efforts"]), modelArgs: strings(launch?["model"]), effortArgs: strings(launch?["effort"]),
                  current: Current(j?["current"]), loading: j?["loading"]?.bool == true, defaultPermissionMode: perm)
    }

    /// Applies an explicit permission mode to raw CLI args (fallback when talking to an older host).
    static func applyPermissionMode(_ mode: String?, to args: [String], agent: AgentKind) -> [String] {
        guard mode == "ask" || mode == "bypass" else { return args }
        var cleaned = args
        if agent == .claude {
            cleaned = []
            var i = 0
            while i < args.count {
                let a = args[i]
                if a == "--" {
                    cleaned.append(contentsOf: args[i...])
                    break
                }
                if a == "--permission-mode", i + 1 < args.count {
                    let v = args[i + 1].lowercased()
                    if mode == "bypass" || v == "bypasspermissions" || v == "dontask" || v == "auto" {
                        i += 2
                        continue
                    }
                    cleaned.append(a)
                    cleaned.append(args[i + 1])
                    i += 2
                    continue
                }
                if a.hasPrefix("--permission-mode=") {
                    let v = String(a.dropFirst("--permission-mode=".count)).lowercased()
                    if mode == "bypass" || v == "bypasspermissions" || v == "dontask" || v == "auto" {
                        i += 1
                        continue
                    }
                }
                if a == "--dangerously-skip-permissions" {
                    i += 1
                    continue
                }
                cleaned.append(a)
                i += 1
            }
        }
        if mode == "ask" {
            switch agent {
            case .omp:
                let hasMode = cleaned.contains { $0 == "--approval-mode" || $0.hasPrefix("--approval-mode=") }
                return hasMode ? cleaned : ["--approval-mode", "always-ask"] + cleaned
            case .devin:
                let hasMode = cleaned.contains { $0 == "--permission-mode" || $0.hasPrefix("--permission-mode=") }
                return hasMode ? cleaned : ["--permission-mode", "auto"] + cleaned
            default:
                return cleaned
            }
        }
        switch agent {
        case .claude, .agy:
            return cleaned.contains("--dangerously-skip-permissions") ? cleaned : cleaned + ["--dangerously-skip-permissions"]
        case .codex:
            return cleaned.contains("--dangerously-bypass-approvals-and-sandbox") ? cleaned : cleaned + ["--dangerously-bypass-approvals-and-sandbox"]
        case .omp:
            return cleaned.contains("--auto-approve") ? cleaned : cleaned + ["--auto-approve"]
        case .pi:
            return cleaned.contains("--approve") ? cleaned : cleaned + ["--approve"]
        case .opencode:
            return cleaned.contains("--auto") ? cleaned : cleaned + ["--auto"]
        case .grok:
            return cleaned.contains("--always-approve") ? cleaned : cleaned + ["--always-approve"]
        case .devin:
            let hasMode = cleaned.contains { $0 == "--permission-mode" || $0.hasPrefix("--permission-mode=") }
            return hasMode ? cleaned : cleaned + ["--permission-mode", "dangerous"]
        case .amp:
            return cleaned.contains("--dangerously-allow-all") ? cleaned : cleaned + ["--dangerously-allow-all"]
        }
    }

    /// Claude Code's own aliases and levels, for a running chat on a Mac
    /// that can't list them (older than the models route).
    static let claude = AgentLaunch(models: HerdrAgentSettings.models.map { AgentLaunchModel(id: $0.alias, label: $0.name) },
                                    efforts: ["low", "medium", "high", "xhigh", "max"],
                                    modelArgs: ["--model", "{model}"], effortArgs: ["--effort", "{effort}"])

    /// The listed model `id` names, its case aside.
    func listed(_ id: String) -> AgentLaunchModel? {
        model(id) ?? models.first { $0.id.caseInsensitiveCompare(id) == .orderedSame }
    }

    /// A model as the pickers name it: the label the host lists it under,
    /// else "claude-opus-5-5" as "Opus 5.5" and an id as it is.
    func name(of model: String) -> String {
        listed(model)?.name ?? HerdrAgentSettings.displayName(model)
    }

    var canPickModel: Bool { !modelArgs.isEmpty }
    /// Whether a new chat shows any picker.
    var canPick: Bool { canPickModel || !effortArgs.isEmpty }

    func model(_ id: String?) -> AgentLaunchModel? {
        guard let id else { return nil }
        return models.first { $0.id == id }
    }

    /// The levels `model` takes (nil: the agent's default model): its own
    /// where the host lists them, else the agent's; none when the agent
    /// can't be started on one.
    func efforts(for model: String?) -> [String] {
        guard !effortArgs.isEmpty else { return [] }
        let m = model != nil ? self.model(model) : current?.model.flatMap(listed)
        return m?.efforts ?? efforts
    }

    /// Whether `id` can go on the agent's command line as one word, and not
    /// be read as a flag.
    static func validModel(_ id: String) -> Bool {
        !id.isEmpty && id.count <= 200 && !id.hasPrefix("-") && !id.unicodeScalars.contains {
            CharacterSet.whitespacesAndNewlines.contains($0) || CharacterSet.controlCharacters.contains($0)
        }
    }

    /// Whether `id` can be displayed as the configured default model (allows
    /// spaces for display labels like `"Gemini 4 Neon"` while a cold catalog
    /// loads; CLI args still validate with `validModel`).
    static func validDisplayModel(_ id: String) -> Bool {
        !id.isEmpty && id.count <= 200 && !id.hasPrefix("-") && !id.unicodeScalars.contains {
            CharacterSet.newlines.contains($0) || CharacterSet.controlCharacters.contains($0)
        }
    }

    /// Normalizes `agy models`' per-level entries ("gemini-4-neon-high",
    /// "Gemini 4 Neon (High)") for a new chat's pickers: one entry per model
    /// family whose id is the base id (`--model` + `--effort` conflict on a
    /// suffixed variant id), with that family's exact levels, and `current`
    /// mapped onto that family (desktop: herdr.AgyLaunchModels).
    func agyLaunchNormalized() -> AgentLaunch {
        if models.isEmpty {
            var out = self
            if let cm = out.current?.model {
                let (base, lv) = AgentPickerState.agySplit(cm)
                out.current = Current(model: base, effort: out.current?.effort ?? lv)
            }
            return out
        }
        struct Group { var name: String; var base: String; var first: String; var ids: [String: String] = [:] }
        var groups: [Group] = []
        for m in models {
            let (name, level) = AgentPickerState.agyNameLevel(m)
            let base = AgentPickerState.agyBase(m.id)
            var i = groups.firstIndex(where: { $0.name.caseInsensitiveCompare(name) == .orderedSame })
            if i == nil {
                groups.append(Group(name: name, base: base, first: m.id))
                i = groups.count - 1
            }
            if let i, let level, groups[i].ids[level] == nil { groups[i].ids[level] = m.id }
        }
        var out = self
        let curRaw = current?.model
        let (curBase, curLv) = curRaw.map(AgentPickerState.agySplit) ?? ("", nil)
        var nextModel = curRaw
        let nextEffort = current?.effort ?? curLv
        let same = { (a: String, b: String) in a.caseInsensitiveCompare(b) == .orderedSame }
        out.models = groups.map { g in
            let id = g.ids.isEmpty ? g.first : g.base
            let levels = AgentPickerState.agyAllEfforts.filter { g.ids[$0] != nil }
            let defEffort = levels.contains("medium") ? "medium" : levels.first
            if let curRaw, same(curRaw, g.first) || same(curRaw, g.base) || same(curRaw, g.name) || same(curBase, g.base) || same(curBase, g.name) {
                nextModel = id
            }
            return AgentLaunchModel(id: id, label: g.name, efforts: levels, defaultEffort: defEffort)
        }
        if nextModel != nil || nextEffort != nil {
            out.current = Current(model: nextModel, effort: nextEffort)
        }
        return out
    }

    /// The arguments that start the agent on `model` at `effort` (nil: its
    /// default), to follow any others `agent.start` is given. A model that
    /// can't be one word, or a level the model doesn't take, is left out.
    func args(model: String?, effort: String?) -> [String] {
        var out: [String] = []
        if let model, canPickModel, Self.validModel(model) {
            out += modelArgs.map { $0.replacingOccurrences(of: "{model}", with: model) }
        }
        if let effort, efforts(for: model).contains(effort) {
            out += effortArgs.map { $0.replacingOccurrences(of: "{effort}", with: effort) }
        }
        return out
    }

    /// The models by group, groups in the order the host lists them; the
    /// ungrouped ones first, under no heading.
    var sections: [(group: String?, models: [AgentLaunchModel])] {
        var order: [String?] = []
        var by: [String?: [AgentLaunchModel]] = [:]
        for m in models {
            if by[m.group] == nil { order.append(m.group) }
            by[m.group, default: []].append(m)
        }
        if let i = order.firstIndex(where: { $0 == nil }), i > 0 { order.insert(order.remove(at: i), at: 0) }
        return order.map { ($0, by[$0] ?? []) }
    }

    /// Whether a model matches what is typed in the picker's search field.
    static func matches(_ m: AgentLaunchModel, _ query: String) -> Bool {
        let q = query.trimmingCharacters(in: .whitespaces)
        guard !q.isEmpty else { return true }
        return [m.id, m.label, m.group].contains { $0?.localizedCaseInsensitiveContains(q) == true }
    }

    /// A thinking level as the pickers say it.
    static func effortName(_ level: String) -> String {
        switch level {
        case "off": String(localized: "Off")
        case "none": String(localized: "None")
        case "minimal": String(localized: "Minimal")
        case "low": String(localized: "Low")
        case "medium": String(localized: "Medium")
        case "high": String(localized: "High")
        case "xhigh": String(localized: "Extra high")
        case "max": String(localized: "Max")
        case "ultra": String(localized: "Ultra")
        case "persistent": String(localized: "Persistent")
        case "auto": String(localized: "Auto")
        default: level.prefix(1).uppercased() + level.dropFirst()
        }
    }
}

/// The model, level, and permission mode a new chat of one agent starts on,
/// remembered per agent (UserDefaults `herdr.launch.<agent>`); nil defers to
/// the agent's own / host default.
struct AgentLaunchPick: Codable, Equatable, Sendable {
    var model: String?
    var effort: String?
    /// The model was typed in, not picked from the host's list: kept even
    /// where the host doesn't list it.
    var custom = false
    /// Remembered per-agent permission mode ("ask" or "bypass"); nil defers to the host default.
    var permissionMode: String? = nil

    static func key(_ agent: String) -> String { "herdr.launch.\(agent)" }

    static func saved(_ agent: String, in defaults: UserDefaults = .standard) -> AgentLaunchPick {
        guard let data = defaults.data(forKey: key(agent)),
              var pick = try? JSONDecoder().decode(AgentLaunchPick.self, from: data) else { return AgentLaunchPick() }
        if let pm = pick.permissionMode, pm != "ask" && pm != "bypass" { pick.permissionMode = nil }
        return pick
    }

    static func savedPermissionMode(for agent: String, in defaults: UserDefaults = .standard) -> String? {
        saved(agent, in: defaults).permissionMode
    }

    static func savePermissionMode(_ mode: String, for agent: String, in defaults: UserDefaults = .standard) {
        guard mode == "ask" || mode == "bypass", HerdrPane.permissionModeAgents.contains(agent) else { return }
        var pick = saved(agent, in: defaults)
        pick.permissionMode = mode
        pick.save(agent, in: defaults)
    }

    func save(_ agent: String, in defaults: UserDefaults = .standard) {
        if self == AgentLaunchPick() {
            defaults.removeObject(forKey: Self.key(agent))
        } else if let data = try? JSONEncoder().encode(self) {
            defaults.set(data, forKey: Self.key(agent))
        }
    }

    /// The pick as this host can take it: a remembered model only while the
    /// host still lists it (a typed one while it is one word), a level only
    /// where the model takes it.
    func applied(to launch: AgentLaunch) -> AgentLaunchPick {
        var out = self
        if let m = model {
            let keep = launch.canPickModel && (launch.model(m) != nil || (custom && AgentLaunch.validModel(m)))
            if !keep { out.model = nil; out.custom = false }
        } else {
            out.custom = false
        }
        if let e = effort, !launch.efforts(for: out.model).contains(e) { out.effort = nil }
        if let pm = permissionMode, pm != "ask" && pm != "bypass" { out.permissionMode = nil }
        return out
    }
}

/// A new chat's model and thinking level, picked before its first message
/// (the lazy page's composer, WorktreeCreatingView). The host is asked once
/// for its list; until it answers, or when it has nothing to offer,
/// nothing is shown and the agent starts on its own defaults.
@MainActor @Observable
final class AgentLaunchPicker {
    let agent: AgentKind
    private(set) var launch: AgentLaunch?
    private(set) var pick = AgentLaunchPick()
    /// Explicit per-chat permission override ("ask" or "bypass"); nil defers to the host default.
    private(set) var permissionMode: String?
    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private let load: (() async -> AgentLaunch?)?
    @ObservationIgnored private let loadFull: (() async -> AgentLaunch?)?
    @ObservationIgnored private var loading: Task<Void, Never>?
    @ObservationIgnored private var touched = false
    @ObservationIgnored private var permTouched = false

    init(agent: AgentKind, defaults: UserDefaults = .standard, launch: AgentLaunch? = nil, load: (() async -> AgentLaunch?)? = nil, loadFull: (() async -> AgentLaunch?)? = nil) {
        self.agent = agent
        self.defaults = defaults
        self.load = load
        self.loadFull = loadFull
        let savedPerm = AgentLaunchPick.savedPermissionMode(for: agent.rawValue, in: defaults)
        self.permissionMode = savedPerm
        self.pick.permissionMode = savedPerm
        if let launch { took(launch) }
    }

    /// Asks the host for its list, once (retries after a failure, and follows
    /// up once when a fast=1 cold response returns `loading == true`).
    func start() {
        guard launch == nil, loading == nil, let load else { return }
        loading = Task { [weak self] in
            defer { self?.loading = nil }
            let got = await load()
            guard let self, let got else { return }
            withAnimation(Motion.enter) { self.took(got) }
            if got.loading, let loadFull = self.loadFull, let full = await loadFull() {
                withAnimation(Motion.enter) { self.took(full) }
            }
        }
    }

    private func took(_ l: AgentLaunch) {
        let norm = agent == .agy ? l.agyLaunchNormalized() : l
        if norm.loading, let prev = launch, !prev.models.isEmpty, norm.models.isEmpty { return }
        launch = norm
        var saved = AgentLaunchPick.saved(agent.rawValue, in: defaults)
        if !permTouched {
            permissionMode = saved.permissionMode
        }
        guard !touched else {
            if !permTouched { pick.permissionMode = permissionMode }
            return
        }
        if agent == .agy, let m = saved.model, norm.model(m) == nil {
            let (base, lv) = AgentPickerState.agySplit(m)
            if norm.model(base) != nil {
                saved.model = base
                if saved.effort == nil, let lv { saved.effort = lv }
            }
        }
        var restored = saved.applied(to: norm)
        if permTouched { restored.permissionMode = permissionMode }
        pick = restored
    }

    var supportsPermissionMode: Bool { true }
    var effectivePermissionMode: String { permissionMode ?? launch?.defaultPermissionMode ?? "ask" }
    var shown: Bool { launch?.canPick == true || (supportsPermissionMode && launch?.defaultPermissionMode != nil) }
    var showsModel: Bool { launch?.canPickModel == true }
    /// The levels the picked model takes; empty hides the level picker.
    var efforts: [String] { launch?.efforts(for: pick.model) ?? [] }

    /// What the model and effort buttons and the sheet show and check. With nothing
    /// picked the agent starts on its own default, checked as the model and
    /// level that is (`current`), so the menu names what runs, never
    /// "Default"; only a computer too old to say keeps a Default row.
    var state: AgentPickerState {
        let l = launch ?? AgentLaunch()
        let current = l.current?.model.flatMap { AgentLaunch.validDisplayModel($0) ? $0 : nil }
        let defaultID = current.flatMap { l.listed($0)?.id }
        let listed = l.model(pick.model) != nil
        let runs = pick.model ?? current
        let level = pick.effort ?? defaultEffort(for: pick.model)
        return AgentPickerState(
            launch: l,
            model: pick.model == nil ? defaultID : (listed ? pick.model : nil),
            unlisted: pick.model == nil ? (defaultID == nil ? current : nil) : (listed ? nil : pick.model),
            effort: level.flatMap { efforts.contains($0) ? $0 : nil },
            efforts: efforts,
            modelName: runs.map(l.name(of:)) ?? String(localized: "Default"),
            effortName: level.map(AgentLaunch.effortName) ?? String(localized: "Default"),
            modelSet: pick.model != nil,
            effortSet: pick.effort != nil,
            defaultModel: current.map(l.name(of:)),
            defaultEffort: defaultEffort(for: pick.model).map(AgentLaunch.effortName),
            showsModel: showsModel,
            offersDefault: current == nil)
    }

    /// The level a chat on `model` (nil: the agent's default) starts on
    /// with no flag: the configured one where the model takes it, else the
    /// model's own default.
    private func defaultEffort(for model: String?) -> String? {
        guard let l = launch else { return nil }
        let levels = l.efforts(for: model)
        if let e = l.current?.effort, levels.contains(e) { return e }
        let m = model != nil ? l.model(model) : l.current?.model.flatMap(l.listed)
        return m?.defaultEffort.flatMap { levels.isEmpty || levels.contains($0) ? $0 : nil }
    }

    var modelName: String { state.modelName }
    var effortName: String { state.effortName }

    /// The arguments the picks add to `agent.start`.
    var args: [String] { launch?.args(model: pick.model, effort: pick.effort) ?? [] }

    func choose(model: String?, custom: Bool = false) {
        guard let launch else { return }
        var next = pick
        next.model = model.flatMap { AgentLaunch.validModel($0) ? $0 : nil }
        // The model the agent starts on anyway is no pick: no flag, so a
        // later change to its settings still counts.
        if let m = next.model, let c = launch.current?.model,
           m.caseInsensitiveCompare(c) == .orderedSame || launch.listed(c)?.id == m { next.model = nil }
        next.custom = next.model != nil && custom && launch.model(next.model) == nil
        // A level the new model doesn't take goes back to its default.
        if let e = next.effort, !launch.efforts(for: next.model).contains(e) { next.effort = nil }
        set(next)
    }

    func choose(effort: String?) {
        var next = pick
        next.effort = effort.flatMap { efforts.contains($0) ? $0 : nil }
        if next.effort == defaultEffort(for: pick.model) { next.effort = nil }
        set(next)
    }

    func choose(permissionMode mode: String) {
        guard supportsPermissionMode, mode == "ask" || mode == "bypass" else { return }
        permTouched = true
        permissionMode = mode
        pick.permissionMode = mode
        AgentLaunchPick.savePermissionMode(mode, for: agent.rawValue, in: defaults)
    }

    private func set(_ next: AgentLaunchPick) {
        touched = true
        var updated = next
        updated.permissionMode = permissionMode ?? AgentLaunchPick.savedPermissionMode(for: agent.rawValue, in: defaults)
        guard updated != pick else { return }
        pick = updated
        updated.save(agent.rawValue, in: defaults)
    }
}

/// What the model and effort buttons show and check, in a
/// new chat (AgentLaunchPicker.state, remembered for its start) and in a
/// running Claude Code chat (`running`, sent as `/model` and `/effort`):
/// one list, one look, whichever it is.
struct AgentPickerState: Equatable {
    var launch: AgentLaunch
    /// The listed model checked; nil: none of the list.
    var model: String?
    /// A model in use, or typed in, that the list doesn't hold: shown
    /// checked at the top of the sheet.
    var unlisted: String?
    /// The level checked; nil: the default.
    var effort: String?
    /// The levels to offer; empty hides the level chip.
    var efforts: [String]
    var modelName: String
    var effortName: String
    /// Picked, or said by the transcript: in the primary ink. A default
    /// stays quiet.
    var modelSet: Bool
    var effortSet: Bool
    /// What the Default rows run, where it is known ("Default · Opus").
    var defaultModel: String?
    var defaultEffort: String?
    var showsModel = true
    /// The sheet starts with a Default row (a new chat: no flag).
    var offersDefault = true
    /// The computer is too old to say what is in use.
    var stale = false
    /// Said under the custom model's field.
    var customNote: String?

    var defaultModelRow: String { Self.defaultName(defaultModel) }
    var defaultEffortRow: String { Self.defaultName(defaultEffort) }

    static func defaultName(_ what: String?) -> String {
        guard let what else { return String(localized: "Default") }
        return String(localized: "Default · \(what)")
    }

    /// A running Claude Code chat: what the transcript says is in use,
    /// else what the session was started with, else what Claude Code starts
    /// on; checked in the host's list, aliases the user pointed elsewhere
    /// named with what they run ("Sonnet → glm-4.6"), and the other models
    /// they configured after it.
    static func running(_ s: HerdrAgentSettings, launch: AgentLaunch?) -> AgentPickerState {
        let base = launch.flatMap { $0.canPickModel && !$0.effortArgs.isEmpty ? $0 : nil } ?? .claude
        var models = base.models.map { m -> AgentLaunchModel in
            guard let target = s.aliases[m.id.lowercased()] else { return m }
            var out = m
            out.label = "\(m.name) → \(HerdrAgentSettings.displayName(target))"
            return out
        }
        let targets = Set(s.aliases.values.map { $0.lowercased() })
        var seen = Set(models.map { $0.id.lowercased() })
        for c in s.configured where !targets.contains(c.lowercased()) && AgentLaunch.validModel(c) && seen.insert(c.lowercased()).inserted {
            let name = HerdrAgentSettings.displayName(c)
            models.append(AgentLaunchModel(id: c, label: name == c ? nil : name))
        }
        var l = base
        l.models = models
        l.current = launch?.current

        let inUse = s.current ?? launch?.current?.model
        let checked = inUse.flatMap { match($0, in: l, aliases: s.aliases) }
        let levelInUse = s.currentEffort ?? launch?.current?.effort
        let efforts = l.efforts(for: checked)
        let defaultEffort = l.model(checked)?.defaultEffort
        return AgentPickerState(
            launch: l,
            model: checked,
            unlisted: checked == nil ? inUse : nil,
            effort: ((levelInUse == "auto" ? nil : levelInUse) ?? defaultEffort).flatMap { efforts.contains($0) ? $0 : nil },
            efforts: efforts,
            modelName: inUse.map(base.name(of:)) ?? String(localized: "Default"),
            effortName: (levelInUse ?? defaultEffort).map(AgentLaunch.effortName) ?? String(localized: "Default"),
            modelSet: s.model != nil,
            effortSet: s.effort != nil,
            defaultModel: nil,
            defaultEffort: defaultEffort.map(AgentLaunch.effortName),
            offersDefault: false,
            stale: !s.known,
            customNote: String(localized: "A model ID your provider takes, such as glm-4.6. Claude Code checks it before switching."))
    }

    /// A running Antigravity (agy) chat: `agy models` lists a model once
    /// per level ("Gemini 4 Neon (High)", gemini-4-neon-high); here each
    /// model is listed once, its id the one at the level in use where it
    /// takes it (so a switch keeps the level), and its levels on the level
    /// rows. agy takes `/model <id>` and `/effort <level>` mid-chat
    /// (X: @liukaybee; desktop: herdr.AgyRunningModels).
    static func agyRunning(_ s: HerdrAgentSettings, launch: AgentLaunch?) -> AgentPickerState {
        let inUse = s.current ?? launch?.current?.model
        let levelInUse = s.currentEffort ?? launch?.current?.effort
        let (l, checked) = agyModels(launch ?? AgentLaunch(), model: inUse, effort: levelInUse)
        let efforts = checked.flatMap { l.model($0)?.efforts } ?? (levelInUse == nil ? [] : agyEfforts)
        return AgentPickerState(
            launch: l,
            model: checked,
            unlisted: checked == nil ? inUse : nil,
            effort: levelInUse.flatMap { efforts.contains($0) ? $0 : nil },
            efforts: efforts,
            modelName: checked.map(l.name(of:)) ?? inUse ?? String(localized: "Default"),
            effortName: levelInUse.map(AgentLaunch.effortName) ?? String(localized: "Default"),
            modelSet: s.model != nil,
            effortSet: s.effort != nil,
            defaultModel: nil,
            defaultEffort: nil,
            offersDefault: false,
            stale: !s.known,
            customNote: nil)
    }

    /// The levels agy's `/effort` takes, lowest first.
    static let agyEfforts = ["low", "medium", "high", "xhigh", "max"]
    /// The levels pi's `/thinking` and omp's `/effort` take.
    static let piEfforts = ["off", "minimal", "low", "medium", "high", "xhigh", "max"]
    /// The levels Codex's `/model --reasoning=` takes.
    static let codexEfforts = ["low", "medium", "high", "xhigh"]
    /// The levels Grok Build's `/effort` takes.
    static let grokEfforts = ["low", "medium", "high", "xhigh"]

    /// Whether `agent` supports direct mid-chat model/effort switching via slash commands.
    static func supportsMidChatSwitch(_ agent: String?) -> Bool {
        switchKind(agent) != nil
    }

    static func switchKind(_ agent: String?) -> AgentKind? {
        switch agent?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
        case "claude": return .claude
        case "codex": return .codex
        case "agy": return .agy
        case "pi": return .pi
        case "omp": return .omp
        case "grok": return .grok
        default: return nil
        }
    }

    static func defaultEfforts(for agent: String) -> [String] {
        switch agent.lowercased() {
        case "pi", "omp": return piEfforts
        case "codex": return codexEfforts
        case "grok": return grokEfforts
        case "agy": return agyEfforts
        default: return AgentLaunch.claude.efforts
        }
    }

    /// Whether `/model` by itself opens Biny's list: Codex and agy show
    /// theirs on the terminal only, and Biny's own holds the same models.
    static func opensPicker(_ message: String, agent: String?) -> Bool {
        (agent == "codex" || agent == "agy") && message.trimmingCharacters(in: .whitespacesAndNewlines) == "/model"
    }

    /// The mid-chat slash command to switch models for `agent`.
    static func modelCommand(agent: String, id: String?, custom: Bool) -> String? {
        let a = agent.lowercased()
        if a == "claude" {
            let arg = id ?? "default"
            if custom, !AgentLaunch.validModel(arg) { return nil }
            return "/model \(arg)"
        }
        guard let id, !id.isEmpty, (!custom || AgentLaunch.validModel(id)) else { return nil }
        if a == "omp" { return "/switch \(id)" }
        return "/model \(id)"
    }

    /// The mid-chat slash command to switch thinking effort for `agent`.
    static func effortCommand(agent: String, level: String?, currentModel: String?) -> String? {
        let a = agent.lowercased()
        if a == "claude" { return "/effort \(level ?? "auto")" }
        guard let level, !level.isEmpty else { return nil }
        switch a {
        case "pi":
            return "/thinking \(level)"
        case "codex":
            if let m = currentModel?.trimmingCharacters(in: .whitespacesAndNewlines), !m.isEmpty {
                return "/model \(m) --reasoning=\(level)"
            }
            return "/model --reasoning=\(level)"
        default:
            return "/effort \(level)"
        }
    }

    /// Matches a running model ID against `l`: exact match, else unique
    /// `"/<model>"` suffix match (handling proxy IDs like
    /// `"magpie/workbuddy-ai/deepseek-v4.1-flash"` whose transcript records
    /// `"workbuddy-ai/deepseek-v4.1-flash"`).
    static func matchInCatalog(_ model: String, in l: AgentLaunch) -> String? {
        let m = model.trimmingCharacters(in: .whitespaces)
        guard !m.isEmpty else { return nil }
        if let hit = l.listed(m) { return hit.id }
        let suffix = "/" + m.lowercased()
        var found: String?
        var multi = false
        for item in l.models where item.id.lowercased().hasSuffix(suffix) {
            if found != nil { multi = true; break }
            found = item.id
        }
        if let found, !multi { return found }
        if multi, let cur = l.current?.model, cur.lowercased().hasSuffix(suffix), let hit = l.listed(cur) {
            return hit.id
        }
        return nil
    }

    /// Unified running-chat picker state for pi, omp, codex, and grok
    /// (mirroring desktop hdc_picker.go).
    static func unifiedRunning(_ s: HerdrAgentSettings, agent: String, launch: AgentLaunch?) -> AgentPickerState {
        let l = launch ?? AgentLaunch(models: [], efforts: defaultEfforts(for: agent))
        let inUse = s.current ?? l.current?.model
        let checked = inUse.flatMap { matchInCatalog($0, in: l) }
        let levelInUse = s.currentEffort ?? l.current?.effort
        let efforts: [String]
        if let checked, let m = l.model(checked), let own = m.efforts {
            efforts = own
        } else if !l.efforts.isEmpty {
            efforts = l.efforts
        } else {
            efforts = defaultEfforts(for: agent)
        }
        return AgentPickerState(
            launch: l,
            model: checked,
            unlisted: checked == nil ? inUse : nil,
            effort: levelInUse.flatMap { efforts.contains($0) ? $0 : nil },
            efforts: efforts,
            modelName: checked.map(l.name(of:)) ?? inUse ?? String(localized: "Default"),
            effortName: levelInUse.map(AgentLaunch.effortName) ?? String(localized: "Default"),
            modelSet: s.model != nil,
            effortSet: s.effort != nil,
            defaultModel: nil,
            defaultEffort: nil,
            offersDefault: false,
            stale: !s.known,
            customNote: nil)
    }

    /// agy's list with each model once, and the entry `model` (a name,
    /// "Gemini 4 Neon", or an id, "gemini-4-neon") is.
    static func agyModels(_ l: AgentLaunch, model: String?, effort: String?) -> (AgentLaunch, String?) {
        struct Group { var name: String; var base: String; var first: String; var ids: [String: String] = [:] }
        var groups: [Group] = []
        for m in l.models {
            let (name, level) = agyNameLevel(m)
            var i = groups.firstIndex(where: { $0.name.caseInsensitiveCompare(name) == .orderedSame })
            if i == nil {
                groups.append(Group(name: name, base: agyBase(m.id), first: m.id))
                i = groups.count - 1
            }
            if let i, let level, groups[i].ids[level] == nil { groups[i].ids[level] = m.id }
        }
        var out = l
        var checked: String?
        out.models = groups.map { g in
            let id = effort.flatMap { g.ids[$0] } ?? g.ids["high"] ?? g.first
            let entry = AgentLaunchModel(id: id, label: g.name, efforts: agyEfforts.filter { g.ids[$0] != nil })
            let same = { (a: String, b: String) in a.caseInsensitiveCompare(b) == .orderedSame }
            if checked == nil, let model, same(model, g.name) || same(model, g.base) || same(model, g.first) || same(agyBase(model), g.base) {
                checked = id
            }
            return entry
        }
        return (out, checked)
    }

    /// The levels agy's `--effort` takes, lowest first.
    static let agyAllEfforts = ["none", "low", "medium", "high", "xhigh", "max"]

    /// Splits an agy model id or display label into its base name/id and
    /// thinking level ("gemini-4-neon-xhigh" → "gemini-4-neon", "xhigh").
    static func agySplit(_ raw: String) -> (String, String?) {
        if let open = raw.lastIndex(of: "("), raw.hasSuffix(")") {
            let lv = raw[raw.index(after: open)..<raw.index(before: raw.endIndex)].lowercased()
            let head = raw[..<open].trimmingCharacters(in: .whitespaces)
            if agyAllEfforts.contains(lv), !head.isEmpty { return (head, lv) }
        }
        if !raw.contains(where: \.isWhitespace), let dash = raw.lastIndex(of: "-"), dash > raw.startIndex {
            let lv = String(raw[raw.index(after: dash)...])
            if agyAllEfforts.contains(lv) { return (String(raw[..<dash]), lv) }
        }
        return (raw, nil)
    }

    /// A listed agy model's name and level: the label's "(High)", else the
    /// id's "-high"; no level for a model listed without one.
    static func agyNameLevel(_ m: AgentLaunchModel) -> (String, String?) {
        var name = m.label
        var level: String?
        if let label = m.label, let open = label.lastIndex(of: "("), label.hasSuffix(")") {
            let lv = label[label.index(after: open)..<label.index(before: label.endIndex)].lowercased()
            let head = label[..<open].trimmingCharacters(in: .whitespaces)
            if agyAllEfforts.contains(lv), !head.isEmpty { name = head; level = lv }
        }
        if let dash = m.id.lastIndex(of: "-"), agyAllEfforts.contains(String(m.id[m.id.index(after: dash)...])) {
            if name == nil { name = String(m.id[..<dash]) }
            if level == nil { level = String(m.id[m.id.index(after: dash)...]) }
        }
        return (name ?? m.id, level)
    }

    /// An agy id without its level.
    static func agyBase(_ id: String) -> String {
        guard let dash = id.lastIndex(of: "-"), dash > id.startIndex, agyAllEfforts.contains(String(id[id.index(after: dash)...])) else { return id }
        return String(id[..<dash])
    }

    /// The listed model `model` is: itself, the alias pointed at it, or
    /// the alias of its family ("claude-opus-5-5", "Opus 5.5") where that
    /// alias still runs Claude's own.
    static func match(_ model: String, in l: AgentLaunch, aliases: [String: String]) -> String? {
        let m = model.trimmingCharacters(in: .whitespaces)
        let low = m.lowercased()
        guard !low.isEmpty else { return nil }
        if let hit = l.listed(m) { return hit.id }
        let families = HerdrAgentSettings.models.map(\.alias)
        if let alias = families.first(where: { aliases[$0]?.lowercased() == low }), let hit = l.listed(alias) { return hit.id }
        let oneM = low.hasSuffix("[1m]")
        for a in families where aliases[a] == nil && low.contains(a) {
            if oneM, let hit = l.listed(a + "[1m]") { return hit.id }
            if let hit = l.listed(a) { return hit.id }
        }
        return nil
    }

    /// What a running chat takes a pick to run, until the transcript says:
    /// what the alias points at, else the pick itself.
    static func assumed(_ id: String, aliases: [String: String]) -> String {
        aliases[id.lowercased()] ?? id
    }
}
