// The phone's own account of its tunnel and thread socket, for the moments
// a message fails to land and there is no Mac console to look at.

import CoreTransferable
import SwiftUI
import UniformTypeIdentifiers

/// How far back an exported log reaches.
enum LogRange: String, CaseIterable, Identifiable {
    case tenMinutes, hour, all
    var id: String { rawValue }
    var title: LocalizedStringKey {
        switch self {
        case .tenMinutes: "Last 10 Minutes"
        case .hour: "Last Hour"
        case .all: "Everything"
        }
    }
    var since: Date? {
        switch self {
        case .tenMinutes: Date().addingTimeInterval(-600)
        case .hour: Date().addingTimeInterval(-3600)
        case .all: nil
        }
    }
}

/// The log as a .txt file, written only when it is shared (Discord: Been —
/// pasting a long log into a chat from a phone is hard).
struct LogFile: Transferable {
    let text: String
    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(exportedContentType: .plainText) { f in
            let stamp = Date().formatted(.iso8601.year().month().day().time(includingFractionalSeconds: false)).replacingOccurrences(of: ":", with: "")
            let url = FileManager.default.temporaryDirectory.appendingPathComponent("biny-connection-log-\(stamp).txt")
            try f.text.write(to: url, atomically: true, encoding: .utf8)
            return SentTransferredFile(url)
        }
    }
}

struct ConnectionLogView: View {
    @AppEnvironment private var app
    @State private var entries: [LogEntry] = []
    @State private var copied = false
    @State private var range: LogRange = .all

    var body: some View {
        Group {
            if entries.isEmpty {
                ContentUnavailableView("Nothing logged yet", systemImage: "waveform.path", description: Text("Connection and send activity shows up here."))
            } else {
                ScrollViewReader { proxy in
                    List {
                        ForEach(entries) { e in
                            Row(entry: e)
                                .listRowInsets(EdgeInsets(top: SettingsGrid.plainRowPadY, leading: SettingsGrid.pageMarginX, bottom: SettingsGrid.plainRowPadY, trailing: SettingsGrid.pageMarginX))
                                .listRowSeparator(.hidden)
                                .listRowBackground(Color.clear)
                                .id(e.id)
                        }
                    }
                    .listStyle(.plain)
                    .onAppear { if let last = entries.last { proxy.scrollTo(last.id, anchor: .bottom) } }
                }
            }
        }
        .background(Theme.Surface.background)
        .navigationTitle("Connection log")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Picker("Range", selection: $range) {
                        ForEach(LogRange.allCases) { Text($0.title).tag($0) }
                    }
                    Divider()
                    Button {
                        UIPasteboard.general.string = exportText
                        Haptics.selection()
                        withAnimation(Motion.snappy) { copied = true }
                        Task { try? await Task.sleep(for: .seconds(1.5)); withAnimation(Motion.snappy) { copied = false } }
                    } label: {
                        Label("Copy", systemImage: "doc.on.doc")
                    }
                    ShareLink(item: LogFile(text: exportText), preview: SharePreview("biny-connection-log.txt")) {
                        Label("Share as File", systemImage: "square.and.arrow.up")
                    }
                } label: {
                    Image(systemName: copied ? "checkmark" : "square.and.arrow.up")
                }
                .accessibilityLabel("Export log")
                .disabled(entries.isEmpty)
            }
        }
        .task {
            entries = LogStore.shared.snapshot()
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1))
                let fresh = LogStore.shared.snapshot()
                if fresh != entries { entries = fresh }
            }
        }
    }

    private var exportText: String {
        header + "\n" + LogStore.shared.text(since: range.since)
    }

    private var header: String {
        let status: String
        switch app.status {
        case .online: status = app.route.map { "connected (\($0.rawValue)\(app.road.map { ", \($0.rawValue)" } ?? ""))" } ?? "connected"
        case .connecting: status = "connecting"
        case .offline(let m): status = "offline: \(m)"
        case .unpaired: status = "unpaired"
        }
        return "\(Log.deviceLine) · \(status) · \(Date().formatted(date: .abbreviated, time: .standard))"
    }

    private struct Row: View {
        let entry: LogEntry

        var body: some View {
            VStack(alignment: .leading, spacing: SettingsGrid.plainRowGapY) {
                HStack(spacing: SettingsGrid.plainRowGapX) {
                    Text(LogStore.stamp.string(from: entry.at))
                    Text(entry.category)
                        .padding(.horizontal, SettingsGrid.tagPadX).padding(.vertical, SettingsGrid.tagPadY)
                        .background(Theme.Surface.code, in: RoundedRectangle(cornerRadius: SettingsGrid.tagRadius))
                }
                .font(.caption2.monospaced())
                .foregroundStyle(Theme.Text.tertiary)
                Text(entry.message)
                    .font(.caption.monospaced())
                    .foregroundStyle(entry.level == .error ? Theme.Text.destructive : Theme.Text.primary)
                    .textSelection(.enabled)
            }
        }
    }
}
