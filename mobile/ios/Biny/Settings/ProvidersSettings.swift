// Settings → Providers: the computer's model providers, as the desktop's
// Settings → Providers (settings_providers*.go): add one, switch it on or
// off, change its key and address, pick which of its models show, add a
// model by hand, delete it. The phone only showed how many models there
// were (X: @iamforu_). Sign-in providers (Copilot, Claude Subscription)
// and command-line (ACP) ones are set up on the computer.

import SwiftUI

/// One provider, as GET /api/providers gives it. The key is never shown
/// or logged: `hasKey` and its last four characters are all the page uses.
struct ProviderConfig: Identifiable, Sendable, Equatable {
    let id: String
    var name: String
    var type: String
    var baseURL: String
    var apiFormat: String
    var enabled: Bool
    /// Enabled model ids.
    var models: [String]
    /// Every model the provider offers, as stored (round-tripped whole
    /// when one is added or removed, so its options survive).
    var available: [JSONValue]
    let hasKey: Bool
    let keyHint: String

    init?(_ j: JSONValue) {
        guard let id = j["id"]?.string, !id.isEmpty else { return nil }
        self.id = id
        name = j["name"]?.string ?? id
        type = j["type"]?.string ?? ""
        baseURL = j["baseURL"]?.string ?? ""
        apiFormat = j["apiFormat"]?.string ?? ""
        enabled = j["enabled"]?.bool ?? true
        models = (j["models"]?.array ?? []).compactMap { $0.string ?? $0["id"]?.string }
        available = (j["availableModels"]?.array ?? []).filter { !($0["id"]?.string ?? "").isEmpty }
        let key = j["apiKey"]?.string ?? ""
        hasKey = !key.isEmpty
        keyHint = key.count > 8 ? String(key.suffix(4)) : ""
    }

    var isPlugin: Bool { type == "plugin" }
    var isACP: Bool { type == "acp" }
    /// An OpenAI-compatible endpoint of the user's own: its API format is theirs to pick.
    var isCustom: Bool { type == "custom" }

    /// Every model to list: the provider's own, then enabled ones it no
    /// longer lists (or the defaults it was created with).
    var modelRows: [ProviderModelRow] {
        var seen = Set<String>()
        var rows: [ProviderModelRow] = []
        for m in available {
            guard let id = m["id"]?.string, seen.insert(id).inserted else { continue }
            let name = m["name"]?.string ?? ""
            rows.append(ProviderModelRow(id: id, name: name.isEmpty || name == id ? nil : name, manual: m["isManual"]?.bool == true))
        }
        for id in models where seen.insert(id).inserted {
            rows.append(ProviderModelRow(id: id, name: nil, manual: false))
        }
        return rows
    }
}

struct ProviderModelRow: Identifiable, Equatable, Sendable {
    let id: String
    let name: String?
    let manual: Bool
}

/// A provider the Add sheet offers: the desktop's predefined ones that take
/// a key (PREDEFINED_PROVIDERS), then an endpoint of one's own.
struct ProviderKind: Identifiable, Hashable, Sendable {
    let id: String
    let name: String
    let type: String
    let baseURL: String
    var needsBaseURL = false
    var noKey = false

    static let custom = ProviderKind(id: "", name: "Custom (OpenAI-compatible)", type: "custom", baseURL: "", needsBaseURL: true)

    static let predefined: [ProviderKind] = [
        ProviderKind(id: "magpie", name: "Magpie", type: "custom", baseURL: "http://127.0.0.1:3425/v1", noKey: true),
        ProviderKind(id: "openai", name: "OpenAI", type: "openai", baseURL: "https://api.openai.com/v1"),
        ProviderKind(id: "anthropic", name: "Anthropic", type: "anthropic", baseURL: ""),
        ProviderKind(id: "gemini", name: "Google Gemini", type: "google", baseURL: ""),
        ProviderKind(id: "deepseek", name: "DeepSeek", type: "deepseek", baseURL: "https://api.deepseek.com"),
        ProviderKind(id: "openrouter", name: "OpenRouter", type: "openrouter", baseURL: "https://openrouter.ai/api/v1"),
        ProviderKind(id: "moonshot", name: "Moonshot", type: "moonshot", baseURL: "https://api.moonshot.cn/v1"),
        ProviderKind(id: "aihubmix", name: "AiHubMix", type: "aihubmix", baseURL: "https://api.inferera.com/v1"),
        ProviderKind(id: "zai-coding-plan", name: "Z.AI Coding Plan", type: "zai-coding-plan", baseURL: "https://api.z.ai/api/coding/paas/v4"),
        ProviderKind(id: "kimi-coding-plan", name: "Kimi Coding Plan", type: "kimi-coding-plan", baseURL: "https://api.kimi.com/coding/v1"),
        ProviderKind(id: "opencode-go", name: "OpenCode Go", type: "opencode-go", baseURL: "https://opencode.ai/inference/go/v1"),
        ProviderKind(id: "volcengine", name: "Volcengine", type: "volcengine", baseURL: "https://ark.cn-beijing.volces.com/api/v3"),
        ProviderKind(id: "azure", name: "Azure OpenAI", type: "azure", baseURL: "", needsBaseURL: true),
        ProviderKind(id: "ollama", name: "Ollama", type: "ollama", baseURL: "http://localhost:11434/v1", noKey: true),
        ProviderKind(id: "cloudflare-ai-gateway", name: "Cloudflare AI Gateway", type: "cloudflare-ai-gateway", baseURL: "", needsBaseURL: true),
    ]

    /// The ones not set up yet, then Custom (always: one can have many).
    static func offered(existing: [ProviderConfig]) -> [ProviderKind] {
        let ids = Set(existing.map(\.id))
        return predefined.filter { !ids.contains($0.id) } + [custom]
    }

    /// POST /api/providers, as the desktop's provPredefBody / provCreateCustom.
    func createBody(name: String, apiKey: String, baseURL: String, apiFormat: String) -> JSONValue {
        var key = apiKey.trimmingCharacters(in: .whitespacesAndNewlines)
        if key.isEmpty {
            if id == "magpie" { key = "magpie-biny" } else if type == "ollama" { key = "ollama" }
        }
        var body: [String: JSONValue] = [
            "name": .string(name.trimmingCharacters(in: .whitespacesAndNewlines)),
            "type": .string(type),
            "apiKey": .string(key),
            "models": .array([]),
            "enabled": .bool(true),
        ]
        if !id.isEmpty { body["id"] = .string(id) }
        let url = baseURL.trimmingCharacters(in: .whitespacesAndNewlines)
        if !url.isEmpty { body["baseURL"] = .string(url) }
        if type == "custom" { body["apiFormat"] = .string(apiFormat.isEmpty ? "openai-chat" : apiFormat) }
        return .object(body)
    }
}

enum ProviderAPIFormat {
    static let all: [(id: String, title: String)] = [
        ("openai-chat", "Chat Completions"),
        ("openai-responses", "Responses"),
        ("anthropic", "Anthropic Messages"),
    ]
}

extension BinyAPI {
    private static func providerPath(_ id: String, _ rest: String = "") -> String {
        "/api/providers/" + (id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(["/"])) ?? id) + rest
    }

    func providers() async throws -> [ProviderConfig] {
        (try check(await backend.get("/api/providers")).json?.array ?? []).compactMap(ProviderConfig.init)
    }

    @discardableResult
    func createProvider(_ body: JSONValue) async throws -> ProviderConfig? {
        try check(await backend.post("/api/providers", json: body)).json.flatMap(ProviderConfig.init)
    }

    func updateProvider(_ id: String, _ patch: [String: JSONValue]) async throws {
        _ = try check(await backend.put(Self.providerPath(id), json: .object(patch)))
    }

    func deleteProvider(_ id: String) async throws {
        _ = try check(await backend.delete(Self.providerPath(id)))
    }

    /// PUT /api/providers/:id/models: the enabled ids, and the whole list
    /// when one was added or removed.
    func setProviderModels(_ id: String, enabled: [String], available: [JSONValue]? = nil) async throws {
        var body: [String: JSONValue] = ["models": .array(enabled.map(JSONValue.string))]
        if let available { body["availableModels"] = .array(available) }
        _ = try check(await backend.put(Self.providerPath(id, "/models"), json: .object(body)))
    }

    /// POST /api/providers/:id/models/fetch: asks the provider for its
    /// models now; the server stores them. The warning, if it gave one.
    func fetchProviderModels(_ id: String) async throws -> String? {
        try check(await backend.post(Self.providerPath(id, "/models/fetch"), json: .object([:]))).json?["warning"]?.string
    }

    /// POST /api/providers/:id/test: nil on success, else why it failed.
    func testProvider(_ id: String, model: String?) async throws -> (ok: Bool, latencyMs: Int?, error: String?) {
        var body: [String: JSONValue] = [:]
        if let model { body["modelId"] = .string(model) }
        let r = try await backend.post(Self.providerPath(id, "/test"), json: .object(body))
        let j = r.json
        let ok = r.isOK && j?["success"]?.bool == true
        return (ok, j?["latencyMs"]?.int, ok ? nil : (j?["error"]?.string ?? "HTTP \(r.status)"))
    }
}

/// Settings → Providers.
struct ProvidersSettings: View {
    @AppEnvironment private var app
    @State private var providers: [ProviderConfig]?
    @State private var failure: String?
    @State private var adding = false
    @State private var deleting: ProviderConfig?

    var body: some View {
        List {
            if let providers {
                Section {
                    if providers.isEmpty {
                        Text("No providers yet").foregroundStyle(.secondary)
                    }
                    ForEach(providers) { p in
                        NavigationLink {
                            ProviderDetail(id: p.id, providers: $providers, reload: load)
                        } label: {
                            HStack {
                                Text(p.name).lineLimit(1)
                                Spacer(minLength: 8)
                                if !p.enabled {
                                    Text("Off").foregroundStyle(.secondary)
                                } else if !p.models.isEmpty {
                                    Text("\(p.models.count)").foregroundStyle(.secondary).monospacedDigit()
                                }
                            }
                        }
                        .swipeActions(edge: .trailing) {
                            if !p.isPlugin {
                                Button(role: .destructive) { deleting = p } label: { Label("Delete", systemImage: "trash") }
                            }
                        }
                        .accessibilityIdentifier("provider.\(p.id)")
                    }
                }
            } else if failure == nil {
                Section { ProgressView().frame(maxWidth: .infinity) }
            }
            if let failure {
                Section { Text(failure).foregroundStyle(Theme.Text.destructive) }
            }
        }
        .navigationTitle("Providers")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button { adding = true } label: { Image(systemName: "plus") }
                    .accessibilityLabel("Add Provider")
                    .disabled(providers == nil || !app.status.isOnline)
            }
        }
        .sheet(isPresented: $adding) {
            AddProviderSheet(kinds: ProviderKind.offered(existing: providers ?? [])) { await load() }
        }
        .confirmationDialog("Delete \(deleting?.name ?? "")?", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
                            titleVisibility: .visible, presenting: deleting) { p in
            Button("Delete", role: .destructive) { Task { await delete(p) } }
        }
        .task { await load() }
        .refreshable { await load() }
    }

    private func load() async {
        guard let api = app.api else { failure = RelayError.notConnected.localizedDescription; return }
        do {
            providers = try await api.providers()
            failure = nil
        } catch {
            failure = error.localizedDescription
        }
    }

    private func delete(_ p: ProviderConfig) async {
        guard let api = app.api else { return }
        withAnimation(Motion.snappy) { providers?.removeAll { $0.id == p.id } }
        do {
            try await api.deleteProvider(p.id)
            Haptics.impact(.medium)
        } catch {
            failure = error.localizedDescription
        }
        await load()
        await app.refreshModels()
    }
}

/// One provider: on or off, its key and address, its models.
private struct ProviderDetail: View {
    @AppEnvironment private var app
    @Environment(\.dismiss) private var dismiss
    let id: String
    @Binding var providers: [ProviderConfig]?
    let reload: () async -> Void

    @State private var key = ""
    @State private var baseURL = ""
    @State private var busy: String?
    @State private var note: String?
    @State private var failure: String?
    @State private var addingModel = false
    @State private var newModel = ""
    @State private var query = ""
    @State private var confirmDelete = false
    @State private var advanced = false

    private var p: ProviderConfig? { providers?.first { $0.id == id } }

    var body: some View {
        List {
            if let p {
                if !p.isPlugin {
                    Section {
                        Toggle("Enabled", isOn: Binding(get: { p.enabled }, set: { setEnabled($0) }))
                            .toggleStyle(.binySwitch)
                    }
                }
                if !p.isPlugin && !p.isACP {
                    Section {
                        SecureField(p.hasKey ? (p.keyHint.isEmpty ? "••••••••" : "••••" + p.keyHint) : String(localized: "API Key"), text: $key)
                            .textContentType(.password)
                            .autocorrectionDisabled()
                            .textInputAutocapitalization(.never)
                            .submitLabel(.done)
                            .onSubmit { saveKey() }
                            .accessibilityIdentifier("provider.apiKey")
                        TextField("Base URL", text: $baseURL)
                            .keyboardType(.URL)
                            .autocorrectionDisabled()
                            .textInputAutocapitalization(.never)
                            .submitLabel(.done)
                            .onSubmit { saveBaseURL() }
                        if !key.isEmpty || baseURL != p.baseURL {
                            Button("Save") {
                                if !key.isEmpty { saveKey() }
                                if baseURL != p.baseURL { saveBaseURL() }
                            }
                        }
                    }
                }
                modelsSection(p)
                Section {
                    DisclosureGroup("Advanced", isExpanded: $advanced) {
                        if p.isCustom {
                            Picker("API Format", selection: Binding(get: { p.apiFormat.isEmpty ? "openai-chat" : p.apiFormat }, set: { setFormat($0) })) {
                                ForEach(ProviderAPIFormat.all, id: \.id) { Text($0.title).tag($0.id) }
                            }
                        }
                        Button {
                            Task { await test(p) }
                        } label: {
                            HStack {
                                Text("Test Connection")
                                Spacer()
                                if busy == "test" { ProgressView() }
                            }
                        }
                        .disabled(busy != nil || !app.status.isOnline)
                        if !p.isPlugin {
                            Button("Delete Provider", role: .destructive) { confirmDelete = true }
                        }
                    }
                }
                if let note {
                    Section { Text(note).foregroundStyle(.secondary) }
                }
                if let failure {
                    Section { Text(failure).foregroundStyle(Theme.Text.destructive) }
                }
            }
        }
        .navigationTitle(p?.name ?? "")
        .navigationBarTitleDisplayMode(.inline)
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .automatic), prompt: "Search models")
        .onAppear { baseURL = p?.baseURL ?? "" }
        .alert("Add Model", isPresented: $addingModel) {
            TextField("Model ID", text: $newModel)
                .autocorrectionDisabled()
                .textInputAutocapitalization(.never)
            Button("Cancel", role: .cancel) { newModel = "" }
            Button("Add") { addModel() }
        }
        .confirmationDialog("Delete \(p?.name ?? "")?", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("Delete", role: .destructive) { Task { await deleteProvider() } }
        }
    }

    @ViewBuilder private func modelsSection(_ p: ProviderConfig) -> some View {
        let rows = p.modelRows
        let q = query.trimmingCharacters(in: .whitespaces)
        let shown = q.isEmpty ? rows : rows.filter { $0.id.localizedCaseInsensitiveContains(q) || ($0.name ?? "").localizedCaseInsensitiveContains(q) }
        let enabled = Set(p.models)
        Section {
            ForEach(shown) { m in
                Toggle(isOn: Binding(get: { enabled.contains(m.id) }, set: { setModel(m.id, on: $0) })) {
                    Text(m.name ?? m.id).lineLimit(1)
                    if m.name != nil {
                        Text(m.id).lineLimit(1).truncationMode(.middle)
                    }
                }
                .toggleStyle(.binySwitch)
                .swipeActions(edge: .trailing) {
                    if m.manual {
                        Button(role: .destructive) { removeModel(m.id) } label: { Label("Delete", systemImage: "trash") }
                    }
                }
            }
            if q.isEmpty {
                if !p.isACP {
                    Button {
                        Task { await fetchModels() }
                    } label: {
                        HStack {
                            Label("Fetch Models", systemImage: "arrow.down.circle")
                            Spacer()
                            if busy == "fetch" { ProgressView() }
                        }
                    }
                    .disabled(busy != nil || !app.status.isOnline)
                }
                if !p.isPlugin {
                    Button { addingModel = true } label: { Label("Add Model…", systemImage: "plus") }
                        .disabled(!app.status.isOnline)
                }
            }
        } header: {
            if !rows.isEmpty { Text("Models (\(enabled.intersection(rows.map(\.id)).count)/\(rows.count))") } else { Text("Models") }
        }
    }

    // MARK: Changes. Each goes to the computer at once, the list follows
    // what it answers; a failure puts the page back.

    private func edit(_ change: (inout ProviderConfig) -> Void) {
        guard let i = providers?.firstIndex(where: { $0.id == id }) else { return }
        change(&providers![i])
    }

    private func run(_ what: String? = nil, models: Bool = false, _ work: @escaping (BinyAPI) async throws -> Void) {
        guard let api = app.api else { failure = RelayError.notConnected.localizedDescription; return }
        if let what { busy = what }
        Task {
            do {
                try await work(api)
                failure = nil
            } catch {
                failure = error.localizedDescription
            }
            busy = nil
            await reload()
            if models { await app.refreshModels() }
        }
    }

    private func setEnabled(_ on: Bool) {
        Haptics.selection()
        edit { $0.enabled = on }
        run(models: true) { try await $0.updateProvider(id, ["enabled": .bool(on)]) }
    }

    private func saveKey() {
        let k = key.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !k.isEmpty else { return }
        key = ""
        note = nil
        run(models: true) { try await $0.updateProvider(id, ["apiKey": .string(k)]) }
    }

    private func saveBaseURL() {
        let u = baseURL.trimmingCharacters(in: .whitespacesAndNewlines)
        guard u != p?.baseURL else { return }
        run(models: true) { try await $0.updateProvider(id, ["baseURL": .string(u)]) }
    }

    private func setFormat(_ f: String) {
        Haptics.selection()
        edit { $0.apiFormat = f }
        run { try await $0.updateProvider(id, ["apiFormat": .string(f)]) }
    }

    private func setModel(_ model: String, on: Bool) {
        guard let p else { return }
        Haptics.selection()
        var next = p.models.filter { $0 != model }
        if on { next.append(model) }
        edit { $0.models = next }
        run(models: true) { try await $0.setProviderModels(id, enabled: next) }
    }

    private func addModel() {
        let m = newModel.trimmingCharacters(in: .whitespacesAndNewlines)
        newModel = ""
        guard let p, !m.isEmpty, !p.modelRows.contains(where: { $0.id == m }) else { return }
        let available = p.available + [.object(["id": .string(m), "name": .string(m), "isManual": .bool(true)])]
        let enabled = p.models + [m]
        edit { $0.available = available; $0.models = enabled }
        run(models: true) { try await $0.setProviderModels(id, enabled: enabled, available: available) }
    }

    private func removeModel(_ model: String) {
        guard let p else { return }
        let available = p.available.filter { $0["id"]?.string != model }
        let enabled = p.models.filter { $0 != model }
        withAnimation(Motion.snappy) { edit { $0.available = available; $0.models = enabled } }
        run(models: true) { try await $0.setProviderModels(id, enabled: enabled, available: available) }
    }

    private func fetchModels() async {
        guard let api = app.api else { return }
        busy = "fetch"
        note = nil
        do {
            if let warning = try await api.fetchProviderModels(id), !warning.isEmpty { note = warning }
            failure = nil
        } catch {
            failure = error.localizedDescription
        }
        busy = nil
        await reload()
    }

    private func test(_ p: ProviderConfig) async {
        guard let api = app.api else { return }
        busy = "test"
        note = nil
        do {
            let r = try await api.testProvider(id, model: p.models.first)
            if r.ok {
                Haptics.notify(.success)
                note = r.latencyMs.map { String(localized: "Connected · \($0) ms") } ?? String(localized: "Connected")
                failure = nil
            } else {
                Haptics.notify(.error)
                failure = r.error
            }
        } catch {
            failure = error.localizedDescription
        }
        busy = nil
    }

    private func deleteProvider() async {
        guard let api = app.api else { return }
        do {
            try await api.deleteProvider(id)
            Haptics.impact(.medium)
            dismiss()
            await reload()
            await app.refreshModels()
        } catch {
            failure = error.localizedDescription
        }
    }
}

/// Add Provider: which one, its key, and the address where it needs one.
private struct AddProviderSheet: View {
    @AppEnvironment private var app
    @Environment(\.dismiss) private var dismiss
    let kinds: [ProviderKind]
    let added: () async -> Void

    @State private var kind: ProviderKind?
    @State private var name = ""
    @State private var key = ""
    @State private var baseURL = ""
    @State private var apiFormat = "openai-chat"
    @State private var busy = false
    @State private var failure: String?

    private var current: ProviderKind { kind ?? kinds.first ?? .custom }
    private var canAdd: Bool {
        let k = current
        let n = (k.id.isEmpty ? name : k.name).trimmingCharacters(in: .whitespaces)
        let u = baseURL.trimmingCharacters(in: .whitespaces)
        let needsKey = !k.noKey && k.type != "custom"
        return !n.isEmpty && (!k.needsBaseURL || !u.isEmpty) && (!needsKey || !key.trimmingCharacters(in: .whitespaces).isEmpty) && !busy
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Picker("Provider", selection: Binding(get: { current }, set: { pick($0) })) {
                        ForEach(kinds) { Text($0.name).tag($0) }
                    }
                    .accessibilityIdentifier("addProvider.kind")
                    if current.id.isEmpty {
                        TextField("Name", text: $name)
                            .accessibilityIdentifier("addProvider.name")
                    }
                    if !current.noKey || current.id == "magpie" {
                        SecureField(current.noKey ? String(localized: "API Key (optional)") : String(localized: "API Key"), text: $key)
                            .textContentType(.password)
                            .autocorrectionDisabled()
                            .textInputAutocapitalization(.never)
                            .accessibilityIdentifier("addProvider.apiKey")
                    }
                    if current.needsBaseURL || !current.baseURL.isEmpty {
                        TextField("Base URL", text: $baseURL)
                            .keyboardType(.URL)
                            .autocorrectionDisabled()
                            .textInputAutocapitalization(.never)
                            .accessibilityIdentifier("addProvider.baseURL")
                    }
                } footer: {
                    Text("Sign-in and command-line providers are set up on your computer.")
                }
                if current.type == "custom" && current.id.isEmpty {
                    Section {
                        Picker("API Format", selection: $apiFormat) {
                            ForEach(ProviderAPIFormat.all, id: \.id) { Text($0.title).tag($0.id) }
                        }
                    }
                }
                if let failure {
                    Section { Text(failure).foregroundStyle(Theme.Text.destructive) }
                }
            }
            .navigationTitle("Add Provider")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if busy { ProgressView() } else {
                        Button("Add") { Task { await add() } }.disabled(!canAdd)
                    }
                }
            }
            .onAppear { if kind == nil { pick(current) } }
        }
    }

    private func pick(_ k: ProviderKind) {
        kind = k
        baseURL = k.baseURL
        failure = nil
    }

    private func add() async {
        guard let api = app.api else { failure = RelayError.notConnected.localizedDescription; return }
        let k = current
        busy = true
        do {
            let made = try await api.createProvider(k.createBody(name: k.id.isEmpty ? name : k.name, apiKey: key, baseURL: baseURL, apiFormat: apiFormat))
            Haptics.notify(.success)
            await added()
            dismiss()
            // Its models, asked for once it is there (the desktop lists them
            // as the provider opens); one it can't reach is fetched by hand.
            if let id = made?.id {
                _ = try? await api.fetchProviderModels(id)
                await added()
            }
            await app.refreshModels()
        } catch {
            failure = error.localizedDescription
        }
        busy = false
    }
}
