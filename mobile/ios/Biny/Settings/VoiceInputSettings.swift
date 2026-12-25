// Settings → Voice Input: which engine turns speech into words for the
// microphone in the agent chat and the screen pages (ScreenDictation.swift).

import SwiftUI

enum DictationEngine: String, CaseIterable, Identifiable {
    case biny
    case apple
    case streaming
    case senseVoice
    case fireRed
    case doubao

    static let defaultsKey = "dictation.engine"

    var id: String { rawValue }

    static var current: DictationEngine {
        UserDefaults.standard.string(forKey: defaultsKey).flatMap(DictationEngine.init(rawValue:)) ?? .biny
    }

    /// Apple was the default before Biny's engine: a phone that has
    /// "apple" stored moves to Biny's once (it shows the same words while
    /// talking, and falls back to Apple's without its model).
    static func migrate(_ defaults: UserDefaults = .standard) {
        let key = "dictation.engine.biny-default"
        guard !defaults.bool(forKey: key) else { return }
        defaults.set(true, forKey: key)
        if defaults.string(forKey: defaultsKey) == DictationEngine.apple.rawValue {
            defaults.set(DictationEngine.biny.rawValue, forKey: defaultsKey)
        }
    }

    /// Uses Apple's recognizer (and so needs speech recognition allowed).
    var usesApple: Bool { self == .apple || self == .biny }

    var title: String {
        switch self {
        case .biny: "Biny"
        case .apple: "Apple"
        case .streaming: "Paraformer"
        case .senseVoice: "SenseVoice"
        case .fireRed: "FireRedASR"
        case .doubao: "Doubao"
        }
    }

    var subtitle: String {
        switch self {
        case .biny: String(localized: "On this device. Words appear as you speak; SenseVoice re-reads them when you finish.")
        case .apple: String(localized: "On this device, in your phone's language. Nothing to set up.")
        case .streaming: String(localized: "On this device. Chinese and English, typed as you speak; punctuated at each pause.")
        case .senseVoice: String(localized: "On this device. Chinese, English, Japanese, Korean and Cantonese, mixed freely.")
        case .fireRed: String(localized: "On this device. The most accurate for Mandarin; a large download, and slower.")
        case .doubao: String(localized: "Volcengine's cloud recognizer, the one in the Doubao keyboard. Uses your own keys.")
        }
    }

    /// The models an on-device engine needs, downloaded from Settings.
    var models: [ASRModel] {
        switch self {
        case .apple, .doubao: []
        case .streaming: [.paraformer, .punctuation]
        case .biny, .senseVoice: [.senseVoice]
        case .fireRed: [.fireRed, .punctuation]
        }
    }
}

struct VoiceInputSettings: View {
    @AppStorage(DictationEngine.defaultsKey) private var raw = DictationEngine.biny.rawValue
    @State private var apiKey = ""
    @State private var appID = ""
    @State private var accessToken = ""
    @State private var resourceID = ""
    @State private var removing: ASRModel?
    @State private var testing = false
    @State private var testResult: Result<String, NSError>?
    private var downloads = ASRDownloads.shared
    private var selected: DictationEngine { DictationEngine(rawValue: raw) ?? .biny }

    var body: some View {
        List {
            Section {
                ForEach(DictationEngine.allCases) { engine in
                    Button {
                        Haptics.selection()
                        raw = engine.rawValue
                        // Small enough to fetch on a tap; FireRedASR waits for its button.
                        if engine != .fireRed {
                            for m in engine.models where downloads.status(m) == .missing { downloads.start(m) }
                        }
                    } label: {
                        HStack(spacing: SettingsGrid.rowGapX) {
                            VStack(alignment: .leading, spacing: SettingsGrid.subtitleGapY) {
                                Text(engine.title)
                                    .font(.body)
                                    .foregroundStyle(Theme.Text.primary)
                                Text(engine.subtitle)
                                    .font(.footnote)
                                    .foregroundStyle(Theme.Text.secondary)
                                    .multilineTextAlignment(.leading)
                            }
                            Spacer(minLength: SettingsGrid.trailingMinX)
                            Image(systemName: "checkmark")
                                .font(.body.weight(.semibold))
                                .foregroundStyle(Theme.accent)
                                .opacity(engine == selected ? 1 : 0)
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
            }

            if !selected.models.isEmpty {
                ForEach(selected.models) { m in
                    Section {
                        modelRow(m)
                    } header: {
                        Text(m.title)
                    } footer: {
                        if m == selected.models.last {
                            Text("These models run entirely on this device; your voice never leaves it.")
                        }
                    }
                }
            }

            if selected == .doubao {
                Section {
                    SecureField("API Key", text: $apiKey)
                } header: {
                    Text("Volcengine Keys")
                } footer: {
                    Text("The new Doubao Speech console gives one API Key. The old console gives an App ID and Access Token instead.")
                }
                Section {
                    TextField("App ID", text: $appID)
                        .textContentType(.username)
                        .autocorrectionDisabled()
                        .textInputAutocapitalization(.never)
                    SecureField("Access Token", text: $accessToken)
                    TextField("Resource ID", text: $resourceID, prompt: Text(DoubaoKeys.defaultResource))
                        .autocorrectionDisabled()
                        .textInputAutocapitalization(.never)
                        .font(.callout.monospaced())
                } footer: {
                    Text("From the Volcengine console → Doubao Speech → Streaming Speech Recognition (big model). Keys stay in this device's Keychain; audio goes to Volcengine while you dictate.")
                }
                Section {
                    Button {
                        Task { await testKeys() }
                    } label: {
                        HStack {
                            Text("Test Connection")
                            Spacer()
                            if testing { ProgressView() }
                        }
                    }
                    .disabled(testing || DoubaoKeys.load() == nil)
                    switch testResult {
                    case .success(let resource)?:
                        Label(String(localized: "Connected (\(resource))"), systemImage: "checkmark.circle")
                            .font(.footnote)
                            .foregroundStyle(Theme.Text.secondary)
                    case .failure(let error)?:
                        Text(error.localizedDescription)
                            .font(.footnote)
                            .foregroundStyle(Theme.Text.destructive)
                    case nil:
                        EmptyView()
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .background(Theme.Surface.grouped)
        .listRowBackground(Theme.Surface.cell)
        .navigationTitle("Voice Input")
        .navigationBarTitleDisplayMode(.inline)
        .onAppear {
            let keys = DoubaoKeys.load()
            apiKey = keys?.apiKey ?? ""
            appID = keys?.appID ?? ""
            accessToken = keys?.accessToken ?? ""
            resourceID = keys.map { $0.resourceID == DoubaoKeys.defaultResource ? "" : $0.resourceID } ?? ""
        }
        .onChange(of: apiKey) { saveKeys(); testResult = nil }
        .onChange(of: appID) { saveKeys(); testResult = nil }
        .onChange(of: accessToken) { saveKeys(); testResult = nil }
        .onChange(of: resourceID) { saveKeys() }
        .confirmationDialog("Remove the \(removing?.title ?? "") model?", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }), titleVisibility: .visible, presenting: removing) { m in
            Button("Remove", role: .destructive) {
                downloads.remove(m)
                if selected != .biny, selected.models.contains(m) { raw = DictationEngine.apple.rawValue }
            }
        } message: { m in
            Text("Frees \(ByteCountFormatter.string(fromByteCount: m.downloadSize, countStyle: .file)). Voice input switches back to Apple until you download it again.")
        }
    }

    @ViewBuilder private func modelRow(_ m: ASRModel) -> some View {
        switch downloads.status(m) {
        case .missing:
            Button("Download (\(ByteCountFormatter.string(fromByteCount: m.downloadSize, countStyle: .file)))") {
                downloads.start(m)
            }
        case .downloading(let fraction):
            VStack(alignment: .leading, spacing: SettingsGrid.stackGapY) {
                HStack {
                    Text("Downloading…")
                    Spacer()
                    Text(fraction, format: .percent.precision(.fractionLength(0)))
                        .monospacedDigit()
                        .foregroundStyle(Theme.Text.secondary)
                }
                ProgressView(value: fraction)
            }
            Button("Cancel", role: .cancel) { downloads.cancel(m) }
        case .ready:
            LabeledContent("Status", value: String(localized: "Ready"))
            Button("Remove Model", role: .destructive) { removing = m }
        case .failed(let message):
            Text(message)
                .font(.footnote)
                .foregroundStyle(Theme.Text.destructive)
            Button("Try Again") { downloads.start(m) }
        }
    }

    private func saveKeys() {
        DoubaoKeys.save(apiKey: apiKey, appID: appID, accessToken: accessToken, resourceID: resourceID)
    }

    /// Connects with the keys as typed; a blank Resource ID tries 1.0 and
    /// 2.0 and keeps the one the keys open.
    private func testKeys() async {
        guard let keys = DoubaoKeys.load() else { return }
        let typed = !resourceID.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        testing = true
        let result = await DoubaoPipe.test(keys, resourceTyped: typed)
        testing = false
        if case .success(let resource) = result, !typed, resource != DoubaoKeys.defaultResource {
            resourceID = resource
        }
        testResult = result
        if case .success = result { Haptics.notify(.success) } else { Haptics.notify(.error) }
    }
}
