import Metal
import SwiftUI
import UIKit

/// Biny 头像：圆底里的人物。圆底最下面一小条是平的，由压在上面的分段控件挡住；单独摆放时用 `full` 补成整圆。
struct BinyAvatar: View {
    var size: CGFloat = 72
    var state = PersonalPresence.resting
    /// 每加一次就做一次被点到的反应。
    var taps = 0
    var full = false

    var body: some View {
        let height = full ? size : size * MascotStageView.discHeight
        Circle()
            .fill(Palette.control)
            .frame(width: size, height: size)
            .frame(width: size, height: height, alignment: .top)
            .clipped()
            .overlay(alignment: .topLeading) {
                MascotStage(state: state, taps: taps, full: full)
                    .frame(width: size * MascotStageView.widthRatio, height: size * MascotStageView.heightRatio)
                    .offset(x: -size * MascotStageView.margin, y: -size * MascotStageView.margin)
                    .allowsHitTesting(false)
            }
            .accessibilityHidden(true)
    }
}

private struct MascotStage: UIViewRepresentable {
    let state: PersonalPresence
    let taps: Int
    let full: Bool

    func makeUIView(context: Context) -> MascotStageView { MascotStageView(state: state, taps: taps, full: full) }
    func updateUIView(_ view: MascotStageView, context: Context) { view.update(state: state, taps: taps) }
}

/// 一个头像的画面：下层是 Metal 变形的立绘，按圆底裁切；上层用 CoreGraphics 画道具和符号，符号可以越过圆边。
/// 离开屏幕或进后台时停画；减弱动态效果或低电量模式下只在状态变化时画一张静止的。
final class MascotStageView: UIView {
    /// 画布露出的原稿范围和圆盘，与桌面端 mascot/stage.ts 一致。
    private static let window = CGRect(x: -108, y: -145, width: 1470, height: 1335)
    private static let disc = CGRect(x: -48, y: -85, width: 1350, height: 1350)
    static let widthRatio = window.width / disc.width
    /// 整圆时画布要够到圆底，比带台沿时高一点。
    static let heightRatio = (disc.maxY - window.minY) / disc.width
    static let margin = (disc.minX - window.minX) / disc.width
    static let discHeight = (MascotProps.ledge - disc.minY) / disc.height
    /// 头比原稿低一点，圆里上方留出符号的位置；睡着时再往下趴。
    private static let headDrop = 110.0
    private static let sleepDrop = 92.0

    private let full: Bool
    private var state: PersonalPresence
    private var taps: Int
    private var actor = MascotActor()
    private let figure = CAMetalLayer()
    private let figureMask = CAShapeLayer()
    private let overlay = CALayer()
    private var overlayContext: CGContext?
    private var renderer: MascotRenderer?
    private var face: MascotFace?
    private var faceTextures: [MTLTexture] = []
    private var faceIndex = 0
    private var link: CADisplayLink?
    private var last: CFTimeInterval = 0
    private var started = false

    init(state: PersonalPresence, taps: Int, full: Bool) {
        self.state = state
        self.taps = taps
        self.full = full
        super.init(frame: .zero)
        isUserInteractionEnabled = false
        figure.pixelFormat = MascotRenderer.pixelFormat
        figure.colorspace = MascotBitmap.colorSpace
        figure.isOpaque = false
        figure.presentsWithTransaction = true
        figure.mask = figureMask
        layer.addSublayer(figure)
        layer.addSublayer(overlay)
        for name in [UIAccessibility.reduceMotionStatusDidChangeNotification, .NSProcessInfoPowerStateDidChange, UIApplication.willEnterForegroundNotification, UIApplication.didBecomeActiveNotification] {
            NotificationCenter.default.addObserver(self, selector: #selector(resume), name: name, object: nil)
        }
        for name in [UIApplication.didEnterBackgroundNotification, UIApplication.willResignActiveNotification] {
            NotificationCenter.default.addObserver(self, selector: #selector(pause), name: name, object: nil)
        }
    }

    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    private var still: Bool { UIAccessibility.isReduceMotionEnabled || ProcessInfo.processInfo.isLowPowerModeEnabled }

    func update(state: PersonalPresence, taps: Int) {
        if taps != self.taps { actor.tap(state.vital, now: CACurrentMediaTime()) }
        guard state != self.state || taps != self.taps else { return }
        self.state = state
        self.taps = taps
        wake()
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        guard window != nil else { link?.invalidate(); link = nil; return }
        if !started {
            started = true
            Task { [weak self] in
                guard let renderer = try? await MascotRenderer.shared.value, let self else { return }
                self.renderer = renderer
                self.face = MascotFace(renderer.art)
                self.figure.device = renderer.device
                self.wake()
            }
        }
        wake()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let scale = traitCollection.displayScale
        let unit = bounds.width / Self.window.width
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        figure.frame = bounds
        overlay.frame = bounds
        figure.contentsScale = scale
        overlay.contentsScale = scale
        figure.drawableSize = CGSize(width: (bounds.width * scale).rounded(), height: (bounds.height * scale).rounded())
        let disc = Self.disc.offsetBy(dx: -Self.window.minX, dy: -Self.window.minY).applying(CGAffineTransform(scaleX: unit, y: unit))
        let circle = CGPath(ellipseIn: disc, transform: nil)
        figureMask.frame = bounds
        figureMask.path = full ? circle : circle.intersection(CGPath(rect: CGRect(x: 0, y: 0, width: bounds.width, height: (MascotProps.ledge - Self.window.minY) * unit), transform: nil))
        CATransaction.commit()
        overlayContext = MascotBitmap.context(width: Int(figure.drawableSize.width), height: Int(figure.drawableSize.height))
        if let overlayContext {
            overlayContext.translateBy(x: 0, y: CGFloat(overlayContext.height))
            overlayContext.scaleBy(x: unit * scale, y: -unit * scale)
            overlayContext.translateBy(x: -Self.window.minX, y: -Self.window.minY)
        }
        wake()
    }

    /// 系统设置变化的通知可能不在主线程发出。
    @objc private nonisolated func resume() { Task { @MainActor [weak self] in self?.wake() } }
    @objc private nonisolated func pause() { Task { @MainActor [weak self] in self?.link?.isPaused = true } }

    private func wake() {
        guard window != nil, renderer != nil, bounds.width > 0 else { return }
        if link == nil {
            let link = CADisplayLink(target: DisplayLinkTarget(self), selector: #selector(DisplayLinkTarget.tick))
            link.add(to: .main, forMode: .common)
            self.link = link
        }
        // 睡着时动作很慢，少画几帧。
        link?.preferredFrameRateRange = state.vital == .sleeping ? CAFrameRateRange(minimum: 10, maximum: 20, preferred: 15) : CAFrameRateRange(minimum: 24, maximum: 40, preferred: 30)
        link?.isPaused = false
    }

    fileprivate func tick(_ link: CADisplayLink) {
        guard UIApplication.shared.applicationState != .background else { return }
        let now = link.timestamp
        let still = still
        let frame = actor.frame(state, now: CACurrentMediaTime(), dt: min(0.25, max(0.001, now - last)), still: still)
        last = now
        if draw(frame), still { link.isPaused = true }
    }

    private func draw(_ frame: MascotActor.Frame) -> Bool {
        guard let renderer, let face else { return false }
        let pose = frame.pose
        let drop = Self.headDrop + pose.sink * Self.sleepDrop
        let window = Self.window
        let uniforms = MascotRenderer.Uniforms(
            head: SIMD4(Float(pose.yaw), Float(pose.pitch), Float(pose.roll), Float(drop)),
            body: SIMD4(Float(frame.sway), Float(frame.breath), Float(pose.lean), Float(pose.dim)),
            window: SIMD4(Float(window.minX), Float(window.minY), Float(window.width), Float(window.width * bounds.height / bounds.width)),
            gray: Float(pose.gray))
        let changed = face.draw(pose, time: frame.time) || faceTextures.isEmpty
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        defer { CATransaction.commit() }
        guard renderer.draw(to: figure, uniforms, face: changed ? face.context : nil, faceTextures: &faceTextures, faceIndex: &faceIndex) else { return false }
        drawOverlay(pose, time: frame.time, drop: CGFloat(drop - Self.headDrop))
        return true
    }

    private func drawOverlay(_ pose: MascotPose, time: Double, drop: CGFloat) {
        guard let c = overlayContext, !MascotProps.isEmpty(pose) else { overlay.contents = nil; return }
        c.clear(Self.window.insetBy(dx: -10, dy: -200))
        c.isolated {
            c.clip(to: CGRect(x: Self.window.minX, y: Self.window.minY, width: Self.window.width, height: MascotProps.ledge - Self.window.minY))
            c.addEllipse(in: Self.disc)
            c.clip()
            MascotProps.draw(c, pose, time: time)
        }
        MascotProps.drawSymbols(c, pose, time: time, drop: drop)
        overlay.contents = c.makeImage()
    }
}

/// CADisplayLink 会强引用 target；隔一层让视图能正常释放。
private final class DisplayLinkTarget: NSObject {
    private weak var view: MascotStageView?
    init(_ view: MascotStageView) { self.view = view }
    @MainActor @objc func tick(_ link: CADisplayLink) {
        guard let view else { link.invalidate(); return }
        view.tick(link)
    }
}
