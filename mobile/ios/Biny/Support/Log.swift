// Unified logging. Every line goes three places: the system log (Console.app,
// `log stream`), an in-app ring buffer that Settings → Connection log
// shows, and a small file that survives a relaunch — because a phone in the
// wild has no other way to tell us what its tunnel and thread socket were
// doing when a message failed to land, and the reader usually kills the app
// before thinking to copy the log.

import Foundation
import os
import UIKit

enum Log {
    static let relay = LogChannel("relay")
    static let socket = LogChannel("socket")
    static let chat = LogChannel("chat")
    static let translate = LogChannel("translate")
    static let app = LogChannel("app")
    static let view = LogChannel("view")
    static let dictation = LogChannel("dictation")

    /// One line that says which phone, which OS and which build wrote the
    /// log that follows; the first thing a copied log shows.
    @MainActor static var deviceLine: String {
        let d = UIDevice.current
        let screen = AppWindow.size
        return "Biny \(Bundle.main.versionString) · \(d.model) \(d.systemName) \(d.systemVersion) · \(Int(screen.width))×\(Int(screen.height))@\(Int(AppWindow.scale))x · \(hardwareModel)"
    }

    private static var hardwareModel: String {
        var sys = utsname()
        uname(&sys)
        return withUnsafePointer(to: &sys.machine) {
            $0.withMemoryRebound(to: CChar.self, capacity: Int(_SYS_NAMELEN)) { String(cString: $0) }
        }
    }
}

struct LogChannel: Sendable {
    let category: String
    private let logger: Logger

    init(_ category: String) {
        self.category = category
        logger = Logger(subsystem: "com.biny.mobile", category: category)
    }

    func info(_ message: String) {
        logger.info("\(message)")
        LogStore.shared.append(.init(level: .info, category: category, message: message))
    }

    func error(_ message: String) {
        logger.error("\(message)")
        LogStore.shared.append(.init(level: .error, category: category, message: message))
    }

    func debug(_ message: String) {
        logger.debug("\(message)")
    }
}

struct LogEntry: Identifiable, Sendable, Equatable {
    enum Level: Sendable { case info, error }
    let id = UUID()
    let at: Date
    let level: Level
    let category: String
    let message: String

    init(level: Level, category: String, message: String, at: Date = Date()) {
        self.at = at
        self.level = level
        self.category = category
        self.message = message
    }
}

/// Bounded, lock-protected: writers are actors and background tasks, the
/// reader is the diagnostics screen. Mirrored to a file, one line per
/// entry, so the previous launch's tail is still there after a relaunch.
final class LogStore: @unchecked Sendable {
    static let shared = LogStore()
    private let lock = NSLock()
    private var entries: [LogEntry] = []
    private let capacity = 600
    /// How much of the previous launch to carry over.
    private let carried = 300
    private let io = DispatchQueue(label: "com.biny.mobile.log", qos: .utility)
    private let file: URL?
    private var handle: FileHandle?

    private init() {
        let dir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
        file = dir?.appendingPathComponent("connection.log")
        // The first thing on the queue, so every line appended meanwhile is
        // written after the tail it rewrites. Read here, it held the first
        // frames of every launch on parsing the last launch's dates.
        io.async { [self] in restore() }
    }

    func append(_ e: LogEntry) {
        lock.lock()
        entries.append(e)
        if entries.count > capacity { entries.removeFirst(entries.count - capacity) }
        lock.unlock()
        let line = Self.serialize(e)
        io.async { [self] in
            guard let data = (line + "\n").data(using: .utf8) else { return }
            try? handle?.write(contentsOf: data)
        }
    }

    func snapshot() -> [LogEntry] {
        lock.lock(); defer { lock.unlock() }
        return entries
    }

    func clear() {
        lock.lock(); entries.removeAll(); lock.unlock()
        io.async { [self] in
            try? handle?.truncate(atOffset: 0)
        }
    }

    static let stamp: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "HH:mm:ss.SSS"
        return f
    }()

    func text(since: Date? = nil) -> String {
        snapshot().filter { since == nil || $0.at >= since! }.map { "\(Self.stamp.string(from: $0.at)) [\($0.category)] \($0.level == .error ? "ERROR " : "")\($0.message)" }.joined(separator: "\n")
    }

    // MARK: File mirror

    nonisolated(unsafe) private static let iso: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()

    private static func serialize(_ e: LogEntry) -> String {
        let msg = e.message.replacingOccurrences(of: "\n", with: "⏎")
        return "\(iso.string(from: e.at))\t\(e.level == .error ? "E" : "I")\t\(e.category)\t\(msg)"
    }

    private static func parse(_ line: Substring) -> LogEntry? {
        let f = line.split(separator: "\t", maxSplits: 3, omittingEmptySubsequences: false)
        guard f.count == 4, let at = iso.date(from: String(f[0])) else { return nil }
        return LogEntry(level: f[1] == "E" ? .error : .info, category: String(f[2]), message: String(f[3]), at: at)
    }

    /// Reads the tail of the previous launch, rewrites the file to just
    /// that tail, and opens it for appending. Runs on `io`.
    private func restore() {
        guard let file else { return }
        let fm = FileManager.default
        var previous: [LogEntry] = []
        if let data = try? Data(contentsOf: file), let s = String(data: data, encoding: .utf8) {
            previous = s.split(separator: "\n").suffix(carried).compactMap(Self.parse)
        }
        if let last = previous.last {
            let gap = Int(Date().timeIntervalSince(last.at))
            previous.append(.init(level: .info, category: "app", message: "— relaunch (\(gap)s after the last line above) —"))
        }
        lock.lock()
        entries = previous + entries
        if entries.count > capacity { entries.removeFirst(entries.count - capacity) }
        lock.unlock()
        let tail = previous.map(Self.serialize).joined(separator: "\n")
        try? (tail.isEmpty ? "" : tail + "\n").write(to: file, atomically: true, encoding: .utf8)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        var url = file
        try? url.setResourceValues(values)
        if !fm.fileExists(atPath: file.path) { fm.createFile(atPath: file.path, contents: nil) }
        handle = try? FileHandle(forWritingTo: file)
        _ = try? handle?.seekToEnd()
    }
}
