import ImageIO
import Photos
import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// 全屏看图要显示的一组图片，以及先看哪一张。
struct ImageViewerRequest: Identifiable {
    let id = UUID()
    /// 手机上已有的缩略图，先显示它。
    let images: [UIImage]
    let attachments: [AttachmentRef]
    let start: Int
    let model: SessionModel
}

/// 从电脑读来的原图：data 用于保存和分享，image 缩到屏幕够用的大小再显示。
private struct OriginalImage {
    let data: Data
    let image: UIImage

    private static let displaySide = 4096

    init?(_ data: Data) {
        let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
                                        kCGImageSourceShouldCacheImmediately: true, kCGImageSourceThumbnailMaxPixelSize: Self.displaySide]
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        self.data = data
        self.image = UIImage(cgImage: image)
    }
}

/// 分享原图：按图片本来的格式交出，不转码。
private struct SharedImage: Transferable {
    let data: Data
    let type: UTType

    static var transferRepresentation: some TransferRepresentation {
        DataRepresentation(exportedContentType: .jpeg) { $0.data }.exportingCondition { $0.type == .jpeg }
        DataRepresentation(exportedContentType: .png) { $0.data }.exportingCondition { $0.type == .png }
        DataRepresentation(exportedContentType: .gif) { $0.data }.exportingCondition { $0.type == .gif }
        DataRepresentation(exportedContentType: .webP) { $0.data }.exportingCondition { $0.type == .webP }
    }
}

/// 全屏看图：双击或捏合放大，左右滑换图，没放大时往下拖就关闭。
/// 先显示手机上已有的缩略图，同时向电脑读取原图；读到后换上，可以存到相册或分享。旧版电脑只有缩略图。
struct ImageViewer: View {
    let request: ImageViewerRequest
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var index: Int
    @State private var drag: CGFloat = 0
    @State private var shown = false
    @State private var originals: [Int: OriginalImage] = [:]
    @State private var progress: Double?
    @State private var message: String?

    /// 拖动这么远时背景完全变淡。
    private static let fadeDistance: CGFloat = 260
    private static let dismissDistance: CGFloat = 110

    init(request: ImageViewerRequest) {
        self.request = request
        _index = State(initialValue: request.start)
    }

    private var fade: Double { min(Double(abs(drag) / Self.fadeDistance), 1) }

    var body: some View {
        ZStack {
            Color.black.opacity(shown ? 1 - 0.85 * fade : 0).ignoresSafeArea()
            TabView(selection: $index) {
                ForEach(request.images.indices, id: \.self) { item in
                    ZoomableImage(image: originals[item]?.image ?? request.images[item], onDrag: { drag = $0 }, onDragEnd: release)
                        .ignoresSafeArea()
                        .accessibilityLabel("图片 \(request.attachments[item].name)")
                        .tag(item)
                }
            }
            .tabViewStyle(.page(indexDisplayMode: .never))
            .ignoresSafeArea()
            .offset(y: drag)
            .scaleEffect(1 - 0.12 * fade)
            .opacity(shown ? 1 : 0)
        }
        .overlay(alignment: .top) {
            ZStack {
                if request.images.count > 1 {
                    Text("\(index + 1) / \(request.images.count)").font(.subheadline.monospacedDigit()).foregroundStyle(.white)
                }
                HStack {
                    Button(action: close) {
                        Image(systemName: "xmark").font(.headline).foregroundStyle(.white).frame(width: 44, height: 44)
                    }
                    .buttonStyle(GlassButtonStyle(shape: Circle()))
                    .accessibilityLabel("关闭")
                    Spacer()
                    if let original = originals[index] {
                        let type = UTType(mimeType: request.attachments[index].mimeType) ?? .jpeg
                        ShareLink(item: SharedImage(data: original.data, type: type),
                                  preview: SharePreview(request.attachments[index].name, image: Image(uiImage: request.images[index]))) {
                            Image(systemName: "square.and.arrow.up").font(.headline).foregroundStyle(.white).frame(width: 44, height: 44)
                        }
                        .buttonStyle(GlassButtonStyle(shape: Circle()))
                        .accessibilityLabel("分享原图")
                        Button { Task { await save(original.data) } } label: {
                            Image(systemName: "square.and.arrow.down").font(.headline).foregroundStyle(.white).frame(width: 44, height: 44)
                        }
                        .buttonStyle(GlassButtonStyle(shape: Circle()))
                        .accessibilityLabel("存到相册")
                    }
                }
            }
            .padding(.horizontal, 16)
            .opacity(shown && drag == 0 ? 1 : 0)
            .animation(.quick, value: drag == 0)
        }
        .overlay(alignment: .bottom) {
            if let text = message ?? progress.map({ "正在读取原图 \(Int($0 * 100))%" }) {
                Text(text).font(.footnote.monospacedDigit()).foregroundStyle(.white)
                    .padding(.horizontal, 14).frame(minHeight: 34)
                    .glassSurface(Capsule())
                    .padding(.bottom, 16)
                    .opacity(shown && drag == 0 ? 1 : 0)
                    .transition(.opacity)
            }
        }
        .animation(.quick, value: message)
        .animation(.quick, value: progress == nil)
        .task(id: index) { await loadOriginal(index) }
        .task(id: message) {
            guard message != nil, (try? await Task.sleep(for: .seconds(2))) != nil else { return }
            message = nil
        }
        .presentationBackground(.clear)
        // 看图始终是黑底白色图标，浅色外观下按钮也要用深色玻璃。
        .preferredColorScheme(.dark)
        .onAppear { withAnimation(.easeOut(duration: 0.2)) { shown = true } }
        .onChange(of: index) { _, _ in Haptic.selection() }
        .accessibilityAction(.escape) { close() }
    }

    /// 只留眼前和左右两张，翻一组大图时不占满内存。
    private func loadOriginal(_ item: Int) async {
        progress = nil
        guard request.model.canOpenOriginals, originals[item] == nil else { return }
        progress = 0
        do {
            let data = try await request.model.original(for: request.attachments[item]) { if item == index { progress = $0 } }
            let original = await Task.detached { OriginalImage(data) }.value
            guard !Task.isCancelled else { return }
            progress = nil
            guard let original else { message = "这张图片打不开，显示的是缩略图"; return }
            originals = originals.filter { abs($0.key - item) <= 1 }
            originals[item] = original
        } catch {
            guard !Task.isCancelled else { return }
            progress = nil
            message = "没能读取原图，显示的是缩略图"
        }
    }

    private func save(_ data: Data) async {
        guard [.authorized, .limited].contains(await PHPhotoLibrary.requestAuthorization(for: .addOnly)) else {
            message = "没有相册权限，请在系统设置里允许"
            return
        }
        do {
            try await PHPhotoLibrary.shared().performChanges { PHAssetCreationRequest.forAsset().addResource(with: .photo, data: data, options: nil) }
            message = "已存到相册"
            Haptic.success()
        } catch {
            message = "没能存到相册"
            Haptic.error()
        }
    }

    private func release(_ distance: CGFloat, _ velocity: CGFloat) {
        if distance > Self.dismissDistance || (distance > 20 && velocity > 900) {
            close()
        } else {
            withAnimation(.liquid) { drag = 0 }
        }
    }

    private func close() {
        withAnimation(.easeOut(duration: 0.2)) {
            shown = false
            if drag > 0 && !reduceMotion { drag += 160 }
        } completion: {
            // 背景和图片已经淡出，收起时不再叠加系统的下滑动画。
            var transaction = Transaction()
            transaction.disablesAnimations = true
            withTransaction(transaction) { dismiss() }
        }
    }
}

extension View {
    /// 看图页自己负责淡入，展示时关掉系统从底部滑入的动画。
    func imageViewer(_ request: Binding<ImageViewerRequest?>) -> some View {
        fullScreenCover(item: request) { ImageViewer(request: $0) }
            .transaction(value: request.wrappedValue?.id) { $0.disablesAnimations = true }
    }
}

/// 系统滚动视图负责捏合与放大后的平移；没放大时的竖向下拖交给看图页。
private struct ZoomableImage: UIViewRepresentable {
    let image: UIImage
    let onDrag: (CGFloat) -> Void
    let onDragEnd: (CGFloat, CGFloat) -> Void

    func makeUIView(context: Context) -> ZoomView {
        let view = ZoomView(image: image)
        view.onDrag = onDrag
        view.onDragEnd = onDragEnd
        return view
    }

    func updateUIView(_ view: ZoomView, context: Context) {
        view.onDrag = onDrag
        view.onDragEnd = onDragEnd
        view.show(image)
    }
}

private final class ZoomView: UIScrollView, UIScrollViewDelegate {
    var onDrag: ((CGFloat) -> Void)?
    var onDragEnd: ((CGFloat, CGFloat) -> Void)?
    private static let doubleTapScale: CGFloat = 2.5
    private let imageView: UIImageView
    private let pull = UIPanGestureRecognizer()
    private var laidOut = CGSize.zero

    init(image: UIImage) {
        imageView = UIImageView(image: image)
        super.init(frame: .zero)
        imageView.contentMode = .scaleAspectFit
        addSubview(imageView)
        delegate = self
        maximumZoomScale = 5
        showsVerticalScrollIndicator = false
        showsHorizontalScrollIndicator = false
        contentInsetAdjustmentBehavior = .never
        backgroundColor = .clear
        isAccessibilityElement = true
        accessibilityTraits = .image
        let twice = UITapGestureRecognizer(target: self, action: #selector(doubleTapped))
        twice.numberOfTapsRequired = 2
        addGestureRecognizer(twice)
        pull.addTarget(self, action: #selector(pulled))
        pull.delegate = self
        addGestureRecognizer(pull)
    }

    required init?(coder: NSCoder) { nil }

    /// 缩略图换成原图：比例相同，保留当前的放大和位置。
    func show(_ image: UIImage) {
        if imageView.image !== image { imageView.image = image }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        if laidOut != bounds.size, let image = imageView.image, image.size.width > 0, image.size.height > 0 {
            laidOut = bounds.size
            zoomScale = 1
            let ratio = min(bounds.width / image.size.width, bounds.height / image.size.height)
            imageView.frame = CGRect(x: 0, y: 0, width: image.size.width * ratio, height: image.size.height * ratio)
            contentSize = imageView.frame.size
        }
        // 比屏幕小的方向居中。
        contentInset = UIEdgeInsets(top: max(0, (bounds.height - contentSize.height) / 2), left: max(0, (bounds.width - contentSize.width) / 2), bottom: 0, right: 0)
    }

    func viewForZooming(in scrollView: UIScrollView) -> UIView? { imageView }

    @objc private func doubleTapped(_ tap: UITapGestureRecognizer) {
        if zoomScale > 1 { setZoomScale(1, animated: true); return }
        let point = tap.location(in: imageView)
        let size = CGSize(width: bounds.width / Self.doubleTapScale, height: bounds.height / Self.doubleTapScale)
        zoom(to: CGRect(x: point.x - size.width / 2, y: point.y - size.height / 2, width: size.width, height: size.height), animated: true)
    }

    @objc private func pulled(_ pan: UIPanGestureRecognizer) {
        // 以窗口为参照：图片跟着手指移动，用自身坐标会来回抖动。
        let distance = max(0, pan.translation(in: window).y)
        switch pan.state {
        case .changed: onDrag?(distance)
        case .ended: onDragEnd?(distance, pan.velocity(in: window).y)
        case .cancelled, .failed: onDragEnd?(0, 0)
        default: break
        }
    }

    override func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
        if recognizer === pull {
            let velocity = pull.velocity(in: self)
            return zoomScale <= 1 && velocity.y > abs(velocity.x)
        }
        // 没放大时自身不需要平移，让给换图和下拖。
        if recognizer === panGestureRecognizer && zoomScale <= 1 { return false }
        return super.gestureRecognizerShouldBegin(recognizer)
    }
}

extension ZoomView: UIGestureRecognizerDelegate {}
