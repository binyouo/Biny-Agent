// Several files picked in Files, fetched from the Mac into a fresh temporary
// folder under their own names, so they can go on the pasteboard or out
// through the share sheet (WeChat, DingTalk, Save to Files…) as files.

import SwiftUI
import UIKit
import UniformTypeIdentifiers

@MainActor
enum FileExport {
    /// Downloads `paths` (relative to the source's root) one by one.
    static func download(_ ws: any FileSource, _ paths: [String]) async throws -> [URL] {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("export", isDirectory: true)
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        var used = Set<String>()
        var urls: [URL] = []
        for path in paths {
            let data = try await ws.fileBytes(path)
            let name = uniqueName((path as NSString).lastPathComponent, used: &used)
            let url = dir.appendingPathComponent(name)
            try data.write(to: url, options: .atomic)
            urls.append(url)
        }
        return urls
    }

    /// Two picked files can share a name when they sit in different folders.
    static func uniqueName(_ name: String, used: inout Set<String>) -> String {
        var candidate = name
        var n = 2
        let base = (name as NSString).deletingPathExtension
        let ext = (name as NSString).pathExtension
        while used.contains(candidate) {
            candidate = ext.isEmpty ? "\(base) \(n)" : "\(base) \(n).\(ext)"
            n += 1
        }
        used.insert(candidate)
        return candidate
    }

    /// Puts the files on the general pasteboard as files, each typed by its
    /// extension, so an app that takes pasted files gets them, not text.
    static func copy(_ urls: [URL]) {
        UIPasteboard.general.itemProviders = urls.map { url in
            let p = NSItemProvider(contentsOf: url) ?? NSItemProvider()
            p.suggestedName = url.lastPathComponent
            return p
        }
    }
}

/// The share sheet for files already on disk.
struct ActivitySheet: UIViewControllerRepresentable {
    let urls: [URL]

    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: urls, applicationActivities: nil)
    }

    func updateUIViewController(_ vc: UIActivityViewController, context: Context) {}
}

struct ExportedFiles: Identifiable {
    let id = UUID()
    let urls: [URL]
}
