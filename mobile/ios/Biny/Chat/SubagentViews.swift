// A thread's subagents: what each one was asked, what it is doing or did
// (its own transcript, tool by tool), and a way to start an interrupted one
// again. Mirrors the desktop's Task card (task-tool.tsx) and its "Resume as
// new run".

import SwiftUI

/// A subagent task as the Mac's task registry has it.
struct SubagentTaskStatus: Sendable, Equatable {
    var status: String
    var result: String?
    var error: String?

    init?(_ json: JSONValue?) {
        guard let status = json?["status"]?.string else { return nil }
        self.status = status
        result = json?["result"]?["result"]?.string
        error = json?["result"]?["error"]?.string
    }

    var isRunning: Bool { Self.running.contains(status) }
    static let running: Set<String> = ["created", "resumed", "running", "async_launched", "queued", "pending", "in_progress"]
    static let terminal: Set<String> = ["completed", "failed", "error", "cancelled", "canceled", "killed", "stopped", "interrupted", "not_found"]
}

/// What a Task / Agent tool call says about the subagent it started.
struct SubagentCall {
    let part: Part

    static func isSubagent(_ p: Part) -> Bool { p.isTool && ["Task", "Agent"].contains(p.toolName ?? "") }

    private var input: JSONValue { part.input["args"]?.object != nil ? part.input["args"]! : part.input }

    var description: String {
        let d = input["description"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return d.isEmpty ? String(localized: "Subagent") : d
    }
    var prompt: String? { input["prompt"]?.string }
    var agentType: String? { input["subagent_type"]?.string ?? input["agent_id"]?.string }
    var model: String? { input["model"]?.string }
    var taskId: String? { part.output["taskId"]?.string ?? part.output["task_id"]?.string }
    /// The task's status when the call returned: a background agent returns
    /// at once, still running.
    var snapshotStatus: String? { part.output["status"]?.string }
    var finished: Bool { part.state == "output-available" || part.state == "output-error" }
    /// The call itself, or the agent it ran: such a call answers fine, with
    /// a "failed" status, and read as done (Discord: watsonldac).
    var failed: Bool { part.state == "output-error" || snapshotStatus == "failed" }

    var result: String? {
        let r: String?
        if let s = part.output.string { r = s }
        else if let blocks = part.output.array {
            // ACP (Claude Code) results are content blocks.
            r = blocks.compactMap { $0["text"]?.string ?? $0["content"]?["text"]?.string }.joined(separator: "\n")
        } else { r = part.output["result"]?.string ?? part.output["output"]?.string }
        guard let r, !r.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              r != "Task is still running...", r != "Agent started in background. Use TaskOutput to check results." else { return nil }
        return r
    }
    var error: String? { part.output["error"]?.string ?? part.errorText }

    /// Killed with the app: the desktop's isTaskInterruptedByAppRestart.
    var interrupted: Bool {
        (part.state == "output-error" && part.errorText == "Interrupted (app restarted)")
            || part.output["error"]?.string == "Process terminated on app restart"
    }

    /// Stopped before finishing: its record and transcript are kept so it can resume.
    var stopped: Bool {
        (part.state == "output-error" && part.errorText == "Generation stopped")
            || part.output["error"]?.string == "Generation stopped"
    }

    var canResume: Bool { interrupted || stopped }
}

/// What a subagent list row shows.
enum SubagentRowState: Equatable { case running, interrupted, failed, done, stopped }

extension SubagentCall {
    private static func hasAsyncLaunchText(_ s: String?) -> Bool {
        s?.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix("Async agent launched") == true
    }

    private static func blocksHaveAsyncLaunch(_ blocks: [JSONValue]?) -> Bool {
        blocks?.contains { hasAsyncLaunchText($0["text"]?.string ?? $0["content"]?["text"]?.string) } == true
    }

    /// Returned at once and still "running" in its own output: a background
    /// agent, whose real state only the Mac's task registry knows.
    var isBackground: Bool { snapshotStatus.map(SubagentTaskStatus.running.contains) == true }

    /// ACP async background launch (Claude Code Task/Agent): returns immediately
    /// with output-available while the subagent keeps running in the background.
    var isAsyncLaunch: Bool {
        if part.raw["asyncAgentLaunched"]?.bool == true { return true }
        if let s = snapshotStatus {
            if SubagentTaskStatus.terminal.contains(s) { return false }
            if s == "async_launched" { return true }
        }
        if part.output["isAsync"]?.bool == true { return true }
        if Self.hasAsyncLaunchText(part.output.string) { return true }
        if Self.blocksHaveAsyncLaunch(part.output.array) { return true }
        for key in ["message", "result", "output", "content"] {
            if Self.hasAsyncLaunchText(part.output[key]?.string) { return true }
        }
        return Self.blocksHaveAsyncLaunch(part.output["content"]?.array)
    }

    /// Whether this call is still active while its parent turn is generating.
    var isActiveInTurn: Bool {
        (part.state == nil || part.state == "input-streaming" || part.state == "input-available") || isBackground || isAsyncLaunch
    }

    /// Initial running status before live transcript/task polling settles,
    /// avoiding a first-frame Done → Running flash on background subagents
    /// (Discord: tangcuyu).
    func initialRunning(generating: Bool) -> Bool {
        if isBackground && taskId != nil { return true }
        if (isBackground || isAsyncLaunch) && generating { return true }
        return !finished && generating
    }

    /// The list row's state. The call of a background agent keeps saying
    /// "running" after the agent is done, so its row goes by the registry's
    /// task; one the registry no longer knows (gone, e.g. after the Mac
    /// restarted) is not running any more. Before, every background agent
    /// in the list spun forever (Discord: tangcuyu).
    func rowState(generating: Bool, task: SubagentTaskStatus?, gone: Bool) -> SubagentRowState {
        if isBackground, let task {
            if task.isRunning { return .running }
            switch task.status {
            case "failed", "error": return .failed
            case "cancelled", "killed", "interrupted": return .stopped
            default: return .done
            }
        }
        if !finished && generating { return .running }
        if isBackground && taskId != nil { return gone ? .stopped : .running }
        if (isBackground || isAsyncLaunch) && generating { return .running }
        if interrupted { return .interrupted }
        if stopped { return .stopped }
        if failed { return .failed }
        return finished ? .done : .stopped
    }
}

/// The background agents a list still has to ask the registry about.
func subagentTasksToPoll(_ calls: [SubagentCall], tasks: [String: SubagentTaskStatus], gone: Set<String>) -> [String] {
    var out: [String] = []
    for c in calls {
        guard c.isBackground, let id = c.taskId, !gone.contains(id), tasks[id]?.isRunning != false, !out.contains(id) else { continue }
        out.append(id)
    }
    return out
}

@MainActor @Observable
final class SubagentModel {
    let threadId: String
    let toolCallId: String
    private(set) var transcript: ChatMessage?
    /// A live snapshot is current: the agent is streaming now.
    private(set) var live = false
    private(set) var liveTaskId: String?
    private(set) var task: SubagentTaskStatus?
    private(set) var loaded = false
    private(set) var resuming = false
    private(set) var resumeError: String?

    init(threadId: String, toolCallId: String) {
        self.threadId = threadId
        self.toolCallId = toolCallId
    }

    func running(_ call: SubagentCall, generating: Bool) -> Bool {
        if let task { return task.isRunning }
        if live { return true }
        return call.initialRunning(generating: generating)
    }

    /// Keep the transcript current while the agent runs; one read once it
    /// has finished. `current` gives the Task call as the thread has it now.
    func run(_ api: BinyAPI, current: () -> (SubagentCall, Bool)) async {
        while !Task.isCancelled {
            let (call, generating) = current()
            let snapshot = try? await api.liveSubagents(threadId: threadId).first { $0.toolCallId == toolCallId }
            if let snapshot {
                transcript = snapshot.message
                liveTaskId = snapshot.taskId ?? liveTaskId
            } else if live || !loaded || !running(call, generating: generating) {
                // Just finished, first look, or the last read: the stored row.
                if let stored = try? await api.subagentMessages(threadId: threadId).last(where: { $0.toolCallId == toolCallId }) {
                    transcript = stored.message
                    liveTaskId = stored.taskId ?? liveTaskId
                }
            }
            live = snapshot != nil
            if let id = liveTaskId ?? call.taskId, !call.finished || call.snapshotStatus.map(SubagentTaskStatus.running.contains) == true || task?.isRunning == true {
                task = try? await api.agentTask(id)
            }
            loaded = true
            guard running(call, generating: generating) || resuming else { return }
            try? await Task.sleep(for: .milliseconds(1500))
        }
    }

    func resume(_ api: BinyAPI, taskId: String) async {
        resuming = true
        resumeError = nil
        do {
            let resumed = try await api.resumeAgentTask(taskId)
            if let newId = resumed.id, !newId.isEmpty {
                liveTaskId = newId
            }
            if let st = resumed.task {
                task = st
            }
            Haptics.notify(.success)
            if resumed.task?.isRunning != true {
                // Older servers may omit the running task payload; give the poll a beat to catch up.
                try? await Task.sleep(for: .seconds(2))
            }
        } catch {
            resumeError = error.localizedDescription
            Haptics.notify(.error)
        }
        resuming = false
    }
}

struct SubagentDetailView: View {
    let part: Part
    let threadId: String
    @AppEnvironment private var app
    @Environment(ThreadModel.self) private var thread: ThreadModel?
    @State private var model: SubagentModel?
    @State private var showPrompt = false
    @State private var runToken = 0
    /// The page opens on its tail — the newest step and its answer — and
    /// follows new steps while the reader stays there (Discord: tangcuyu).
    @State private var following = true
    @State private var nearEnd = true

    /// The call as the thread has it now (the sheet opened on a copy).
    private var current: SubagentCall {
        SubagentCall(part: part.toolCallId.flatMap { thread?.part(toolCallId: $0) } ?? part)
    }
    private var generating: Bool { thread?.isGenerating ?? false }

    var body: some View {
        let call = current
        let running = model?.running(call, generating: generating) ?? call.initialRunning(generating: generating)
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                VStack(alignment: .leading, spacing: 6) {
                    Text(call.description)
                        .font(.title3.weight(.semibold))
                        .fixedSize(horizontal: false, vertical: true)
                        .textSelection(.enabled)
                    statusLine(call, running: running)
                }
                if call.canResume, !running, let id = model?.liveTaskId ?? call.taskId {
                    resumeCard(taskId: id, stopped: call.stopped && !call.interrupted)
                }
                if let prompt = call.prompt, !prompt.isEmpty {
                    DisclosureGroup(isExpanded: $showPrompt) {
                        Text(prompt)
                            .font(.callout)
                            .foregroundStyle(Theme.Text.primary)
                            .textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.top, 6)
                    } label: {
                        Text("Prompt").font(.subheadline.weight(.medium)).foregroundStyle(Theme.Text.primary)
                    }
                    .tint(Theme.Text.secondary)
                }
                transcript(call, running: running)
                if let e = model?.task?.error ?? call.error, !running, !call.interrupted {
                    Text(e).font(.callout).foregroundStyle(Theme.Text.destructive).textSelection(.enabled)
                }
            }
            .padding(Theme.Spacing.gutter)
        }
        .chatScrollAnchor(following: following)
        .onScrollNearEnd { nearEnd = $0 }
        .onScrollDrag { dragging in following = dragging ? false : nearEnd }
        .navigationTitle(call.agentType ?? String(localized: "Subagent"))
        .navigationBarTitleDisplayMode(.inline)
        .task(id: runToken) {
            guard let api = app.api, let id = part.toolCallId else { return }
            let m = model ?? SubagentModel(threadId: threadId, toolCallId: id)
            model = m
            await m.run(api) { (current, generating) }
        }
        .onChange(of: running) { _, now in
            // The parent turn picked the agent up again (a resume, a steer):
            // start polling once more.
            if now { runToken += 1 }
        }
    }

    @ViewBuilder
    private func statusLine(_ call: SubagentCall, running: Bool) -> some View {
        HStack(spacing: 6) {
            if running {
                Spinner(size: .mini)
                Text(model?.live == true ? "Working" : "Running")
            } else if call.interrupted {
                Image(systemName: "pause.circle.fill")
                Text("Interrupted")
            } else if call.stopped && (model?.task?.status ?? "failed") == "failed" {
                Image(systemName: "stop.circle")
                Text("Stopped")
            } else if call.part.state == "output-error" || (model?.task?.status ?? call.snapshotStatus) == "failed" {
                Image(systemName: "xmark.circle.fill").foregroundStyle(Theme.Text.destructive)
                Text("Failed")
            } else if call.finished {
                Image(systemName: "checkmark.circle.fill")
                Text("Done")
            } else {
                Image(systemName: "stop.circle")
                Text("Stopped")
            }
            if let n = model?.transcript?.parts.filter(\.isTool).count, n > 0 {
                Text("·").foregroundStyle(.tertiary)
                Text(n == 1 ? "1 tool call" : "\(n) tool calls")
            }
            if let m = call.model {
                Text("·").foregroundStyle(.tertiary)
                Text(m).lineLimit(1)
            }
        }
        .font(.subheadline)
        .foregroundStyle(Theme.Text.secondary)
        .contentTransition(.interpolate)
        .animation(Motion.snappy, value: running)
    }

    private func resumeCard(taskId: String, stopped: Bool) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(
                stopped
                    ? "This agent stopped before it finished. Resume it from where it stopped; its answer goes back to the chat."
                    : "The computer quit while this agent was working. Resume it from where it stopped; its answer goes back to the chat."
            )
                .font(.callout)
                .foregroundStyle(Theme.Text.secondary)
                .fixedSize(horizontal: false, vertical: true)
            Button {
                Haptics.impact(.light)
                guard let api = app.api, let model else { return }
                Task {
                    await model.resume(api, taskId: taskId)
                    runToken += 1
                }
            } label: {
                HStack(spacing: 6) {
                    if model?.resuming == true { Spinner(size: .mini) } else { Image(systemName: "arrow.clockwise") }
                    Text(model?.resuming == true ? "Resuming…" : "Resume")
                }
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Theme.Text.primary)
                .padding(.horizontal, 16)
                .padding(.vertical, 9)
                .contentShape(Capsule())
                .floatingChrome(Capsule(), interactive: false)
            }
            .buttonStyle(.pressable)
            .disabled(model?.resuming == true || !app.status.isOnline)
            if let e = model?.resumeError {
                Text(e).font(.footnote).foregroundStyle(Theme.Text.destructive)
            }
        }
    }

    @ViewBuilder
    private func transcript(_ call: SubagentCall, running: Bool) -> some View {
        if let t = model?.transcript, !t.parts.isEmpty {
            // The agent's own turn, drawn like any reply. Not the thread's
            // message: no retry, and its tool rows open their own sheets.
            MessageRow(message: t, isLast: true, generating: running && model?.live == true)
                .environment(nil as ThreadModel?)
                .environment(\.holdSettledActivity, false)
                .padding(.horizontal, -Theme.Spacing.gutter)
            if !running, let r = model?.task?.result ?? call.result, !t.plainText.contains(r.prefix(200)) {
                resultSection(r)
            }
        } else if model?.loaded != true || running {
            HStack(spacing: 8) {
                Spinner(size: .small)
                Text(model?.loaded == true ? "Starting…" : "Loading…").font(.callout).foregroundStyle(Theme.Text.secondary)
            }
            .padding(.vertical, 8)
        } else if let r = model?.task?.result ?? call.result {
            resultSection(r)
        } else if call.error == nil {
            Text("No transcript").font(.callout).foregroundStyle(.tertiary)
        }
    }

    private func resultSection(_ text: String) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Result").font(.caption.weight(.semibold)).foregroundStyle(Theme.Text.secondary)
            MarkdownText(text: text)
        }
    }
}

/// One subagent, from tapping its Task row.
struct SubagentSheet: View {
    let part: Part
    let threadId: String
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            SubagentDetailView(part: part, threadId: threadId)
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }
}

/// Every subagent the chat has started, newest first.
struct SubagentListSheet: View {
    let threadId: String
    @Environment(ThreadModel.self) private var thread: ThreadModel?
    @Environment(\.dismiss) private var dismiss
    @State private var path: [String] = []
    @State private var tasks: [String: SubagentTaskStatus] = [:]
    @State private var gone: Set<String> = []
    @AppEnvironment private var app

    private var calls: [Part] { (thread?.subagentCalls ?? []).reversed() }
    private var toPoll: [String] { subagentTasksToPoll(calls.map(SubagentCall.init(part:)), tasks: tasks, gone: gone) }

    private func rowState(_ c: SubagentCall) -> SubagentRowState {
        c.rowState(generating: thread?.isGenerating ?? false, task: c.taskId.flatMap { tasks[$0] }, gone: c.taskId.map(gone.contains) ?? false)
    }

    /// Ask the registry about each background agent until none is left running.
    private func pollTasks() async {
        while !Task.isCancelled {
            let ids = toPoll
            guard !ids.isEmpty, let api = app.api else { return }
            for id in ids {
                do {
                    if let t = try await api.agentTask(id) { tasks[id] = t } else { gone.insert(id) }
                } catch {}
            }
            try? await Task.sleep(for: .seconds(3))
        }
    }

    var body: some View {
        NavigationStack(path: $path) {
            List {
                ForEach(calls) { p in
                    NavigationLink(value: p.id) {
                        SubagentRow(call: SubagentCall(part: p), state: rowState(SubagentCall(part: p)))
                    }
                }
            }
            .listStyle(.insetGrouped)
            .overlay {
                if calls.isEmpty {
                    ContentUnavailableView("No Subagents", systemImage: "person.2", description: Text("Agents this chat delegates to show up here."))
                }
            }
            .task(id: toPoll) { await pollTasks() }
            .navigationTitle("Subagents")
            .navigationBarTitleDisplayMode(.inline)
            .navigationDestination(for: String.self) { id in
                if let p = calls.first(where: { $0.id == id }) {
                    SubagentDetailView(part: p, threadId: threadId)
                }
            }
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            #if DEBUG
            .task {
                // After the chat has loaded its messages.
                try? await Task.sleep(for: .seconds(2))
                if DevFlags.subagents == "detail", path.isEmpty, let first = calls.first { path = [first.id] }
            }
            #endif
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }
}

private struct SubagentRow: View {
    let call: SubagentCall
    let state: SubagentRowState

    var body: some View {
        HStack(spacing: 12) {
            Group {
                switch state {
                case .running: Spinner(size: .small)
                case .interrupted: Image(systemName: "pause.circle")
                case .failed: Image(systemName: "xmark.circle").foregroundStyle(Theme.Text.destructive)
                case .done: Image(systemName: "checkmark.circle")
                case .stopped: Image(systemName: "stop.circle")
                }
            }
            .font(.body)
            .foregroundStyle(Theme.Text.secondary)
            .frame(width: 22)
            VStack(alignment: .leading, spacing: 2) {
                Text(call.description).font(.body).lineLimit(2)
                if let sub = [call.agentType, call.interrupted ? String(localized: "Interrupted") : nil].compactMap({ $0 }).first {
                    Text(sub).font(.caption).foregroundStyle(Theme.Text.secondary).lineLimit(1)
                }
            }
        }
        .padding(.vertical, 2)
    }
}

private extension View {
    /// Whether the scroll view sits at (or within a few points of) its end.
    /// Nothing before iOS 18, where the anchor alone keeps the end.
    @ViewBuilder
    func onScrollNearEnd(_ action: @escaping (Bool) -> Void) -> some View {
        if #available(iOS 18, *) {
            onScrollGeometryChange(for: Bool.self) { g in
                g.contentOffset.y >= g.endOffsetY - 24
            } action: { _, near in action(near) }
        } else {
            self
        }
    }
}
