import Foundation

/// The whole of a picked file, read off the main thread: one in iCloud Drive
/// may still have to come down.
func pickedFile(_ url: URL) async -> Data? {
    await Task.detached(priority: .userInitiated) { try? Data(contentsOf: url) }.value
}
