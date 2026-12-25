// Full-screen image viewer. Pinch and double-tap to zoom, drag to pan
// when zoomed, pull down to dismiss when not, swipe sideways to the
// conversation's other images. Share and Save to Photos
// live in the chrome, which fades out while the reader is zooming.

import CoreTransferable
import ImageIO
import Photos
import SwiftUI
import UIKit

/// Whoever wants to open an image drops it here; ChatView presents it.
@MainActor @Observable
final class Lightbox {
    struct Item: Identifiable {
        let id = UUID()
        let image: UIImage
        let url: String
        /// Open straight into Annotate & Edit (screenshot runs).
        var startAnnotating = false
        /// The images a swipe pages through, `url` among them.
        var urls: [String] = []
    }
    var item: Item?
    /// An annotated image on its way to the message being written.
    var draft: Draft?
    struct Draft: Identifiable {
        let id = UUID()
        let result: ImageAnnotation.Result
    }
    /// The conversation's images in reading order, asked for when one opens.
    @ObservationIgnored var gallery: @MainActor () -> [String] = { [] }

    func show(_ image: UIImage, url: String, annotating: Bool = false) {
        Haptics.selection()
        let urls = gallery()
        item = Item(image: image, url: url, startAnnotating: annotating, urls: urls.contains(url) ? urls : [url])
    }
}

struct ImageLightboxView: View {
    let item: Lightbox.Item
    let dismiss: () -> Void
    /// Annotate & Edit: mark the image up and send it to the AI to change.
    /// Offered only where a chat can receive the result.
    var onEdit: (@MainActor (ImageAnnotation.Result) async throws -> Void)? = nil
    /// The annotator adds to a message being written rather than sending.
    var drafts = false

    @State private var annotating = false
    @State private var chromeHidden = false
    @State private var dragOffset: CGSize = .zero
    @State private var zoomed = false
    @State private var savedFlash = false
    @State private var saveError: String?
    @State private var index = 0
    @State private var pictures: PagePictures
    @State private var motion = PageMotion()
    @State private var bytes = PageBytes()
    /// The page, in points and in pixels.
    @State private var pageWidth: CGFloat = 0
    @State private var box: CGSize = .zero
    @Environment(\.displayScale) private var displayScale
    @Environment(AppModel.self) private var app: AppModel?
    @Environment(\.herdrComputer) private var computer
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    init(item: Lightbox.Item, dismiss: @escaping () -> Void, drafts: Bool = false,
         onEdit: (@MainActor (ImageAnnotation.Result) async throws -> Void)? = nil) {
        self.item = item
        self.dismiss = dismiss
        self.drafts = drafts
        self.onEdit = onEdit
        let urls = item.urls.isEmpty ? [item.url] : item.urls
        _index = State(initialValue: urls.firstIndex(of: item.url) ?? 0)
        _pictures = State(initialValue: PagePictures(item.url, item.image))
    }

    /// Backdrop and image fade as the pull-down progresses.
    private var pullProgress: CGFloat { min(1, abs(dragOffset.height) / 260) }
    private var urls: [String] { item.urls.isEmpty ? [item.url] : item.urls }
    private var current: UIImage? { pictures.of(urls[index]) }
    private static let pageGap: CGFloat = 24

    /// What the open picture is wanted for.
    private struct Detail: Equatable {
        enum Use { case page, zoom, marks }
        let url: String
        let use: Use
    }

    private struct PageKey: Equatable {
        let url: String
        let box: CGSize
    }

    private var api: BinyAPI? { app?.api(on: computer) }

    var body: some View {
        ZStack {
            Color.black
                .opacity(1 - Double(pullProgress) * 0.85)
                .ignoresSafeArea()
                .onTapGesture { withAnimation(Motion.snappy) { chromeHidden.toggle() } }

            if annotating, let onEdit, let current {
                ImageAnnotateView(image: current, onCancel: {
                    withAnimation(Motion.snappy) { annotating = false }
                }, onApply: onEdit, drafting: drafts, original: { [url = urls[index]] in await original(url) })
                .transition(.opacity)
                .zIndex(1)
            } else {
                pager.ignoresSafeArea()

                chrome
                    .opacity(chromeHidden || zoomed || pullProgress > 0.05 ? 0 : 1)
                    .animation(Motion.snappy, value: chromeHidden)
                    .animation(Motion.snappy, value: zoomed)
            }
        }
        .statusBarHidden(chromeHidden)
        .onAppear { if item.startAnnotating, onEdit != nil { annotating = true } }
        .task(id: Detail(url: urls[index], use: annotating ? .marks : zoomed ? .zoom : .page)) {
            await sharpen(urls[index], for: annotating ? .marks : zoomed ? .zoom : .page)
        }
        .onChange(of: index) { _, _ in bytes.keep(near) }
        .task(id: index) {
            // Once the pages have come to rest: letting go of a picture
            // builds pages again, and a turn has no frame to spare for it.
            if pictures.count <= 5 { try? await Task.sleep(for: .milliseconds(600)) }
            guard !Task.isCancelled else { return }
            pictures.keep(near)
        }
        .alert("Couldn't save", isPresented: Binding(get: { saveError != nil }, set: { if !$0 { saveError = nil } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(saveError ?? "") }
    }

    /// The open image with its neighbours on either side, a swipe away.
    private var pager: some View {
        GeometryReader { geo in
            let step = geo.size.width + Self.pageGap
            ZStack {
                ForEach(neighbours, id: \.self) { i in
                    page(i)
                        .offset(x: CGFloat(i - index) * step)
                        .modifier(PageSlide(motion: motion))
                        .task(id: PageKey(url: urls[i], box: box)) { await load(urls[i]) }
                }
            }
            .onAppear { [size = geo.size] in measured(size) }
            .onChange(of: geo.size) { _, size in measured(size) }
        }
    }

    private func measured(_ size: CGSize) {
        pageWidth = size.width
        box = CGSize(width: size.width * displayScale, height: size.height * displayScale)
    }

    private var near: Set<String> { Set(neighbours.map { urls[$0] }) }
    private var neighbours: [Int] { Array(max(0, index - 1)...min(urls.count - 1, index + 1)) }

    private func page(_ i: Int) -> some View {
        PictureReader(pictures: pictures, url: urls[i]) { image in
            if let image, i == index {
                ZoomableImage(image: image, zoomed: $zoomed, dragOffset: $dragOffset,
                              onPageDrag: urls.count > 1 ? { pageDrag($0) } : nil, onPageEnd: { pageEnd($0, $1, $2) }) {
                    dismiss()
                }
                .scaleEffect(1 - pullProgress * 0.18)
                .offset(dragOffset)
                .id(urls[i])
            } else if let image {
                Image(uiImage: image).resizable().aspectRatio(contentMode: .fit)
            } else {
                ProgressView().tint(.white).frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
    }

    /// The chat hands over the image at its drawn size: the page shows
    /// that at once, then the picture with the page's own pixels.
    private func load(_ url: String) async {
        guard box.width > 0, pictures.made[url] != box else { return }
        let api = api
        let scope = api?.scope ?? computer ?? app?.pairing?.id
        let have = url == item.url ? item.image : ImageCache.shared.cached(url, scope: scope)
        if pictures.of(url) == nil, let have { pictures.set(have, for: url) }
        let size = box
        guard let image = await ImageCache.pageImage(box: size, have: have, bytes: { [bytes] in await bytes.of(url, api: api) }),
              !Task.isCancelled else { return }
        pictures.set(image, for: url)
        pictures.made[url] = size
    }

    /// Fetches the pixels a zoom or a mark-up needs of the open picture, and
    /// lets go of them once it is back at rest.
    private func sharpen(_ url: String, for use: Detail.Use) async {
        switch use {
        case .page:
            guard pictures.sharp != nil else {
                // In hand before a zoom asks for them: a file on the Mac is
                // read from there every time.
                _ = await bytes.of(url, api: api)
                return
            }
            // After the zoom has settled, so the swap isn't seen.
            try? await Task.sleep(for: .milliseconds(450))
            guard !Task.isCancelled else { return }
            pictures.sharp = nil
        case .zoom:
            guard pictures.sharp?.url != url else { return }
            let image = await ImageCache.pageImage(box: box, zoom: ZoomableImage.maxScale, bytes: { [bytes, api] in await bytes.of(url, api: api) })
            guard !Task.isCancelled, let image = image ?? given(url) else { return }
            pictures.sharp = PagePictures.Sharp(url: url, image: image, exact: false)
        case .marks:
            guard let image = await original(url), !Task.isCancelled else { return }
            pictures.sharp = PagePictures.Sharp(url: url, image: image, exact: true)
        }
    }

    /// The picture as sent.
    private func original(_ url: String) async -> UIImage? {
        if let sharp = pictures.sharp, sharp.exact, sharp.url == url { return sharp.image }
        guard let data = await bytes.of(url, api: api) else { return given(url) }
        return await Task.detached(priority: .userInitiated) { ImageCache.decode(data, maxPixels: nil) }.value ?? given(url)
    }

    private func given(_ url: String) -> UIImage? { url == item.url ? item.image : nil }

    /// Follows the finger, with resistance past the first and last image.
    /// A swipe that catches the pages still sliding takes them from where
    /// they are.
    private func pageDrag(_ dx: CGFloat) {
        let x = motion.begin() + dx
        let edge = (x > 0 && index == 0) || (x < 0 && index == urls.count - 1)
        motion.offset = edge ? x * 0.3 : x
    }

    /// A quarter of the way across, or a flick, turns the page.
    private func pageEnd(_ dx: CGFloat, _ projected: CGFloat, _ velocity: CGFloat) {
        motion.end()
        let width = max(pageWidth, 1)
        var dir = 0
        if dx < -width / 4 || projected < -width / 2 { dir = 1 }
        if dx > width / 4 || projected > width / 2 { dir = -1 }
        guard dir != 0, urls.indices.contains(index + dir) else {
            withAnimation(reduceMotion ? .easeOut(duration: 0.15) : Motion.interactive) { motion.offset = 0 }
            return
        }
        Haptics.selection()
        let step = width + Self.pageGap
        let startOffset = motion.offset + CGFloat(dir) * step
        var t = Transaction()
        t.disablesAnimations = true
        withTransaction(t) {
            index += dir
            motion.offset = startOffset
        }
        let remaining = max(abs(startOffset), 1)
        let initialVel = max(0, min(14, abs(velocity) / remaining))
        let spring: Animation = reduceMotion
            ? .easeOut(duration: 0.15)
            : .interpolatingSpring(mass: 1.0, stiffness: 320, damping: 34, initialVelocity: initialVel)
        withAnimation(spring) {
            motion.offset = 0
        }
    }

    private var chrome: some View {
        VStack {
            HStack {
                circleButton("xmark") { dismiss() }
                Spacer()
                PictureReader(pictures: pictures, url: urls[index]) { image in
                    if onEdit != nil, image != nil {
                        circleButton("pencil.and.outline") {
                            Haptics.selection()
                            withAnimation(Motion.snappy) { annotating = true }
                        }
                        .accessibilityLabel("Annotate and edit")
                    }
                    if let image {
                        ShareLink(item: SharedPicture(url: urls[index], api: api, bytes: bytes, shown: image),
                                  preview: SharePreview("Image", image: Image(uiImage: image))) {
                            chromeGlyph("square.and.arrow.up")
                        }
                        .buttonStyle(.pressable)
                        circleButton(savedFlash ? "checkmark" : "arrow.down.to.line") { save(image) }
                            .contentTransition(.symbolEffect(.replace))
                    }
                }
            }
            .overlay {
                if urls.count > 1 {
                    Text("\(index + 1) / \(urls.count)")
                        .font(.footnote.weight(.semibold).monospacedDigit())
                        .foregroundStyle(.white)
                        .contentTransition(.numericText())
                        .animation(Motion.snappy, value: index)
                        .padding(.horizontal, 12)
                        .frame(height: 32)
                        .floatingChrome(Capsule())
                        .environment(\.colorScheme, .dark)
                        .accessibilityLabel("Image \(index + 1) of \(urls.count)")
                }
            }
            .padding(.horizontal, Theme.Spacing.gutter)
            .padding(.top, 4)
            Spacer()
        }
    }

    private func circleButton(_ symbol: String, action: @escaping () -> Void) -> some View {
        Button(action: action) { chromeGlyph(symbol) }
            .buttonStyle(.pressable)
    }

    private func chromeGlyph(_ symbol: String) -> some View {
        Image(systemName: symbol)
            .font(.body.weight(.semibold))
            .foregroundStyle(.white)
            .frame(width: 40, height: 40)
            .contentShape(Circle())
            .floatingChrome(Circle())
            .environment(\.colorScheme, .dark)
    }

    private func save(_ image: UIImage) {
        let url = urls[index], api = api, bytes = bytes
        Task {
            let status = await PHPhotoLibrary.requestAuthorization(for: .addOnly)
            guard status == .authorized || status == .limited else {
                saveError = String(localized: "Allow Biny to add photos in Settings to save images.")
                return
            }
            guard let data = await PictureFile.forLibrary(sent: await bytes.of(url, api: api), shown: image) else {
                saveError = String(localized: "This image couldn't be encoded.")
                return
            }
            do {
                try await Self.addToLibrary(data)
                Haptics.notify(.success)
                withAnimation(Motion.snappy) { savedFlash = true }
                try? await Task.sleep(for: .seconds(1.6))
                withAnimation(Motion.snappy) { savedFlash = false }
            } catch {
                Haptics.notify(.error)
                saveError = error.localizedDescription
            }
        }
    }

    /// PhotoKit runs the change block on its own queue, so the block must
    /// not inherit the view's main-actor isolation (it traps under Swift 6
    /// if it does). Hop off the main actor before building it.
    nonisolated private static func addToLibrary(_ data: Data) async throws {
        try await Task.detached {
            try await PHPhotoLibrary.shared().performChanges {
                PHAssetCreationRequest.forAsset().addResource(with: .photo, data: data, options: nil)
            }
        }.value
    }
}

// MARK: - The pages' pictures

/// The open page's picture and its neighbours', each with the pixels a page
/// can show. A Mac screenshot is 30 MB at full size, and whatever draws the
/// page unpacks all of what it is given.
@MainActor @Observable
private final class PagePictures {
    /// The open picture with every pixel a zoom can show, only while it is
    /// zoomed or being marked up.
    struct Sharp {
        let url: String
        let image: UIImage
        /// The picture as sent, not only what a zoom can show of it.
        let exact: Bool
    }

    private var images: [String: UIImage]
    var sharp: Sharp?
    /// The page size, in pixels, `images` were made for.
    @ObservationIgnored var made: [String: CGSize] = [:]

    init(_ url: String, _ image: UIImage) { images = [url: image] }

    var count: Int { images.count }

    func of(_ url: String) -> UIImage? {
        if let sharp, sharp.url == url { return sharp.image }
        return images[url]
    }

    func set(_ image: UIImage, for url: String) { images[url] = image }

    func keep(_ urls: Set<String>) {
        guard images.contains(where: { !urls.contains($0.key) }) else { return }
        images = images.filter { urls.contains($0.key) }
        made = made.filter { urls.contains($0.key) }
    }
}

/// Reads one picture, so that its arrival builds this part again and not the
/// whole viewer.
private struct PictureReader<Content: View>: View {
    let pictures: PagePictures
    let url: String
    @ViewBuilder let content: (UIImage?) -> Content

    var body: some View { content(pictures.of(url)) }
}

// MARK: - Pages under a swipe

/// How far the pages have moved sideways. Read only by `PageSlide`: a swipe
/// moves the pages and builds nothing else of the viewer again.
@MainActor @Observable
private final class PageMotion {
    var offset: CGFloat = 0
    /// Where the pages are drawn right now, a spring under way included.
    @ObservationIgnored let drawn = Drawn()
    @ObservationIgnored private var start: CGFloat?

    /// Where this swipe took hold of the pages.
    func begin() -> CGFloat {
        if let start { return start }
        start = drawn.x
        return drawn.x
    }

    func end() { start = nil }

    /// Written and read while drawing and by gestures, both on the main thread.
    final class Drawn: @unchecked Sendable { var x: CGFloat = 0 }
}

private struct PageSlide: ViewModifier {
    let motion: PageMotion

    func body(content: Content) -> some View {
        content.modifier(Slide(x: motion.offset, drawn: motion.drawn))
    }

    private struct Slide: GeometryEffect {
        var x: CGFloat
        let drawn: PageMotion.Drawn
        nonisolated var animatableData: CGFloat {
            get { x }
            set { x = newValue }
        }

        nonisolated func effectValue(size: CGSize) -> ProjectionTransform {
            drawn.x = x
            return ProjectionTransform(CGAffineTransform(translationX: x, y: 0))
        }
    }
}

/// The pictures as sent, still packed (a megabyte or two), of the open page
/// and its neighbours: fetched once for the page, a zoom, saving and marking.
@MainActor final class PageBytes {
    private var fetches: [String: Task<Data?, Never>] = [:]

    func of(_ url: String, api: BinyAPI?) async -> Data? {
        if let under = fetches[url], let data = await under.value { return data }
        let fetch = Task { try? await api?.imageData(url: url) }
        fetches[url] = fetch
        return await fetch.value
    }

    func keep(_ urls: Set<String>) {
        fetches = fetches.filter { urls.contains($0.key) }
    }
}

// MARK: - The picture as a file

/// The picture's own bytes for the photo library and the share sheet, read
/// when asked for and encoded off the main thread.
enum PictureFile {
    /// As sent when Photos takes the format, else a PNG of it.
    static func forLibrary(sent: Data?, shown: UIImage) async -> Data? {
        await file(sent: sent, shown: shown, keep: ["public.png", "public.jpeg", "public.heic", "com.compuserve.gif"])
    }

    static func png(sent: Data?, shown: UIImage) async -> Data? {
        await file(sent: sent, shown: shown, keep: ["public.png"])
    }

    private static func file(sent: Data?, shown: UIImage, keep: Set<String>) async -> Data? {
        await Task.detached(priority: .userInitiated) {
            guard let sent else { return shown.pngData() }
            if let type = type(of: sent), keep.contains(type) { return sent }
            return (ImageCache.decode(sent, maxPixels: nil) ?? shown).pngData()
        }.value
    }

    nonisolated static func type(of data: Data) -> String? {
        CGImageSourceCreateWithData(data as CFData, nil).flatMap { CGImageSourceGetType($0) as String? }
    }
}

struct SharedPicture: Transferable, Sendable {
    let url: String
    let api: BinyAPI?
    let bytes: PageBytes
    let shown: UIImage

    static var transferRepresentation: some TransferRepresentation {
        DataRepresentation(exportedContentType: .png) { picture in
            guard let data = await PictureFile.png(sent: await picture.bytes.of(picture.url, api: picture.api), shown: picture.shown) else {
                throw CocoaError(.fileReadCorruptFile)
            }
            return data
        }
    }
}

// MARK: - Zoom + pan + pull-to-dismiss

private struct ZoomableImage: View {
    let image: UIImage
    @Binding var zoomed: Bool
    @Binding var dragOffset: CGSize
    /// A sideways swipe at rest pages instead of pulling: its translation
    /// while it moves, then its translation, projected end, and horizontal velocity.
    var onPageDrag: ((CGFloat) -> Void)? = nil
    var onPageEnd: ((CGFloat, CGFloat, CGFloat) -> Void)? = nil
    let dismiss: () -> Void

    @State private var scale: CGFloat = 1
    @State private var lastScale: CGFloat = 1
    @State private var pan: CGSize = .zero
    @State private var lastPan: CGSize = .zero
    @State private var anchor: UnitPoint = .center
    /// Whether the drag under way pages sideways, decided by its first move.
    @State private var paging: Bool?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private let minScale: CGFloat = 1
    static let maxScale: CGFloat = 4
    private var maxScale: CGFloat { Self.maxScale }

    var body: some View {
        GeometryReader { geo in
            let fitted = fittedSize(in: geo.size)
            Image(uiImage: image)
                .resizable()
                .aspectRatio(contentMode: .fit)
                .frame(width: fitted.width, height: fitted.height)
                .scaleEffect(scale, anchor: anchor)
                .offset(pan)
                .frame(width: geo.size.width, height: geo.size.height)
                .contentShape(Rectangle())
                .gesture(magnify(in: geo.size, fitted: fitted))
                .simultaneousGesture(drag(in: geo.size, fitted: fitted))
                .onTapGesture(count: 2) { location in doubleTap(at: location, in: geo.size, fitted: fitted) }
        }
    }

    private func fittedSize(in bounds: CGSize) -> CGSize {
        guard image.size.width > 0, image.size.height > 0 else { return bounds }
        let ratio = min(bounds.width / image.size.width, bounds.height / image.size.height)
        return CGSize(width: image.size.width * ratio, height: image.size.height * ratio)
    }

    private func magnify(in bounds: CGSize, fitted: CGSize) -> some Gesture {
        MagnifyGesture(minimumScaleDelta: 0.01)
            .onChanged { value in
                if lastScale == 1 && scale == 1 {
                    // Zoom towards the fingers, expressed in the image's own frame.
                    let origin = CGPoint(x: (bounds.width - fitted.width) / 2, y: (bounds.height - fitted.height) / 2)
                    anchor = UnitPoint(x: ((value.startLocation.x - origin.x) / fitted.width).clamped(0, 1),
                                       y: ((value.startLocation.y - origin.y) / fitted.height).clamped(0, 1))
                }
                scale = (lastScale * value.magnification).clamped(minScale * 0.7, maxScale * 1.3)
                zoomed = scale > 1.02
            }
            .onEnded { _ in
                withAnimation(Motion.settle) {
                    scale = scale.clamped(minScale, maxScale)
                    if scale <= 1.02 { scale = 1; pan = .zero; anchor = .center }
                    pan = clampedPan(pan, in: bounds, fitted: fitted)
                }
                lastScale = scale
                lastPan = pan
                zoomed = scale > 1
            }
    }

    private func drag(in bounds: CGSize, fitted: CGSize) -> some Gesture {
        // Global space: the image itself moves and shrinks under the finger
        // during a pull, so a local translation would chase its own offset
        // and shake.
        DragGesture(minimumDistance: 6, coordinateSpace: .global)
            .onChanged { value in
                if scale > 1 {
                    pan = CGSize(width: lastPan.width + value.translation.width, height: lastPan.height + value.translation.height)
                } else if paging ?? startPaging(value.translation), let onPageDrag {
                    onPageDrag(value.translation.width)
                } else {
                    // Pull-down: the image follows the finger, the backdrop thins.
                    dragOffset = CGSize(width: value.translation.width * 0.4, height: value.translation.height)
                }
            }
            .onEnded { value in
                defer { paging = nil }
                if scale > 1 {
                    withAnimation(Motion.settle) { pan = clampedPan(pan, in: bounds, fitted: fitted) }
                    lastPan = pan
                } else if paging == true {
                    onPageEnd?(value.translation.width, value.predictedEndTranslation.width, value.velocity.width)
                } else {
                    // Where the finger is heading matters more than where it is.
                    let projected = value.predictedEndTranslation.height
                    if abs(value.translation.height) > 120 || abs(projected) > 260 {
                        Haptics.impact(.light)
                        dismiss()
                    } else {
                        withAnimation(reduceMotion ? .easeOut(duration: 0.15) : Motion.bouncy) { dragOffset = .zero }
                    }
                }
            }
    }

    private func startPaging(_ t: CGSize) -> Bool {
        let sideways = onPageDrag != nil && abs(t.width) > abs(t.height)
        paging = sideways
        return sideways
    }

    private func doubleTap(at location: CGPoint, in bounds: CGSize, fitted: CGSize) {
        Haptics.selection()
        withAnimation(reduceMotion ? .easeOut(duration: 0.15) : Motion.settle) {
            if scale > 1 {
                scale = 1; pan = .zero; anchor = .center
            } else {
                let origin = CGPoint(x: (bounds.width - fitted.width) / 2, y: (bounds.height - fitted.height) / 2)
                anchor = UnitPoint(x: ((location.x - origin.x) / fitted.width).clamped(0, 1),
                                   y: ((location.y - origin.y) / fitted.height).clamped(0, 1))
                scale = 2.5
                pan = .zero
            }
        }
        lastScale = scale
        lastPan = pan
        zoomed = scale > 1
    }

    /// Keep the scaled image covering the viewport; never let it drift off
    /// into empty space.
    private func clampedPan(_ p: CGSize, in bounds: CGSize, fitted: CGSize) -> CGSize {
        let scaledW = fitted.width * scale, scaledH = fitted.height * scale
        // The anchor shifts where the scaled image sits; account for it.
        let left = (bounds.width - fitted.width) / 2 - (anchor.x * fitted.width) * (scale - 1)
        let top = (bounds.height - fitted.height) / 2 - (anchor.y * fitted.height) * (scale - 1)
        var out = p
        if scaledW <= bounds.width {
            out.width = (bounds.width - scaledW) / 2 - left
        } else {
            out.width = out.width.clamped(bounds.width - scaledW - left, -left)
        }
        if scaledH <= bounds.height {
            out.height = (bounds.height - scaledH) / 2 - top
        } else {
            out.height = out.height.clamped(bounds.height - scaledH - top, -top)
        }
        return out
    }
}

private extension CGFloat {
    func clamped(_ lo: CGFloat, _ hi: CGFloat) -> CGFloat { Swift.min(Swift.max(self, lo), hi) }
}
