import CoreGraphics
import Foundation

/// A display's resolutions, read and changed from the remote screen's
/// viewer (`/ws/screen` display_modes / display_mode): the "looks like"
/// sizes System Settings → Displays offers, each once, the sharper HiDPI
/// mode of a size taken where both exist.
enum DisplayModes {
    private static let options = [kCGDisplayShowDuplicateLowResolutionModes: kCFBooleanTrue] as CFDictionary

    private static func all(_ id: CGDirectDisplayID) -> [CGDisplayMode] {
        ((CGDisplayCopyAllDisplayModes(id, options) as? [CGDisplayMode]) ?? []).filter { $0.isUsableForDesktopGUI() }
    }

    private static func hidpi(_ m: CGDisplayMode) -> Bool { m.pixelWidth > m.width }

    private static func same(_ a: CGDisplayMode, _ b: CGDisplayMode) -> Bool {
        a.width == b.width && a.height == b.height && a.pixelWidth == b.pixelWidth && a.pixelHeight == b.pixelHeight
    }

    private static func displayID(_ raw: Int?) throws -> CGDirectDisplayID {
        let id = raw.map { CGDirectDisplayID(truncatingIfNeeded: $0) } ?? CGMainDisplayID()
        guard CGDisplayIsActive(id) != 0 else { throw CUError.invalidArg("display \(id) is not active") }
        return id
    }

    /// The display's sizes, smallest first; one is `current`.
    static func list(displayID raw: Int?) throws -> [String: Any] {
        let id = try displayID(raw)
        guard let cur = CGDisplayCopyDisplayMode(id) else { throw CUError.internalError("no mode for display \(id)") }
        var best: [String: CGDisplayMode] = [:]
        for m in all(id) {
            let key = "\(m.width)x\(m.height)"
            guard let had = best[key] else { best[key] = m; continue }
            // The current one stands for its size; else the sharper, then the faster.
            if same(had, cur) { continue }
            if same(m, cur) || (hidpi(m) && !hidpi(had)) || (hidpi(m) == hidpi(had) && m.refreshRate > had.refreshRate) {
                best[key] = m
            }
        }
        let sorted = best.values.sorted { ($0.width, $0.height) < ($1.width, $1.height) }
        let modes: [[String: Any]] = sorted.map { m in
            [
                "width": m.width, "height": m.height,
                "pixel_width": m.pixelWidth, "pixel_height": m.pixelHeight,
                "hidpi": hidpi(m),
                "current": m.width == cur.width && m.height == cur.height,
            ]
        }
        return ["display_id": Int(id), "modes": modes]
    }

    /// Switches the display to the w×h (points) size, as System Settings
    /// would: kept after Alma quits.
    static func set(displayID raw: Int?, width: Int, height: Int, hidpi want: Bool?) throws -> [String: Any] {
        let id = try displayID(raw)
        let cur = CGDisplayCopyDisplayMode(id)
        let fits = all(id).filter { $0.width == width && $0.height == height }
        guard !fits.isEmpty else { throw CUError.invalidArg("display \(id) has no \(width)×\(height) mode") }
        let sharp = want ?? fits.contains(where: hidpi)
        let pool = fits.filter { hidpi($0) == sharp }.isEmpty ? fits : fits.filter { hidpi($0) == sharp }
        // The refresh rate it has now where that size has it, else the fastest.
        let mode = pool.first(where: { $0.refreshRate == cur?.refreshRate }) ?? pool.max(by: { $0.refreshRate < $1.refreshRate })!
        if let cur, same(cur, mode) { return try list(displayID: Int(id)) }
        var config: CGDisplayConfigRef?
        guard CGBeginDisplayConfiguration(&config) == .success, let config else {
            throw CUError.internalError("could not begin a display configuration")
        }
        let r = CGConfigureDisplayWithDisplayMode(config, id, mode, nil)
        guard r == .success else {
            CGCancelDisplayConfiguration(config)
            throw CUError.internalError("display \(id) refused \(width)×\(height) (\(r.rawValue))")
        }
        let done = CGCompleteDisplayConfiguration(config, .permanently)
        guard done == .success else { throw CUError.internalError("display \(id) refused \(width)×\(height) (\(done.rawValue))") }
        return try list(displayID: Int(id))
    }
}
