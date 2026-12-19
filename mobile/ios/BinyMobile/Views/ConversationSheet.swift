import SwiftUI

/// 点标题打开的「这条对话」：改名、查找、模型、思考强度和上下文放在一处。
struct ConversationSheet: View {
    private enum Compaction: Equatable { case idle, running, done, later, failed(String) }

    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    let model: SessionModel
    let title: String
    let onFind: () -> Void
    @State private var name = ""
    @State private var saving = false
    @State private var renameFailure: String?
    @State private var showModels = false
    @State private var compaction = Compaction.idle

    private var trimmed: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var online: Bool { app.phase == .connected }

    var body: some View {
        NavigationStack {
            GroupedForm {
                if app.supports(.sessionMeta) {
                    Section {
                        HStack(spacing: 8) {
                            TextField("对话名称", text: $name).submitLabel(.done).onSubmit { Task { await rename() } }
                            if saving {
                                ProgressView().controlSize(.small)
                            } else if !trimmed.isEmpty && trimmed != title {
                                Button("保存") { Task { await rename() } }.fontWeight(.medium).disabled(!online)
                            }
                        }
                        .frame(minHeight: 32)
                    } header: { Text("名称") } footer: {
                        if let renameFailure { Text(renameFailure).foregroundStyle(Palette.red) }
                    }
                }
                Section {
                    if app.supports(.search) {
                        Button { dismiss(); onFind() } label: { row("在对话中查找", icon: "magnifyingglass") }.disabled(!online)
                    }
                    Button { showModels = true } label: { row("模型", icon: "sparkle", value: model.view?.model) }.disabled(!online)
                    if let context = model.context, !context.levels.isEmpty {
                        HStack(spacing: 12) {
                            Image(systemName: "brain").foregroundStyle(Palette.accent).frame(width: 24)
                            ThinkingPicker(session: model, context: context).tint(Palette.secondary)
                        }
                        .frame(minHeight: 32)
                        .disabled(!online || model.busy)
                    }
                }
                if app.supports(.sessionMeta) {
                    Section {
                        if let usage = model.context?.usage {
                            HStack(spacing: 12) {
                                UsageRing(fraction: usage.fraction ?? 0).frame(width: 24)
                                Text("上下文").foregroundStyle(Palette.text)
                                Spacer(minLength: 8)
                                Text(usage.summary).foregroundStyle(Palette.secondary).monospacedDigit()
                            }
                            .frame(minHeight: 32)
                            .accessibilityElement(children: .combine)
                        }
                        Button { Task { await compact() } } label: {
                            HStack {
                                row("压缩上下文", icon: "arrow.down.right.and.arrow.up.left")
                                if compaction == .running || model.tidying { ProgressView().controlSize(.small) }
                            }
                        }
                        .disabled(!online || model.runningRunId != nil || model.tidying || compaction == .running)
                    } footer: { compactionNote }
                }
            }
            .navigationTitle("这条对话")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { SheetDoneButton() } }
        }
        .presentationDetents([.medium, .large])
        .onAppear { if name.isEmpty { name = title } }
        .sheet(isPresented: $showModels) { ModelSheet(session: model) }
    }

    private func row(_ title: String, icon: String, value: String? = nil) -> some View {
        HStack(spacing: 12) {
            Image(systemName: icon).foregroundStyle(Palette.accent).frame(width: 24)
            Text(title).foregroundStyle(Palette.text)
            Spacer(minLength: 8)
            if let value { Text(value).foregroundStyle(Palette.secondary).lineLimit(1) }
        }
        .frame(minHeight: 32)
        .contentShape(Rectangle())
    }

    @ViewBuilder private var compactionNote: some View {
        switch compaction {
        case .failed(let message): Text(message).foregroundStyle(Palette.red)
        case .done: Text("已压缩，可以接着聊。")
        case .later: Text("还在压缩，可以先离开这一页。")
        case .idle, .running: Text(model.runningRunId == nil ? "把前面的内容收成摘要，给后面腾出空间。对话记录不会删除。" : "这一轮结束后才能压缩。")
        }
    }

    private func rename() async {
        guard !trimmed.isEmpty, trimmed != title, !saving else { return }
        saving = true
        defer { saving = false }
        renameFailure = nil
        if await model.rename(to: trimmed) { Haptic.success() } else {
            // 失败说明就在输入框下面，不再到对话页重复一遍。
            renameFailure = model.error
            model.error = nil
        }
    }

    private func compact() async {
        compaction = .running
        do { compaction = try await model.compact() ? .done : .later }
        catch let failure as EngineError where failure.outcomeUnknown { compaction = .later }
        catch { compaction = .failed(error.localizedDescription) }
    }
}
