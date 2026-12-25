#if DEBUG
import SwiftUI
import UIKit

/// The full-screen picture viewer with no pairing (BINY_DEV_SCREEN=viewer):
/// a dozen Mac-sized screenshots to page through and zoom. The line at the
/// bottom says what the app holds and has spent: "MB now/peak, main ms".
struct DevViewerSurface: View {
    @Environment(AppModel.self) private var app: AppModel?
    @State private var item: Lightbox.Item?
    @State private var cost = ""
    private static let count = 12

    var body: some View {
        ZStack(alignment: .bottom) {
            Color.black.ignoresSafeArea()
            if let item {
                ImageLightboxView(item: item, dismiss: { self.item = nil }, onEdit: { _ in })
            } else {
                Text("closed").foregroundStyle(.white).accessibilityIdentifier("viewer.closed")
            }
            Text(cost).font(.caption2.monospacedDigit()).foregroundStyle(.gray)
                .accessibilityIdentifier("viewer.cost")
                .allowsHitTesting(false)
        }
        .task {
            let backend = DevPictures()
            app?.useBackendForTesting(backend)
            await backend.draw(Self.count)
            let urls = (0..<Self.count).map { "/api/pic/\($0).png" }
            guard let first = await ImageCache.shared.image(for: urls[0], api: app?.api) else { return }
            try? await Task.sleep(for: .seconds(1))
            DevCost.resetPeak()
            cost = DevCost.line
            try? await Task.sleep(for: .seconds(2))
            DevCost.restart()
            item = Lightbox.Item(image: first, url: urls[0], urls: urls)
            try? await Task.sleep(for: .milliseconds(1500))
            // Paging counts from here, opening on its own.
            let opening = "opening \(DevCost.passes); "
            DevCost.restart()
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(500))
                cost = DevCost.line + ", " + opening + DevCost.passes
            }
        }
    }
}

@MainActor private enum DevCost {
    static var peak = 0

    static func resetPeak() { peak = 0 }

    static var line: String {
        var info = task_vm_info_data_t()
        var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size)
        let ok = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count) }
        }
        let now = ok == KERN_SUCCESS ? Int(info.phys_footprint >> 20) : -1
        peak = max(peak, now)
        var ts = timespec()
        clock_gettime(CLOCK_THREAD_CPUTIME_ID, &ts)
        return "\(now)/\(peak) MB \(ts.tv_sec * 1000 + ts.tv_nsec / 1_000_000) ms"
    }

    static var passes: String { "over 8.3 ms: \(late), longest \(Int(longest)) ms" }

    /// Passes of the main run loop that worked longer than a 120 Hz frame.
    private static var late = 0
    private static var longest = 0.0
    private static var began = 0.0
    private static var observer: CFRunLoopObserver?

    static func watch() {
        guard observer == nil else { return }
        let o = CFRunLoopObserverCreateWithHandler(nil, CFRunLoopActivity.allActivities.rawValue, true, .max) { _, activity in
            MainActor.assumeIsolated {
                let ms = Double(clock_gettime_nsec_np(CLOCK_THREAD_CPUTIME_ID)) / 1e6
                if activity == .afterWaiting || activity == .entry { began = ms }
                guard activity == .beforeWaiting || activity == .exit, began > 0 else { return }
                if ms - began > 8.3 { late += 1 }
                longest = max(longest, ms - began)
                began = 0
            }
        }
        observer = o
        CFRunLoopAddObserver(CFRunLoopGetMain(), o, .commonModes)
    }

    static func restart() {
        watch()
        late = 0
        longest = 0
        resetPeak()
    }
}

/// Answers `/api/pic/<n>.png` with a 3456 x 2234 screenshot of small print.
private final class DevPictures: Backend, @unchecked Sendable {
    private var files: [String: Data] = [:]
    var displayName: String { "Mac mini" }
    var isEncrypted: Bool { true }

    func draw(_ count: Int) async {
        for i in 0..<count {
            files["/api/pic/\(i).png"] = await Task.detached { autoreleasepool { Self.shot(i) } }.value
        }
    }

    private nonisolated static func shot(_ n: Int) -> Data {
        let size = CGSize(width: 3456, height: 2234)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        format.preferredRange = .standard
        return UIGraphicsImageRenderer(size: size, format: format).pngData { ctx in
            UIColor(hue: CGFloat(n) / 12, saturation: 0.5, brightness: 0.55, alpha: 1).setFill()
            ctx.fill(CGRect(origin: .zero, size: size))
            for w in 0..<3 {
                let box = CGRect(x: 120 + CGFloat(w) * 1040, y: 160 + CGFloat(w) * 120, width: 1000, height: 1600)
                (w == 1 ? UIColor(white: 0.12, alpha: 1) : .white).setFill()
                ctx.fill(box)
                let ink: UIColor = w == 1 ? .white : .black
                for l in 0..<60 {
                    ("\(n).\(w).\(l) let value = try await fetch(path, retries: \(l * 7 % 13)) // small print" as NSString)
                        .draw(at: CGPoint(x: box.minX + 24, y: box.minY + 20 + CGFloat(l) * 26),
                              withAttributes: [.font: UIFont.monospacedSystemFont(ofSize: 18, weight: .regular), .foregroundColor: ink])
                }
            }
            ("Shot \(n)" as NSString).draw(at: CGPoint(x: 140, y: 1960),
                                          withAttributes: [.font: UIFont.boldSystemFont(ofSize: 160), .foregroundColor: UIColor.white])
        }
    }

    func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
        guard let file = files[path] else { return HTTPResponse(status: 404, headers: [:], body: Data()) }
        return HTTPResponse(status: 200, headers: ["content-type": "image/png"], body: file)
    }

    func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) {
        throw URLError(.unsupportedURL)
    }

    func socket(path: String) async throws -> any BackendSocket { throw URLError(.unsupportedURL) }
    func shutdown() async {}
}
#endif
