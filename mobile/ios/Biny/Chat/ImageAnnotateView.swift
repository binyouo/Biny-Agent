// Mark up an image and hand it to the AI to edit: the phone's take on the
// desktop's Annotate & Edit. Draw on the spots to change (a box, a circle,
// an arrow or a free stroke); each mark gets a number and a note saying
// what to do there; an optional overall note covers the rest. Apply
// flattens the marks and numbers onto the image at full resolution and
// sends it with the notes, so the model can match "②" to the spot.
//
// Coordinates are normalized to [0, 1] of the image, the way the desktop
// annotator keeps them, so the same marks draw crisply at the fitted size
// on screen and at the image's own size on export.

import SwiftUI
import UIKit

enum ImageAnnotation {
    enum Tool: String, CaseIterable, Identifiable {
        case rect, ellipse, arrow, brush
        var id: String { rawValue }
        var symbol: String {
            switch self {
            case .rect: "rectangle"
            case .ellipse: "circle"
            case .arrow: "arrow.up.right"
            case .brush: "scribble"
            }
        }
        var label: String {
            switch self {
            case .rect: String(localized: "Box")
            case .ellipse: String(localized: "Circle")
            case .arrow: String(localized: "Arrow")
            case .brush: String(localized: "Draw")
            }
        }
    }

    enum Geometry: Equatable {
        case brush([CGPoint])
        case shape(Tool, CGPoint, CGPoint)

        var bounds: CGRect {
            switch self {
            case .brush(let pts):
                guard let f = pts.first else { return .zero }
                var r = CGRect(origin: f, size: .zero)
                for p in pts.dropFirst() { r = r.union(CGRect(origin: p, size: .zero)) }
                return r
            case .shape(_, let a, let b):
                return CGRect(x: min(a.x, b.x), y: min(a.y, b.y), width: abs(b.x - a.x), height: abs(b.y - a.y))
            }
        }

        /// Where the number sits: the first point of a stroke, the tail of
        /// an arrow, the top-left corner of a box or circle.
        var badgeAnchor: CGPoint {
            switch self {
            case .brush(let pts): pts.first ?? .zero
            case .shape(.arrow, let a, _): a
            case .shape: bounds.origin
            }
        }
    }

    struct Region: Identifiable, Equatable {
        let id: UUID
        var index: Int
        var geometry: Geometry
        var colorHex: String
        var label: String

        init(index: Int, geometry: Geometry, colorHex: String, label: String = "") {
            id = UUID()
            self.index = index
            self.geometry = geometry
            self.colorHex = colorHex
            self.label = label
        }
    }

    /// What Apply hands back: the flattened PNG plus the notes.
    struct Result: Sendable {
        struct Mark: Sendable {
            let index: Int
            let colorHex: String
            let label: String
        }
        /// The flattened image: JPEG for opaque pictures, PNG only when the
        /// source really has see-through pixels.
        let data: Data
        let mediaType: String
        let marks: [Mark]
        let note: String

        var filename: String { mediaType == "image/png" ? "annotated-edit.png" : "annotated-edit.jpg" }
    }

    /// The desktop's palette, in the same order.
    static let colors = ["#ef4444", "#f59e0b", "#84cc16", "#06b6d4", "#d946ef", "#ffffff"]

    /// Longest side of the exported image, like the desktop's canvas cap.
    static let maxExportSide: CGFloat = 2200

    // MARK: Geometry → paths

    static func path(for geometry: Geometry, in size: CGSize) -> Path {
        var path = Path()
        switch geometry {
        case .brush(let pts):
            guard let f = pts.first else { return path }
            path.move(to: scaled(f, size))
            for p in pts.dropFirst() { path.addLine(to: scaled(p, size)) }
        case .shape(.rect, let a, let b):
            path.addRect(rect(a, b, size))
        case .shape(.ellipse, let a, let b):
            path.addEllipse(in: rect(a, b, size))
        case .shape(.arrow, let a, let b):
            path.move(to: scaled(a, size))
            path.addLine(to: scaled(b, size))
        case .shape(.brush, let a, let b):
            path.move(to: scaled(a, size))
            path.addLine(to: scaled(b, size))
        }
        return path
    }

    /// The filled head of an arrow, sized to its stroke.
    static func arrowHead(for geometry: Geometry, in size: CGSize, lineWidth: CGFloat) -> Path? {
        guard case .shape(.arrow, let a0, let b0) = geometry else { return nil }
        let a = scaled(a0, size), b = scaled(b0, size)
        let angle = atan2(b.y - a.y, b.x - a.x)
        let head = max(lineWidth * 3.5, 10)
        var p = Path()
        p.move(to: b)
        p.addLine(to: CGPoint(x: b.x - head * cos(angle - .pi / 6), y: b.y - head * sin(angle - .pi / 6)))
        p.addLine(to: CGPoint(x: b.x - head * cos(angle + .pi / 6), y: b.y - head * sin(angle + .pi / 6)))
        p.closeSubpath()
        return p
    }

    static func lineWidth(for size: CGSize) -> CGFloat { max(2, (min(size.width, size.height) * 0.006).rounded()) }
    static func badgeRadius(for size: CGSize) -> CGFloat { max(10, (min(size.width, size.height) * 0.022).rounded()) }

    static func badgeCenter(for geometry: Geometry, in size: CGSize) -> CGPoint {
        let r = badgeRadius(for: size)
        let p = scaled(geometry.badgeAnchor, size)
        return CGPoint(x: min(max(p.x, r), size.width - r), y: min(max(p.y, r), size.height - r))
    }

    private static func scaled(_ p: CGPoint, _ size: CGSize) -> CGPoint { CGPoint(x: p.x * size.width, y: p.y * size.height) }
    private static func rect(_ a: CGPoint, _ b: CGPoint, _ size: CGSize) -> CGRect {
        CGRect(x: min(a.x, b.x) * size.width, y: min(a.y, b.y) * size.height, width: abs(b.x - a.x) * size.width, height: abs(b.y - a.y) * size.height)
    }

    // MARK: Export

    /// JPEG quality for the flattened export. 0.88 keeps marks and text crisp
    /// while a 2200 px picture lands around 300–600 KB instead of the 4–10 MB
    /// a PNG of the same frame costs; that PNG is what made Apply crawl over
    /// a phone uplink (the relay ships the whole body as one base64 frame).
    static let jpegQuality: CGFloat = 0.88

    /// Whether any pixel is actually see-through. Images that merely carry an
    /// alpha channel (every Mac screenshot does) count as opaque, so they can
    /// go out as JPEG. Samples a 64 px render: a hole big enough to matter
    /// in the edit survives the downscale as a non-opaque sample.
    nonisolated static func hasTransparency(_ image: UIImage) -> Bool {
        guard let cg = image.cgImage else { return false }
        switch cg.alphaInfo {
        case .none, .noneSkipFirst, .noneSkipLast: return false
        default: break
        }
        let side = 64
        var pixels = [UInt8](repeating: 0, count: side * side * 4)
        let drawn: Bool = pixels.withUnsafeMutableBytes { buf in
            guard let ctx = CGContext(data: buf.baseAddress, width: side, height: side, bitsPerComponent: 8, bytesPerRow: side * 4,
                                      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
            ctx.interpolationQuality = .low
            ctx.draw(cg, in: CGRect(x: 0, y: 0, width: side, height: side))
            return true
        }
        guard drawn else { return false }
        var i = 3
        while i < pixels.count {
            if pixels[i] < 250 { return true }
            i += 4
        }
        return false
    }

    /// The image with every mark and number painted on, at its own size
    /// (capped). Runs off the main actor: a 2200 px render is work.
    nonisolated static func flatten(_ image: UIImage, regions: [Region]) -> (data: Data, mediaType: String)? {
        let pxW = image.size.width * image.scale, pxH = image.size.height * image.scale
        guard pxW > 0, pxH > 0 else { return nil }
        let k = min(1, maxExportSide / max(pxW, pxH))
        let size = CGSize(width: (pxW * k).rounded(), height: (pxH * k).rounded())
        let transparent = hasTransparency(image)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = !transparent
        let renderer = UIGraphicsImageRenderer(size: size, format: format)
        let draw: (UIGraphicsImageRendererContext) -> Void = { ctx in
            image.draw(in: CGRect(origin: .zero, size: size))
            let cg = ctx.cgContext
            let width = lineWidth(for: size)
            let radius = badgeRadius(for: size)
            cg.setLineCap(.round)
            cg.setLineJoin(.round)
            cg.setLineWidth(width)
            for r in regions {
                let color = UIColor(hex: r.colorHex) ?? .systemRed
                cg.setStrokeColor(color.cgColor)
                cg.setFillColor(color.cgColor)
                cg.addPath(path(for: r.geometry, in: size).cgPath)
                cg.strokePath()
                if let head = arrowHead(for: r.geometry, in: size, lineWidth: width) {
                    cg.addPath(head.cgPath)
                    cg.fillPath()
                }
                let c = badgeCenter(for: r.geometry, in: size)
                let circle = CGRect(x: c.x - radius, y: c.y - radius, width: radius * 2, height: radius * 2)
                cg.setFillColor(color.cgColor)
                cg.fillEllipse(in: circle)
                cg.setStrokeColor(UIColor.black.withAlphaComponent(0.35).cgColor)
                cg.setLineWidth(max(2, radius * 0.12))
                cg.strokeEllipse(in: circle)
                cg.setLineWidth(width)
                let text = NSAttributedString(string: "\(r.index)", attributes: [
                    .font: UIFont.systemFont(ofSize: radius * 1.25, weight: .bold),
                    .foregroundColor: color.isLight ? UIColor(white: 0.07, alpha: 1) : UIColor.white,
                ])
                let bounds = text.size()
                text.draw(at: CGPoint(x: c.x - bounds.width / 2, y: c.y - bounds.height / 2 + radius * 0.05))
            }
        }
        if transparent { return (renderer.pngData(actions: draw), "image/png") }
        return (renderer.jpegData(withCompressionQuality: jpegQuality, actions: draw), "image/jpeg")
    }
}

// MARK: - The page

struct ImageAnnotateView: View {
    let image: UIImage
    let onCancel: () -> Void
    /// Upload + send; throws to keep the page up with the error shown.
    let onApply: @MainActor (ImageAnnotation.Result) async throws -> Void
    /// Hands the marked-up image to a message being written instead of
    /// sending it: a mark alone is enough, the words can follow there.
    var drafting = false
    /// The picture as sent, to paint the marks on when `image` is a smaller
    /// copy still standing in for it.
    var original: (@MainActor () async -> UIImage?)? = nil

    private enum Editing: Equatable {
        case region(UUID)
        case note
    }

    @State private var regions: [ImageAnnotation.Region] = []
    @State private var undone: [ImageAnnotation.Region] = []
    @State private var draft: ImageAnnotation.Geometry?
    @State private var tool: ImageAnnotation.Tool = .brush
    @State private var colorHex = ImageAnnotation.colors[0]
    @State private var note = ""
    @State private var editing: Editing?
    @State private var fieldText = ""
    @State private var applying = false
    @State private var failure: String?
    /// How far the picture is zoomed in, and how far it is moved from the
    /// middle, in points. Marks stay in image coordinates, so neither
    /// touches them.
    @State private var zoom: CGFloat = 1
    @State private var pan: CGSize = .zero
    @State private var pinch: Pinch?
    @FocusState private var fieldFocused: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var labeledCount: Int { regions.filter { !$0.label.trimmingCharacters(in: .whitespaces).isEmpty }.count }
    private var canApply: Bool {
        !applying && (labeledCount > 0 || (drafting && !regions.isEmpty) || !note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    }
    private var color: Color { Color(hex: colorHex) ?? .red }

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            stage
        }
        .safeAreaInset(edge: .top, spacing: 0) { topBar }
        .safeAreaInset(edge: .bottom, spacing: 0) { bottomBar }
        .preferredColorScheme(.dark)
        .alert("Couldn't send", isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(failure ?? "") }
        .onAppear {
            #if DEBUG
            if DevFlags.annotateSample { seedSample() }
            #endif
        }
    }

    // MARK: Top bar

    private var topBar: some View {
        HStack(spacing: 10) {
            Button(action: cancel) {
                Image(systemName: "xmark")
                    .font(.body.weight(.semibold))
                    .foregroundStyle(.white)
                    .frame(width: 40, height: 40)
                    .contentShape(Circle())
            }
            .buttonStyle(.pressable)
            .floatingChrome(Circle())
            .accessibilityLabel("Cancel")

            Spacer(minLength: 0)

            Button(action: undo) {
                Image(systemName: "arrow.uturn.backward")
                    .font(.body.weight(.semibold))
                    .foregroundStyle(.white)
                    .frame(width: 40, height: 40)
                    .contentShape(Circle())
            }
            .buttonStyle(.pressable)
            .floatingChrome(Circle())
            .disabled(regions.isEmpty)
            .opacity(regions.isEmpty ? 0.4 : 1)
            .accessibilityLabel("Undo")

            Button(action: redo) {
                Image(systemName: "arrow.uturn.forward")
                    .font(.body.weight(.semibold))
                    .foregroundStyle(.white)
                    .frame(width: 40, height: 40)
                    .contentShape(Circle())
            }
            .buttonStyle(.pressable)
            .floatingChrome(Circle())
            .disabled(undone.isEmpty)
            .opacity(undone.isEmpty ? 0.4 : 1)
            .accessibilityLabel("Redo")

            Button(action: apply) {
                HStack(spacing: 6) {
                    if applying {
                        ProgressView().controlSize(.small).tint(.white)
                    } else {
                        Image(systemName: drafting ? "text.badge.plus" : "paperplane.fill").font(.footnote.weight(.semibold))
                    }
                    Text(drafting ? "Add" : applying ? "Sending" : "Apply").font(.subheadline.weight(.semibold))
                }
                .foregroundStyle(.white)
                .padding(.horizontal, 14)
                .frame(height: 40)
                .contentShape(Capsule())
            }
            .buttonStyle(.pressable)
            .floatingChrome(Capsule(), tint: Theme.accent.opacity(canApply ? 0.95 : 0.35))
            .disabled(!canApply)
            .animation(Motion.snappy, value: canApply)
            .accessibilityLabel(drafting ? "Add to message" : "Apply edit")
            .accessibilityHint(canApply ? "" : "Mark a spot and describe it first")
        }
        .padding(.horizontal, Theme.Spacing.gutter)
        .padding(.top, 4)
        .padding(.bottom, 8)
    }

    // MARK: Stage

    private var stage: some View {
        GeometryReader { geo in
            let fitted = fittedSize(in: geo.size)
            let shown = CGSize(width: fitted.width * zoom, height: fitted.height * zoom)
            let origin = CGPoint(x: (geo.size.width - shown.width) / 2 + pan.width, y: (geo.size.height - shown.height) / 2 + pan.height)
            ZStack(alignment: .topLeading) {
                Image(uiImage: image)
                    .resizable()
                    .aspectRatio(contentMode: .fit)
                    .frame(width: shown.width, height: shown.height)
                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .offset(x: origin.x, y: origin.y)

                marks(in: shown, origin: origin)
                    .frame(width: geo.size.width, height: geo.size.height)

                AnnotateTouchSurface(
                    onDraw: { handleDraw($0, size: shown, origin: origin) },
                    onPinch: { handlePinch($0, bounds: geo.size, fitted: fitted) }
                )
                .frame(width: geo.size.width, height: geo.size.height)

                chips(in: shown, origin: origin, bounds: geo.size)

                if regions.isEmpty, draft == nil, editing == nil {
                    hint
                        .frame(width: geo.size.width)
                        .offset(y: min(origin.y + shown.height, geo.size.height) - 44)
                        .transition(.opacity)
                }
            }
            .animation(Motion.snappy, value: regions.isEmpty)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        // A zoomed picture stops at the bars instead of running under them.
        .clipShape(Rectangle().inset(by: zoom > 1 ? 0 : -2000))
        .ignoresSafeArea(.keyboard)
    }

    private var hint: some View {
        Text("Draw on the spots to change")
            .font(.footnote)
            .foregroundStyle(.white.opacity(0.9))
            .padding(.horizontal, 12)
            .padding(.vertical, 7)
            .background(.black.opacity(0.55), in: Capsule())
            .allowsHitTesting(false)
    }

    private func fittedSize(in bounds: CGSize) -> CGSize {
        guard image.size.width > 0, image.size.height > 0, bounds.width > 0, bounds.height > 0 else { return bounds }
        let ratio = min(bounds.width / image.size.width, bounds.height / image.size.height)
        return CGSize(width: (image.size.width * ratio).rounded(.down), height: (image.size.height * ratio).rounded(.down))
    }

    /// The marks and their numbers, drawn at the shown size: they grow with
    /// the picture, so what is on screen is what the export paints. The
    /// canvas covers the stage, not the zoomed picture, which at 8x would be
    /// a bitmap of hundreds of megabytes.
    private func marks(in size: CGSize, origin: CGPoint) -> some View {
        Canvas { context, _ in
            context.translateBy(x: origin.x, y: origin.y)
            let width = max(1.5, min(size.width, size.height) * 0.006)
            let radius = max(9, min(size.width, size.height) * 0.022)
            for r in regions {
                draw(r.geometry, index: r.index, color: Color(hex: r.colorHex) ?? .red, in: &context, size: size, width: width, radius: radius)
            }
            if let draft {
                draw(draft, index: regions.count + 1, color: color, in: &context, size: size, width: width, radius: radius)
            }
        }
        .allowsHitTesting(false)
    }

    private func draw(_ g: ImageAnnotation.Geometry, index: Int, color: Color, in context: inout GraphicsContext, size: CGSize, width: CGFloat, radius: CGFloat) {
        let style = StrokeStyle(lineWidth: width, lineCap: .round, lineJoin: .round)
        context.stroke(ImageAnnotation.path(for: g, in: size), with: .color(color), style: style)
        if let head = ImageAnnotation.arrowHead(for: g, in: size, lineWidth: width) {
            context.fill(head, with: .color(color))
        }
        let c = ImageAnnotation.badgeCenter(for: g, in: size)
        let circle = Path(ellipseIn: CGRect(x: c.x - radius, y: c.y - radius, width: radius * 2, height: radius * 2))
        context.fill(circle, with: .color(color))
        context.stroke(circle, with: .color(.black.opacity(0.35)), lineWidth: max(1.5, radius * 0.12))
        let text = Text("\(index)")
            .font(.system(size: radius * 1.25, weight: .bold))
            .foregroundColor(color.isLight ? Color(white: 0.07) : .white)
        context.draw(text, at: CGPoint(x: c.x, y: c.y + radius * 0.05))
    }

    // MARK: Touch

    /// One finger draws; a tap on an existing mark opens its note.
    private func handleDraw(_ event: AnnotateTouchSurface.Draw, size: CGSize, origin: CGPoint) {
        func local(_ p: CGPoint) -> CGPoint { CGPoint(x: p.x - origin.x, y: p.y - origin.y) }
        switch event {
        case .began(let p):
            guard editing == nil else { return }
            let l = local(p)
            // A stroke starts on the picture (or just off its edge).
            let slop: CGFloat = 16
            guard l.x >= -slop, l.y >= -slop, l.x <= size.width + slop, l.y <= size.height + slop else { return }
            let start = normalized(l, in: size)
            draft = tool == .brush ? .brush([start]) : .shape(tool, start, start)
        case .moved(let p):
            guard editing == nil else { return }
            let n = normalized(local(p), in: size)
            switch draft {
            case .brush(var pts):
                pts.append(n)
                draft = .brush(pts)
            case .shape(let t, let a, _):
                draft = .shape(t, a, n)
            case nil:
                break
            }
        case .ended(let p):
            if editing != nil {
                // A tap while writing just closes the field.
                commitField()
                return
            }
            guard let d = draft else { return }
            draft = nil
            let b = d.bounds
            let tiny: Bool = {
                if case .brush(let pts) = d { return pts.count < 2 || (b.width < 0.01 && b.height < 0.01) }
                return b.width < 0.01 && b.height < 0.01
            }()
            if tiny {
                if let hit = hitRegion(at: normalized(local(p), in: size)) { beginEditing(.region(hit.id)) }
                return
            }
            let region = ImageAnnotation.Region(index: regions.count + 1, geometry: d, colorHex: colorHex)
            withAnimation(Motion.snappy) { regions.append(region) }
            undone.removeAll()
            Haptics.impact(.light)
            beginEditing(.region(region.id))
        case .cancelled:
            draft = nil
        }
    }

    private struct Pinch {
        var zoom: CGFloat
        var pan: CGSize
        var centroid: CGPoint
        var distance: CGFloat
    }

    private static let maxZoom: CGFloat = 8

    /// Two fingers zoom and move the picture, keeping the spot under them
    /// under them. Past the edges it gives a little and settles on release.
    private func handlePinch(_ event: AnnotateTouchSurface.Pinch, bounds: CGSize, fitted: CGSize) {
        switch event {
        case .began(let c, let d):
            draft = nil
            pinch = Pinch(zoom: zoom, pan: pan, centroid: c, distance: max(d, 1))
        case .changed(let c, let d):
            guard let p = pinch else { return }
            let z = min(max(p.zoom * d / p.distance, 0.8), Self.maxZoom * 1.2)
            let center = CGPoint(x: bounds.width / 2, y: bounds.height / 2)
            let from = CGSize(width: fitted.width * p.zoom, height: fitted.height * p.zoom)
            let fromOrigin = CGPoint(x: center.x - from.width / 2 + p.pan.width, y: center.y - from.height / 2 + p.pan.height)
            let u = CGPoint(x: (p.centroid.x - fromOrigin.x) / max(from.width, 1), y: (p.centroid.y - fromOrigin.y) / max(from.height, 1))
            let to = CGSize(width: fitted.width * z, height: fitted.height * z)
            let toOrigin = CGPoint(x: c.x - u.x * to.width, y: c.y - u.y * to.height)
            zoom = z
            pan = CGSize(width: toOrigin.x + to.width / 2 - center.x, height: toOrigin.y + to.height / 2 - center.y)
        case .ended:
            pinch = nil
            let z = min(max(zoom, 1), Self.maxZoom)
            let shown = CGSize(width: fitted.width * z, height: fitted.height * z)
            let slackX = max(0, (shown.width - bounds.width) / 2)
            let slackY = max(0, (shown.height - bounds.height) / 2)
            let settled = CGSize(width: min(max(pan.width, -slackX), slackX), height: min(max(pan.height, -slackY), slackY))
            guard z != zoom || settled != pan else { return }
            withAnimation(Motion.snappy) {
                zoom = z
                pan = settled
            }
        }
    }

    private func normalized(_ p: CGPoint, in size: CGSize) -> CGPoint {
        CGPoint(x: min(max(p.x / size.width, 0), 1), y: min(max(p.y / size.height, 0), 1))
    }

    /// Topmost mark under the point, with some give for thin lines.
    private func hitRegion(at p: CGPoint) -> ImageAnnotation.Region? {
        let pad: CGFloat = 0.02
        return regions.last { $0.geometry.bounds.insetBy(dx: -pad, dy: -pad).contains(p) }
    }

    // MARK: Chips

    /// A note chip beside each mark: the number and what to change there.
    /// Tap to write or rewrite it. It hangs under the mark, or sits above
    /// one near the bottom; it grows from the mark's left edge, or from its
    /// right edge when the mark is on the right, so it stays on the picture.
    private func chips(in size: CGSize, origin: CGPoint, bounds: CGSize) -> some View {
        ForEach(regions) { r in
            let b = r.geometry.bounds
            let below = b.maxY < 0.84
            let fromLeft = b.minX < 0.5
            let y = origin.y + (below ? b.maxY * size.height + 8 : b.minY * size.height - Self.chipHeight - 8)
            let left = origin.x + b.minX * size.width
            let right = origin.x + b.maxX * size.width
            chip(r)
                .frame(width: max(60, fromLeft ? bounds.width - left : right), alignment: fromLeft ? .leading : .trailing)
                .offset(x: fromLeft ? left : 0, y: y)
                .transition(.scale(scale: 0.8).combined(with: .opacity))
                .animation(reduceMotion ? nil : Motion.snappy, value: regions.map(\.id))
        }
    }

    private static let chipHeight: CGFloat = 26

    private func chip(_ r: ImageAnnotation.Region) -> some View {
        let c = Color(hex: r.colorHex) ?? .red
        let active = editing == .region(r.id)
        return Button { beginEditing(.region(r.id)) } label: {
            HStack(spacing: 6) {
                Text("\(r.index)")
                    .font(.caption2.weight(.bold))
                    .foregroundStyle(c.isLight ? Color(white: 0.07) : .white)
                    .frame(width: 20, height: 20)
                    .background(c, in: Circle())
                Text(r.label.isEmpty ? String(localized: "Add a note") : r.label)
                    .font(.footnote)
                    .foregroundStyle(r.label.isEmpty ? .white.opacity(0.45) : .white)
                    .lineLimit(1)
                    .padding(.trailing, 4)
            }
            .padding(.leading, 3)
            .padding(.trailing, 5)
            .frame(height: Self.chipHeight)
            .background(.black.opacity(0.72), in: Capsule())
            .overlay(Capsule().stroke(c.opacity(active ? 1 : 0.8), lineWidth: active ? 1.5 : 1))
            .contentShape(Capsule())
        }
        .buttonStyle(.pressable)
    }

    // MARK: Bottom bar

    /// Both layers stay laid out so the bar keeps one height and the
    /// picture above never jumps; the note field slides over the tools.
    private var bottomBar: some View {
        let writing = editing != nil
        return ZStack(alignment: .bottom) {
            VStack(spacing: 10) {
                palette
                tools
            }
            .padding(.horizontal, Theme.Spacing.gutter)
            .padding(.top, 8)
            .padding(.bottom, 10)
            .opacity(writing ? 0 : 1)
            .offset(y: writing ? 12 : 0)
            .allowsHitTesting(!writing)
            .accessibilityHidden(writing)

            noteField(for: editing ?? .note)
                .opacity(writing ? 1 : 0)
                .offset(y: writing ? 0 : 16)
                .allowsHitTesting(writing)
                .accessibilityHidden(!writing)
        }
        .animation(reduceMotion ? nil : Motion.snappy, value: writing)
    }

    private var palette: some View {
        HStack(spacing: 14) {
            ForEach(ImageAnnotation.colors, id: \.self) { hex in
                let c = Color(hex: hex) ?? .red
                let selected = hex == colorHex
                Button {
                    Haptics.selection()
                    withAnimation(Motion.snappy) { colorHex = hex }
                } label: {
                    Circle()
                        .fill(c)
                        .frame(width: 22, height: 22)
                        .overlay(Circle().stroke(.white, lineWidth: selected ? 2 : 0).padding(-3))
                        .overlay(Circle().stroke(.black.opacity(0.25), lineWidth: 1))
                        .scaleEffect(selected ? 1.1 : 1)
                        .frame(width: 32, height: 32)
                        .contentShape(Circle())
                }
                .buttonStyle(.pressable)
                .accessibilityLabel("Color \(hex)")
                .accessibilityAddTraits(selected ? .isSelected : [])
            }
        }
    }

    private var tools: some View {
        HStack(spacing: 2) {
            ForEach(ImageAnnotation.Tool.allCases) { t in
                let selected = t == tool
                Button {
                    Haptics.selection()
                    withAnimation(Motion.snappy) { tool = t }
                } label: {
                    VStack(spacing: 3) {
                        Image(systemName: t.symbol).font(.body.weight(.semibold))
                        Text(t.label).font(.caption2.weight(.medium))
                    }
                    .foregroundStyle(selected ? .white : .white.opacity(0.6))
                    .frame(maxWidth: .infinity)
                    .frame(height: 50)
                    .background(selected ? .white.opacity(0.16) : .clear, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.pressable)
                .accessibilityLabel(t.label)
                .accessibilityAddTraits(selected ? .isSelected : [])
            }

            Rectangle().fill(.white.opacity(0.15)).frame(width: 1, height: 28).padding(.horizontal, 4)

            Button { beginEditing(.note) } label: {
                VStack(spacing: 3) {
                    Image(systemName: note.isEmpty ? "text.bubble" : "text.bubble.fill").font(.body.weight(.semibold))
                    Text("Note").font(.caption2.weight(.medium))
                }
                .foregroundStyle(note.isEmpty ? .white.opacity(0.6) : Theme.accent)
                .frame(width: 56, height: 50)
                .contentShape(Rectangle())
            }
            .buttonStyle(.pressable)
            .accessibilityLabel(note.isEmpty ? "Add an overall note" : "Edit the overall note")
        }
        .padding(4)
        .floatingChrome(RoundedRectangle(cornerRadius: 18, style: .continuous), interactive: false)
    }

    /// The field for one mark's note or the overall note, over the keyboard.
    private func noteField(for target: Editing) -> some View {
        let region = { () -> ImageAnnotation.Region? in
            if case .region(let id) = target { return regions.first { $0.id == id } }
            return nil
        }()
        let c = region.flatMap { Color(hex: $0.colorHex) } ?? Theme.accent
        return HStack(spacing: 8) {
            if let region {
                Text("\(region.index)")
                    .font(.caption.weight(.bold))
                    .foregroundStyle(c.isLight ? Color(white: 0.07) : .white)
                    .frame(width: 26, height: 26)
                    .background(c, in: Circle())
            } else {
                Image(systemName: "text.bubble")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(.white)
                    .frame(width: 26, height: 26)
            }
            TextField(region == nil ? "Overall note: style, lighting, keep unchanged…" : "What to change here?", text: $fieldText, axis: .vertical)
                .lineLimit(1...4)
                .font(.body)
                .foregroundStyle(.white)
                .tint(.white)
                .focused($fieldFocused)
                .submitLabel(.done)
                .onChange(of: fieldText) { _, new in
                    // Return commits; the vertical field would insert it.
                    if new.contains("\n") { fieldText = new.replacingOccurrences(of: "\n", with: " "); commitField(); return }
                    // The chip shows the note as it is typed.
                    if case .region(let id) = editing, let i = regions.firstIndex(where: { $0.id == id }) {
                        regions[i].label = new.trimmingCharacters(in: .whitespacesAndNewlines)
                    }
                }
            if region != nil {
                Button(action: removeEditingRegion) {
                    Image(systemName: "trash")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(.white.opacity(0.7))
                        .frame(width: 30, height: 30)
                        .contentShape(Circle())
                }
                .buttonStyle(.pressable)
                .accessibilityLabel("Remove this mark")
            }
            Button(action: commitField) {
                Image(systemName: "checkmark")
                    .font(.footnote.weight(.bold))
                    .foregroundStyle(Theme.Palette.primaryForeground)
                    .frame(width: 30, height: 30)
                    .background(Theme.accent, in: Circle())
            }
            .buttonStyle(.pressable)
            .accessibilityLabel("Done")
        }
        .padding(.leading, 8)
        .padding(.trailing, 6)
        .padding(.vertical, 6)
        .floatingChrome(RoundedRectangle(cornerRadius: 22, style: .continuous), interactive: false)
        .padding(.horizontal, Theme.Spacing.gutter)
        .padding(.top, 8)
        .padding(.bottom, 10)
    }

    // MARK: Actions

    private func beginEditing(_ target: Editing) {
        if editing != nil { commitField() }
        switch target {
        case .region(let id): fieldText = regions.first { $0.id == id }?.label ?? ""
        case .note: fieldText = note
        }
        withAnimation(Motion.snappy) { editing = target }
        fieldFocused = true
    }

    private func commitField() {
        guard let target = editing else { return }
        let text = fieldText.trimmingCharacters(in: .whitespacesAndNewlines)
        switch target {
        case .region(let id):
            if let i = regions.firstIndex(where: { $0.id == id }) { regions[i].label = text }
        case .note:
            note = text
        }
        fieldFocused = false
        withAnimation(Motion.snappy) { editing = nil }
    }

    private func removeEditingRegion() {
        guard case .region(let id) = editing else { return }
        Haptics.impact(.light)
        fieldFocused = false
        withAnimation(Motion.snappy) {
            editing = nil
            regions.removeAll { $0.id == id }
            renumber()
        }
    }

    private func renumber() {
        for i in regions.indices { regions[i].index = i + 1 }
    }

    private func undo() {
        guard let last = regions.last else { return }
        Haptics.selection()
        if editing == .region(last.id) { fieldFocused = false; editing = nil }
        withAnimation(Motion.snappy) {
            regions.removeLast()
            undone.append(last)
        }
    }

    private func redo() {
        guard var next = undone.popLast() else { return }
        Haptics.selection()
        next.index = regions.count + 1
        withAnimation(Motion.snappy) { regions.append(next) }
    }

    private func cancel() {
        Haptics.selection()
        fieldFocused = false
        onCancel()
    }

    private func apply() {
        guard canApply else { return }
        if editing != nil { commitField() }
        Haptics.impact(.medium)
        applying = true
        let image = image
        let regions = regions
        let marks = regions
            // A draft keeps unlabelled marks as numbered lines to fill in.
            .filter { drafting || !$0.label.trimmingCharacters(in: .whitespaces).isEmpty }
            .map { ImageAnnotation.Result.Mark(index: $0.index, colorHex: $0.colorHex, label: $0.label.trimmingCharacters(in: .whitespaces)) }
        let note = note.trimmingCharacters(in: .whitespacesAndNewlines)
        Task {
            let exact = await original?() ?? image
            let flat = await Task.detached(priority: .userInitiated) { ImageAnnotation.flatten(exact, regions: regions) }.value
            guard let flat else {
                applying = false
                failure = String(localized: "The image couldn't be rendered.")
                return
            }
            do {
                try await onApply(ImageAnnotation.Result(data: flat.data, mediaType: flat.mediaType, marks: marks, note: note))
            } catch {
                Haptics.notify(.error)
                applying = false
                failure = error.localizedDescription
            }
        }
    }

    #if DEBUG
    /// Two labelled marks and a note, for screenshot runs.
    private func seedSample() {
        regions = [
            ImageAnnotation.Region(index: 1, geometry: .shape(.rect, CGPoint(x: 0.12, y: 0.18), CGPoint(x: 0.46, y: 0.42)), colorHex: ImageAnnotation.colors[0], label: "Make this sign bigger"),
            ImageAnnotation.Region(index: 2, geometry: .shape(.arrow, CGPoint(x: 0.82, y: 0.78), CGPoint(x: 0.62, y: 0.6)), colorHex: ImageAnnotation.colors[3], label: "Remove the car"),
            ImageAnnotation.Region(index: 3, geometry: .brush([CGPoint(x: 0.2, y: 0.7), CGPoint(x: 0.26, y: 0.66), CGPoint(x: 0.33, y: 0.72), CGPoint(x: 0.4, y: 0.67), CGPoint(x: 0.46, y: 0.73)]), colorHex: ImageAnnotation.colors[1]),
        ]
        note = "Keep the lighting as it is"
    }
    #endif
}

// MARK: - Touch surface

/// One finger draws, two zoom and move the picture. UIKit hands over every
/// touch, so a second finger landing mid-stroke drops the stroke instead of
/// leaving a line from where the first one started, and the finger left
/// after a pinch does not start drawing; a SwiftUI drag and magnify side by
/// side promise neither.
struct AnnotateTouchSurface: UIViewRepresentable {
    enum Draw {
        case began(CGPoint), moved(CGPoint), ended(CGPoint), cancelled
    }

    enum Pinch {
        /// Centroid of the two fingers and the distance between them.
        case began(CGPoint, CGFloat), changed(CGPoint, CGFloat), ended
    }

    var onDraw: (Draw) -> Void
    var onPinch: (Pinch) -> Void

    func makeUIView(context: Context) -> Surface {
        let view = Surface()
        view.onDraw = onDraw
        view.onPinch = onPinch
        return view
    }

    func updateUIView(_ view: Surface, context: Context) {
        view.onDraw = onDraw
        view.onPinch = onPinch
    }

    final class Surface: UIView {
        var onDraw: ((Draw) -> Void)?
        var onPinch: ((Pinch) -> Void)?
        private var down: [UITouch] = []
        private var drawing: UITouch?
        private var pinching = false
        /// A pinch happened; nothing draws until every finger is up.
        private var spent = false

        override init(frame: CGRect) {
            super.init(frame: frame)
            isMultipleTouchEnabled = true
            backgroundColor = .clear
            accessibilityIdentifier = "annotate.surface"
        }

        required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

        private var pair: (CGPoint, CGFloat) {
            let a = down[0].location(in: self), b = down[1].location(in: self)
            return (CGPoint(x: (a.x + b.x) / 2, y: (a.y + b.y) / 2), hypot(b.x - a.x, b.y - a.y))
        }

        override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
            // A touch the system lost without telling us must not hold a slot.
            down.removeAll { $0.phase == .ended || $0.phase == .cancelled }
            down.append(contentsOf: touches.sorted { $0.timestamp < $1.timestamp })
            if down.count >= 2 {
                if drawing != nil {
                    drawing = nil
                    onDraw?(.cancelled)
                }
                if !pinching {
                    pinching = true
                    spent = true
                    let (c, d) = pair
                    onPinch?(.began(c, d))
                }
            } else if !spent, drawing == nil, let t = down.first {
                drawing = t
                onDraw?(.began(t.location(in: self)))
            }
        }

        override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
            if pinching, down.count >= 2 {
                let (c, d) = pair
                onPinch?(.changed(c, d))
            } else if let t = drawing, touches.contains(t) {
                for c in event?.coalescedTouches(for: t) ?? [t] { onDraw?(.moved(c.location(in: self))) }
            }
        }

        override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) { lift(touches, cancelled: false) }
        override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) { lift(touches, cancelled: true) }

        private func lift(_ touches: Set<UITouch>, cancelled: Bool) {
            if let t = drawing, touches.contains(t) {
                drawing = nil
                onDraw?(cancelled ? .cancelled : .ended(t.location(in: self)))
            }
            let pairChanged = down.prefix(2).contains { touches.contains($0) }
            down.removeAll { touches.contains($0) }
            if pinching {
                if down.count < 2 {
                    pinching = false
                    onPinch?(.ended)
                } else if pairChanged {
                    // A third finger takes over: carry on from where it is.
                    let (c, d) = pair
                    onPinch?(.began(c, d))
                }
            }
            if down.isEmpty { spent = false }
        }
    }
}

// MARK: - The instruction

/// The message that goes with the flattened image: a tidy numbered list
/// for the reader, and the firm "edit this file" directive plus the source
/// path in a <system-reminder>, which both apps fold into a card. The same
/// shape the desktop sends (src/pages/LightboxWindow.tsx).
enum ImageEditInstruction {
    private struct Strings {
        let directive: String
        let sourcePathLabel: String
        let visibleHeader: String
        let overallLabel: String

        static var current: Strings {
            let lang = Locale.preferredLanguages.first ?? "en"
            if lang.hasPrefix("zh") {
                return Strings(
                    directive: "请直接编辑下面这张已标注的图片（务必用图像编辑能力在原图上修改，不要重新生成一张新图）。",
                    sourcePathLabel: "要编辑的源图片本地路径（请用它作为编辑输入）：",
                    visibleHeader: "🖌️ 请按下面的标注修改这张图片（序号对应图上的区域）：",
                    overallLabel: "整体说明："
                )
            }
            if lang.hasPrefix("ja") {
                return Strings(
                    directive: "この注釈付き画像を直接編集してください（元画像を画像編集で修正し、新しい画像を生成しないでください）。",
                    sourcePathLabel: "編集元画像のローカルパス（編集入力に使用）：",
                    visibleHeader: "🖌️ 下記の注釈に従ってこの画像を編集してください（番号は画像上の領域に対応）：",
                    overallLabel: "全体："
                )
            }
            return Strings(
                directive: "Please edit this annotated image directly (use image editing on the original — do NOT generate a new image).",
                sourcePathLabel: "Local path of the source image (use it as the edit input): ",
                visibleHeader: "🖌️ Please edit this image per the marks below (numbers match the regions on the image):",
                overallLabel: "Overall: "
            )
        }
    }

    private static let circled = Array("①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳")

    /// The marks and note as words for a message still being written, to an
    /// agent that may change code rather than the picture: no edit card,
    /// no instruction to edit the image itself.
    static func draft(marks: [ImageAnnotation.Result.Mark], note: String) -> String {
        let lang = Locale.preferredLanguages.first ?? "en"
        let header = lang.hasPrefix("zh") ? "图上的标注（序号对应图中区域）：" : lang.hasPrefix("ja") ? "画像の注釈（番号は画像上の領域に対応）：" : "Marks on the image (numbers match the regions):"
        let lines = marks.map { m in "\(m.index >= 1 && m.index <= 20 ? String(circled[m.index - 1]) : "\(m.index).") \(m.label)" }
        var parts: [String] = []
        if !lines.isEmpty { parts.append(([header] + lines).joined(separator: "\n")) }
        if !note.isEmpty { parts.append(note) }
        return parts.joined(separator: "\n\n")
    }

    static func build(marks: [ImageAnnotation.Result.Mark], note: String, sourcePath: String?) -> String {
        let s = Strings.current
        var visible: [String] = []
        let lines = marks.map { m in "\(m.index >= 1 && m.index <= 20 ? String(circled[m.index - 1]) : "\(m.index).") \(m.label)" }
        // Two trailing spaces keep each mark on its own line without a list.
        if !lines.isEmpty { visible.append("**\(s.visibleHeader)**\n\n" + lines.joined(separator: "  \n")) }
        if !note.isEmpty { visible.append(s.overallLabel + note) }

        var card: [String: JSONValue] = [
            "r": .array(marks.map { .object(["i": .number(Double($0.index)), "c": .string($0.colorHex), "l": .string($0.label)]) }),
        ]
        if !note.isEmpty { card["n"] = .string(note) }
        let cardData = String(decoding: JSONValue.object(card).encoded(), as: UTF8.self)

        var reminder = ["biny-image-edit:\(cardData)", s.directive]
        if let sourcePath, !sourcePath.isEmpty { reminder.append(s.sourcePathLabel + sourcePath) }
        return visible.joined(separator: "\n\n") + "\n\n<system-reminder>\n" + reminder.joined(separator: "\n") + "\n</system-reminder>"
    }
}

extension UIColor {
    convenience init?(hex: String) {
        var h = hex.trimmingCharacters(in: .whitespaces)
        if h.hasPrefix("#") { h.removeFirst() }
        if h.count == 3 { h = h.map { "\($0)\($0)" }.joined() }
        guard h.count == 6, let v = UInt32(h, radix: 16) else { return nil }
        self.init(red: CGFloat((v >> 16) & 0xff) / 255, green: CGFloat((v >> 8) & 0xff) / 255, blue: CGFloat(v & 0xff) / 255, alpha: 1)
    }

    var isLight: Bool {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        getRed(&r, green: &g, blue: &b, alpha: &a)
        return 0.299 * r + 0.587 * g + 0.114 * b > 0.63
    }
}
