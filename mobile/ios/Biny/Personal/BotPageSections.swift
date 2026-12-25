// A bot's own Routines and Memory, on its page (BotDetailView): the cron
// jobs that wake this bot and post in its 1:1 chat or one of its bound
// chats, and its MEMORY.md, daily notes and people — never mixed with
// another bot's. The default bot (biny) gets the same sections.

import SwiftUI

// MARK: - Routines

struct BotRoutinesSection: View {
    @AppEnvironment private var app
    let botName: String
    let channels: [BotChannelBinding]
    let model: BotPageModel

    var body: some View {
        Section {
            if let on = model.proactive {
                textFirst(on)
            }
            if !model.routinesLoaded {
                ProgressView().frame(maxWidth: .infinity)
            }
            ForEach(model.routines) { r in
                row(r)
                    .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                        Button { model.pendingDelete = r } label: { Label("Delete", systemImage: "trash") }
                            .tint(Theme.Text.destructive)
                        Button {
                            Haptics.impact(.light)
                            Task { await model.runNow(r, api: app.api) }
                        } label: { Label("Run now", systemImage: "play") }
                            .tint(Theme.accent)
                    }
            }
            Button {
                model.creating = true
            } label: {
                Label("New Routine", systemImage: "plus")
            }
        } header: {
            Text("Routines")
        }
        .id("routines")
    }

    /// "Text you first", as on the personal agent's page: the Mac keeps a
    /// "Check in" routine for it, listed below with the others.
    private func textFirst(_ on: Bool) -> some View {
        Toggle(isOn: Binding(get: { on }, set: { v in
            Haptics.selection()
            Task { await model.setProactive(v, api: app.api) }
        })) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Text you first")
                    .font(.body)
                    .foregroundStyle(Theme.Text.primary)
                Text("A few times a day \(botName) looks around and texts you when something is worth saying.")
                    .font(.footnote)
                    .foregroundStyle(Theme.Text.secondary)
            }
        }
        .toggleStyle(.binySwitch)
    }

    private func row(_ r: Routine) -> some View {
        HStack(spacing: 12) {
            Button { model.editing = r } label: {
                VStack(alignment: .leading, spacing: 2) {
                    Text(r.name)
                        .font(.body)
                        .foregroundStyle(Theme.Text.primary)
                        .lineLimit(1)
                    Text(BotRoutineLine.line(r, channels: channels))
                        .font(.footnote.monospacedDigit())
                        .foregroundStyle(Theme.Text.secondary)
                        .lineLimit(1)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            Toggle(r.name, isOn: Binding(get: { r.enabled }, set: { on in
                Haptics.selection()
                Task { await model.set(r, enabled: on, api: app.api) }
            }))
            .labelsHidden()
            .toggleStyle(.binySwitch)
        }
    }
}

/// A bot routine's row line: when, then where it posts when that isn't
/// the 1:1 chat ("Fri 17:00 · Design review").
enum BotRoutineLine {
    static func line(_ r: Routine, channels: [BotChannelBinding]) -> String {
        let base = RoutineSchedule.line(r)
        guard let to = r.deliverTo else { return base }
        let name = channels.first { $0.chatId == to && (r.deliveryPlatform == nil || $0.platform == r.deliveryPlatform) }?.displayName
            ?? botPlatformLabel(r.deliveryPlatform ?? "telegram")
        return RoutineSchedule.describe(r) + " · " + name + (r.enabled ? "" : " · " + String(localized: "Paused"))
    }
}

/// The routine form and the delete question, put on the bot's page once
/// (on a Section they would be put on each of its rows).
struct BotRoutinePresentations: ViewModifier {
    @AppEnvironment private var app
    let bot: BotProfile
    let channels: [BotChannelBinding]
    @Bindable var model: BotPageModel

    func body(content: Content) -> some View {
        content
            .sheet(item: $model.editing) { r in
                BotRoutineEditorSheet(bot: bot, channels: channels, model: model, routine: r)
            }
            .sheet(isPresented: $model.creating) {
                BotRoutineEditorSheet(bot: bot, channels: channels, model: model, routine: nil)
            }
            .confirmationDialog(
                String(format: String(localized: "Delete “%@”?"), model.pendingDelete?.name ?? ""),
                isPresented: Binding(get: { model.pendingDelete != nil }, set: { if !$0 { model.pendingDelete = nil } }),
                titleVisibility: .visible,
                presenting: model.pendingDelete
            ) { r in
                Button("Delete", role: .destructive) {
                    Task { await model.delete(r, api: app.api) }
                }
            }
            #if DEBUG
            // BINY_DEV_BOT_SHEET=routine|new: the shot rig's routine form.
            .task {
                switch ProcessInfo.processInfo.environment["BINY_DEV_BOT_SHEET"] {
                case "routine":
                    try? await Task.sleep(for: .milliseconds(700))
                    model.editing = model.routines.first { $0.deliverTo != nil } ?? model.routines.first
                case "new":
                    try? await Task.sleep(for: .milliseconds(700))
                    model.creating = true
                default: break
                }
            }
            #endif
    }
}

// MARK: - Routine form

struct BotRoutineEditorSheet: View {
    @AppEnvironment private var app
    @Environment(\.dismiss) private var dismiss
    let bot: BotProfile
    let channels: [BotChannelBinding]
    let model: BotPageModel
    /// nil: a new routine.
    let routine: Routine?

    @State private var draft: BotRoutineDraft
    @State private var showAdvanced = false
    @State private var busy = false
    @State private var error: String?
    @State private var confirmDelete = false

    init(bot: BotProfile, channels: [BotChannelBinding], model: BotPageModel, routine: Routine?) {
        self.bot = bot
        self.channels = channels
        self.model = model
        self.routine = routine
        let d = routine.map { BotRoutineDraft($0) } ?? BotRoutineDraft()
        _draft = State(initialValue: d)
        _showAdvanced = State(initialValue: false)
    }

    private var timeBinding: Binding<Date> {
        Binding(get: {
            Calendar.current.date(bySettingHour: draft.hour, minute: draft.minute, second: 0, of: .now) ?? .now
        }, set: { d in
            let c = Calendar.current.dateComponents([.hour, .minute], from: d)
            draft.hour = c.hour ?? 0
            draft.minute = c.minute ?? 0
        })
    }

    private var effortOptions: [String] {
        RoutineDetailView.effortOptions(for: draft.asRoutine(), models: app.models)
    }

    var body: some View {
        NavigationStack {
            Form {
                if let error {
                    Text(error).font(.footnote).foregroundStyle(Theme.Text.destructive)
                }
                Section {
                    TextField("Name", text: $draft.name)
                    if routine?.botCheckIn != true {
                        TextField("What to do", text: $draft.prompt, axis: .vertical)
                            .lineLimit(3...8)
                    }
                }

                Section {
                    Picker("Schedule", selection: $draft.mode) {
                        Text("Daily").tag(BotRoutineDraft.Mode.daily)
                        Text("Every").tag(BotRoutineDraft.Mode.every)
                        Text("Cron").tag(BotRoutineDraft.Mode.cron)
                        Text("Once").tag(BotRoutineDraft.Mode.once)
                    }
                    .pickerStyle(.segmented)
                    .listRowSeparator(.hidden)
                    scheduleFields
                } header: {
                    Text("When")
                } footer: {
                    if draft.mode == .cron {
                        Text(CronExpr(draft.schedule) != nil ? draft.summary : String(localized: "Not a valid cron expression"))
                    }
                }

                if !channels.isEmpty {
                    Section("Deliver To") {
                        Picker("Deliver To", selection: $draft.channel) {
                            Text("1:1 Chat").tag(String?.none)
                            ForEach(channels) { ch in
                                Text(verbatim: "\(ch.displayName) · \(botPlatformLabel(ch.platform))").tag(String?.some(ch.id))
                            }
                        }
                        .pickerStyle(.inline)
                        .labelsHidden()
                    }
                }

                Section {
                    DisclosureGroup("Advanced", isExpanded: $showAdvanced) {
                        Picker("Model", selection: $draft.model) {
                            Text("Bot's Model").tag("")
                            ForEach(app.models) { m in
                                Text(m.name).tag(m.id)
                            }
                            if !draft.model.isEmpty, !app.models.contains(where: { $0.id == draft.model }) {
                                Text(draft.model).tag(draft.model)
                            }
                        }
                        Picker("Thinking", selection: $draft.effort) {
                            Text("Automatic").tag("")
                            ForEach(effortOptions, id: \.self) { level in
                                Text(ModelPickerView.label(level)).tag(level)
                            }
                        }
                    }
                }

                if let routine {
                    Section {
                        Button {
                            Haptics.impact(.light)
                            Task {
                                await model.runNow(routine, api: app.api)
                                dismiss()
                            }
                        } label: {
                            Label("Run now", systemImage: "play")
                        }
                        .disabled(busy)
                        Button(role: .destructive) { confirmDelete = true } label: {
                            Label("Delete Routine", systemImage: "trash")
                        }
                        .disabled(busy)
                    }
                }
            }
            .tint(Theme.accent)
            .navigationTitle(routine == nil ? String(localized: "New Routine") : routine!.name)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { save() }
                        .disabled(busy || !draft.isValid())
                }
            }
            .confirmationDialog(
                String(format: String(localized: "Delete “%@”?"), routine?.name ?? ""),
                isPresented: $confirmDelete,
                titleVisibility: .visible
            ) {
                Button("Delete", role: .destructive) {
                    guard let routine else { return }
                    Task {
                        await model.delete(routine, api: app.api)
                        dismiss()
                    }
                }
            }
        }
        .presentationDetents([.large])
    }

    @ViewBuilder
    private var scheduleFields: some View {
        switch draft.mode {
        case .daily:
            DatePicker("Time", selection: timeBinding, displayedComponents: .hourAndMinute)
        case .every:
            Stepper(value: $draft.everyCount, in: 1...999) {
                Text(draft.summary).monospacedDigit()
            }
            Picker("Unit", selection: $draft.everyUnit) {
                Text("Minutes").tag(BotRoutineDraft.Unit.minutes)
                Text("Hours").tag(BotRoutineDraft.Unit.hours)
                Text("Days").tag(BotRoutineDraft.Unit.days)
            }
            .pickerStyle(.segmented)
        case .cron:
            TextField("0 9 * * 1-5", text: $draft.cron)
                .font(.body.monospaced())
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
        case .once:
            DatePicker("Date", selection: $draft.once, in: Date.now..., displayedComponents: [.date, .hourAndMinute])
        }
    }

    private func save() {
        busy = true
        error = nil
        Task {
            defer { busy = false }
            do {
                try await model.save(draft, editing: routine, api: app.api)
                Haptics.notify(.success)
                dismiss()
            } catch {
                self.error = error.localizedDescription
                Haptics.notify(.error)
            }
        }
    }
}

// MARK: - Memory

struct BotMemorySection: View {
    @AppEnvironment private var app
    let bot: BotProfile
    let model: BotPageModel
    @State private var query = ""

    var body: some View {
        Section {
            searchRow
            if model.searched != nil, !query.trimmingCharacters(in: .whitespaces).isEmpty {
                if model.hits.isEmpty {
                    Text("No matches").foregroundStyle(Theme.Text.secondary)
                } else {
                    ForEach(model.hits) { hit in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(hit.text)
                                .font(.subheadline)
                                .foregroundStyle(Theme.Text.primary)
                                .lineLimit(3)
                            if let place = hit.place {
                                Text(place)
                                    .font(.caption.monospaced())
                                    .foregroundStyle(Theme.Text.secondary)
                            }
                        }
                        .textSelection(.enabled)
                    }
                }
            }
            NavigationLink {
                BotMemoryEditorView(bot: bot, model: model)
            } label: {
                Text(verbatim: "MEMORY.md")
            }
            NavigationLink {
                BotNotesView(bot: bot, model: model)
            } label: {
                LabeledContent("Daily Notes") {
                    Text(model.memory.map { "\($0.notes.count)" } ?? "")
                }
            }
            .disabled(model.memory?.notes.isEmpty ?? true)
            NavigationLink {
                BotPeopleView(model: model)
            } label: {
                LabeledContent("People") {
                    Text(model.memory.map { "\($0.people.count)" } ?? "")
                }
            }
            .disabled(model.memory?.people.isEmpty ?? true)
        } header: {
            Text("Memory")
        }
        .id("memory")
    }

    private var searchRow: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass").foregroundStyle(Theme.Text.secondary)
            TextField("Search Memory", text: $query)
                .submitLabel(.search)
                .autocorrectionDisabled()
            if !query.isEmpty {
                Button { query = "" } label: {
                    Image(systemName: "xmark.circle.fill").foregroundStyle(Theme.Text.tertiary)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Clear")
            }
        }
        .task(id: query) {
            // A short pause so a search runs once typing stops.
            if !query.isEmpty { try? await Task.sleep(for: .milliseconds(300)) }
            if Task.isCancelled { return }
            await model.search(query, api: app.api)
        }
        #if DEBUG
        .task {
            if let q = ProcessInfo.processInfo.environment["BINY_DEV_BOT_SEARCH"], query.isEmpty { query = q }
        }
        #endif
    }
}

/// MEMORY.md, editable: what the bot keeps in mind in every chat.
struct BotMemoryEditorView: View {
    @AppEnvironment private var app
    let bot: BotProfile
    let model: BotPageModel
    @State private var text = ""
    @State private var loaded = false
    @State private var busy = false
    @State private var error: String?

    private var saved: String { model.memory?.memory ?? "" }

    var body: some View {
        Form {
            if let error {
                Text(error).font(.footnote).foregroundStyle(Theme.Text.destructive)
            }
            Section {
                TextEditor(text: $text)
                    .font(.system(.callout, design: .monospaced))
                    .frame(minHeight: 320)
            }
        }
        .navigationTitle(Text(verbatim: "MEMORY.md"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button("Save") { save() }
                    .disabled(busy || !loaded || text == saved)
            }
        }
        .task {
            guard !loaded else { return }
            text = saved
            loaded = true
        }
    }

    private func save() {
        busy = true
        error = nil
        Task {
            defer { busy = false }
            do {
                try await model.saveMemory(text, api: app.api)
                text = saved
                Haptics.notify(.success)
            } catch {
                self.error = error.localizedDescription
                Haptics.notify(.error)
            }
        }
    }
}

struct BotNotesView: View {
    let bot: BotProfile
    let model: BotPageModel

    var body: some View {
        List(model.memory?.notes ?? []) { note in
            NavigationLink {
                BotNoteView(note: note, model: model)
            } label: {
                Text(note.title)
            }
        }
        .navigationTitle("Daily Notes")
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// One day's note, read-only: the bot writes these itself.
struct BotNoteView: View {
    @AppEnvironment private var app
    let note: BotMemoryNoteRef
    let model: BotPageModel
    @State private var content: String?
    @State private var error: String?

    var body: some View {
        ScrollView {
            Group {
                if let content {
                    Text(content.isEmpty ? String(localized: "Empty") : content)
                        .font(.system(.callout, design: .monospaced))
                        .foregroundStyle(content.isEmpty ? Theme.Text.secondary : Theme.Text.primary)
                        .textSelection(.enabled)
                } else if let error {
                    Text(error).font(.footnote).foregroundStyle(Theme.Text.destructive)
                } else {
                    ProgressView()
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(Theme.Spacing.gutter)
        }
        .navigationTitle(note.title)
        .navigationBarTitleDisplayMode(.inline)
        .task {
            do { content = try await model.note(note.date, api: app.api) } catch {
                self.error = error.localizedDescription
            }
        }
    }
}

struct BotPeopleView: View {
    let model: BotPageModel

    var body: some View {
        List(model.memory?.people ?? []) { p in
            Text(p.name)
        }
        .navigationTitle("People")
        .navigationBarTitleDisplayMode(.inline)
    }
}
