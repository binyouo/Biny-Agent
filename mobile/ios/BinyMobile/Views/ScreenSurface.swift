import SwiftUI
import UIKit
import WebRTC

/// 电脑画面的显示与手势。坐标一律换算成画面上的比例（0…1）交给电脑。
///
/// - 点按模式：轻点单击、双击双击、双指轻点右键、单指滑动滚动（松手后带惯性）、长按后拖动为拖拽。
/// - 鼠标模式：手机当触控板——单指移动光标、轻点单击、双击双击、双指轻点右键、长按后拖动为拖拽、双指滑动滚动。
/// - 两种模式都能捏合放大（最多 4 倍）；放大后点按模式用双指平移画面，鼠标模式画面跟着光标走。
/// - 只看不控时单指平移画面，双击在 1 倍与 2.5 倍之间切换。
struct ScreenSurface: UIViewRepresentable {
    enum Mode { case touch, mouse }

    let track: RTCVideoTrack?
    let image: UIImage?
    let mode: Mode
    let controlling: Bool
    @Binding var cursor: CGPoint
    /// 一次操作；第二个参数为 true 表示光标移动（可以丢，只要最新位置）。
    let onInput: ([String: Any], Bool) -> Void
    /// 画面在手机上实际占用的像素（含放大）。
    let onViewPixels: (CGSize) -> Void

    func makeUIView(context: Context) -> ScreenSurfaceView {
        let view = ScreenSurfaceView()
        update(view)
        return view
    }

    func updateUIView(_ view: ScreenSurfaceView, context: Context) { update(view) }

    static func dismantleUIView(_ view: ScreenSurfaceView, coordinator: ()) { view.show(track: nil, image: nil) }

    private func update(_ view: ScreenSurfaceView) {
        view.onInput = onInput
        view.onViewPixels = onViewPixels
        view.onCursor = { point in if cursor != point { cursor = point } }
        view.mode = mode
        view.controlling = controlling
        if view.cursor != cursor { view.cursor = cursor; view.setNeedsLayout() }
        view.show(track: track, image: image)
    }
}

final class ScreenSurfaceView: UIView, UIGestureRecognizerDelegate, RTCVideoViewDelegate {
    var mode = ScreenSurface.Mode.touch { didSet { if mode != oldValue { setNeedsLayout() } } }
    var controlling = false { didSet { if controlling != oldValue { setNeedsLayout() } } }
    var cursor = CGPoint(x: 0.5, y: 0.5)
    var onInput: (([String: Any], Bool) -> Void)?
    var onCursor: ((CGPoint) -> Void)?
    var onViewPixels: ((CGSize) -> Void)?

    private let content = UIView()
    private let imageView = UIImageView()
    private var videoView: RTCMTLVideoView?
    private var track: RTCVideoTrack?
    private let cursorView = UIImageView(image: UIImage(systemName: "cursorarrow", withConfiguration: UIImage.SymbolConfiguration(pointSize: 17, weight: .regular)))
    /// 画面宽高比；视频尺寸或截图到达后更新。
    private var aspect: CGFloat = 16 / 10
    private var zoom: CGFloat = 1
    /// 视图中心对着的画面位置（比例）。
    private var focus = CGPoint(x: 0.5, y: 0.5)
    private var reportedPixels: CGSize = .zero
    /// 点按模式下这次滚动的落点。
    private var scrollPoint = CGPoint(x: 0.5, y: 0.5)
    /// 换算成电脑上的滚动距离后不足一个点的余数，留到下一次，免得慢速滑动被吞掉。
    private var scrollRemainder = CGPoint.zero
    private var inertia: CADisplayLink?
    private var inertiaVelocity = CGPoint.zero
    private var dragLocation = CGPoint.zero
    private var dragging = false
    private let tapFeedback = UIImpactFeedbackGenerator(style: .light)

    /// 滑过整个画面高度大约滚动电脑上 1000 个点，放大后同样的手指距离滚得更少，跟手。
    private static let scrollPointsPerPicture: CGFloat = 1000
    private static let maxZoom: CGFloat = 4

    override init(frame: CGRect) {
        super.init(frame: frame)
        clipsToBounds = true
        backgroundColor = UIColor.black.withAlphaComponent(0.25)
        imageView.contentMode = .scaleToFill
        content.addSubview(imageView)
        addSubview(content)
        cursorView.tintColor = .white
        cursorView.layer.shadowColor = UIColor.black.cgColor
        cursorView.layer.shadowOpacity = 0.8
        cursorView.layer.shadowRadius = 1.5
        cursorView.layer.shadowOffset = .zero
        cursorView.isHidden = true
        addSubview(cursorView)
        installGestures()
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    func show(track next: RTCVideoTrack?, image: UIImage?) {
        if next !== track {
            if let track, let videoView { track.remove(videoView) }
            track = next
            if let next {
                let view = videoView ?? {
                    let view = RTCMTLVideoView(frame: .zero)
                    view.videoContentMode = .scaleToFill
                    view.delegate = self
                    content.addSubview(view)
                    videoView = view
                    return view
                }()
                next.add(view)
            }
        }
        videoView?.isHidden = track == nil
        imageView.isHidden = track != nil
        if track == nil, imageView.image !== image {
            imageView.image = image
            if let image, image.size.height > 0 { setAspect(image.size.width / image.size.height) }
        }
    }

    func videoView(_ videoView: RTCVideoRenderer, didChangeVideoSize size: CGSize) {
        guard size.width > 0, size.height > 0 else { return }
        DispatchQueue.main.async { self.setAspect(size.width / size.height) }
    }

    private func setAspect(_ next: CGFloat) {
        guard abs(next - aspect) > 0.001 else { return }
        aspect = next
        setNeedsLayout()
    }

    // MARK: - 布局

    /// 画面当前显示的位置与大小：按宽高比放进视图，乘以放大倍数，再按 focus 平移并限制在可见范围内。
    private var pictureFrame: CGRect {
        guard bounds.width > 0, bounds.height > 0 else { return .zero }
        let fit = bounds.width / bounds.height > aspect
            ? CGSize(width: bounds.height * aspect, height: bounds.height)
            : CGSize(width: bounds.width, height: bounds.width / aspect)
        let size = CGSize(width: fit.width * zoom, height: fit.height * zoom)
        func origin(_ length: CGFloat, _ available: CGFloat, _ focus: CGFloat) -> CGFloat {
            if length <= available { return (available - length) / 2 }
            return min(0, max(available - length, available / 2 - focus * length))
        }
        return CGRect(x: origin(size.width, bounds.width, focus.x), y: origin(size.height, bounds.height, focus.y), width: size.width, height: size.height)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let frame = pictureFrame
        // focus 与限制后的位置保持一致，下一次平移从看到的位置开始。
        if frame.width > 0 { focus = CGPoint(x: (bounds.midX - frame.minX) / frame.width, y: (bounds.midY - frame.minY) / frame.height) }
        content.frame = frame
        imageView.frame = content.bounds
        videoView?.frame = content.bounds
        cursorView.isHidden = !(controlling && mode == .mouse)
        let tip = CGPoint(x: frame.minX + cursor.x * frame.width, y: frame.minY + cursor.y * frame.height)
        cursorView.frame = CGRect(x: tip.x - 4, y: tip.y - 3, width: 20, height: 22)
        let pixels = CGSize(width: frame.width * contentScaleFactor, height: frame.height * contentScaleFactor)
        if frame.width > 0, pixels != reportedPixels {
            reportedPixels = pixels
            onViewPixels?(pixels)
        }
    }

    /// 视图上的点换成画面上的比例，限制在 0…1。
    private func ratio(_ location: CGPoint) -> CGPoint {
        let frame = pictureFrame
        guard frame.width > 0, frame.height > 0 else { return CGPoint(x: 0.5, y: 0.5) }
        return CGPoint(x: min(1, max(0, (location.x - frame.minX) / frame.width)), y: min(1, max(0, (location.y - frame.minY) / frame.height)))
    }

    private func setZoom(_ next: CGFloat, anchor: CGPoint) {
        let before = pictureFrame
        guard before.width > 0 else { return }
        // 手指下的那个画面位置放大后仍在手指下。
        let pinned = CGPoint(x: (anchor.x - before.minX) / before.width, y: (anchor.y - before.minY) / before.height)
        zoom = min(Self.maxZoom, max(1, next))
        let size = pictureFrame.size
        focus = CGPoint(x: pinned.x + (bounds.midX - anchor.x) / size.width, y: pinned.y + (bounds.midY - anchor.y) / size.height)
        setNeedsLayout()
    }

    private func panPicture(by delta: CGPoint) {
        let frame = pictureFrame
        guard frame.width > 0 else { return }
        focus = CGPoint(x: focus.x - delta.x / frame.width, y: focus.y - delta.y / frame.height)
        setNeedsLayout()
    }

    /// 放大后光标走到画面边缘时，画面跟着挪，光标始终留在可见区域里。
    private func followCursor() {
        guard zoom > 1 else { return }
        let frame = pictureFrame
        let tip = CGPoint(x: frame.minX + cursor.x * frame.width, y: frame.minY + cursor.y * frame.height)
        let safe = bounds.insetBy(dx: min(48, bounds.width / 4), dy: min(48, bounds.height / 4))
        var delta = CGPoint.zero
        if tip.x < safe.minX { delta.x = safe.minX - tip.x } else if tip.x > safe.maxX { delta.x = safe.maxX - tip.x }
        if tip.y < safe.minY { delta.y = safe.minY - tip.y } else if tip.y > safe.maxY { delta.y = safe.maxY - tip.y }
        if delta != .zero { panPicture(by: delta) }
    }

    // MARK: - 手势

    private func installGestures() {
        let doubleTap = UITapGestureRecognizer(target: self, action: #selector(doubleTapped(_:)))
        doubleTap.numberOfTapsRequired = 2
        let tap = UITapGestureRecognizer(target: self, action: #selector(tapped(_:)))
        tap.require(toFail: doubleTap)
        let twoFingerTap = UITapGestureRecognizer(target: self, action: #selector(twoFingerTapped(_:)))
        twoFingerTap.numberOfTouchesRequired = 2
        let pan = UIPanGestureRecognizer(target: self, action: #selector(panned(_:)))
        pan.maximumNumberOfTouches = 1
        let twoFingerPan = UIPanGestureRecognizer(target: self, action: #selector(twoFingerPanned(_:)))
        twoFingerPan.minimumNumberOfTouches = 2
        twoFingerPan.maximumNumberOfTouches = 2
        twoFingerPan.delegate = self
        let pinch = UIPinchGestureRecognizer(target: self, action: #selector(pinched(_:)))
        pinch.delegate = self
        let longPress = UILongPressGestureRecognizer(target: self, action: #selector(longPressed(_:)))
        longPress.minimumPressDuration = 0.35
        for recognizer in [doubleTap, tap, twoFingerTap, pan, twoFingerPan, pinch, longPress] { addGestureRecognizer(recognizer) }
    }

    /// 捏合与双指平移同时进行：一边放大一边挪。
    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
        (gestureRecognizer is UIPinchGestureRecognizer && other is UIPanGestureRecognizer) || (gestureRecognizer is UIPanGestureRecognizer && other is UIPinchGestureRecognizer)
    }

    /// 新的触摸让惯性滚动停下，和系统滚动视图一样。
    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        stopInertia()
        super.touchesBegan(touches, with: event)
    }

    private func send(_ event: [String: Any], motion: Bool = false) { onInput?(event, motion) }

    /// 点按模式用手指所在位置，鼠标模式用光标。
    private func target(_ location: CGPoint) -> CGPoint {
        guard mode == .touch else { return cursor }
        moveCursor(to: ratio(location))
        return cursor
    }

    private func moveCursor(to point: CGPoint) {
        cursor = point
        onCursor?(point)
        setNeedsLayout()
    }

    private func click(at point: CGPoint, extra: [String: Any] = [:]) {
        tapFeedback.impactOccurred()
        send(["kind": "click", "x": Double(point.x), "y": Double(point.y)].merging(extra) { $1 })
    }

    @objc private func tapped(_ gesture: UITapGestureRecognizer) {
        guard controlling else { return }
        click(at: target(gesture.location(in: self)))
    }

    @objc private func doubleTapped(_ gesture: UITapGestureRecognizer) {
        guard controlling else {
            setZoom(zoom > 1 ? 1 : 2.5, anchor: gesture.location(in: self))
            return
        }
        click(at: target(gesture.location(in: self)), extra: ["clicks": 2])
    }

    @objc private func twoFingerTapped(_ gesture: UITapGestureRecognizer) {
        guard controlling else { return }
        click(at: target(gesture.location(in: self)), extra: ["button": "right"])
    }

    @objc private func panned(_ gesture: UIPanGestureRecognizer) {
        let delta = gesture.translation(in: self)
        gesture.setTranslation(.zero, in: self)
        guard controlling else { panPicture(by: delta); return }
        switch mode {
        case .touch:
            if gesture.state == .began {
                // 识别出滑动时手指已经离开起点一小段，落点取起点。
                scrollPoint = ratio(CGPoint(x: gesture.location(in: self).x - delta.x, y: gesture.location(in: self).y - delta.y))
                scrollRemainder = .zero
            }
            scroll(by: delta, at: scrollPoint)
            if gesture.state == .ended { startInertia(gesture.velocity(in: self), at: scrollPoint) }
        case .mouse:
            let frame = pictureFrame
            guard frame.width > 0 else { return }
            // 慢移精确，快甩走得远：速度越快倍率越高，最多 3 倍。
            let velocity = gesture.velocity(in: self)
            let gain = min(3, max(1, hypot(velocity.x, velocity.y) / 600))
            moveCursor(to: CGPoint(x: min(1, max(0, cursor.x + delta.x * gain / frame.width)), y: min(1, max(0, cursor.y + delta.y * gain / frame.height))))
            send(["kind": "move", "x": Double(cursor.x), "y": Double(cursor.y)], motion: true)
            followCursor()
        }
    }

    @objc private func twoFingerPanned(_ gesture: UIPanGestureRecognizer) {
        let delta = gesture.translation(in: self)
        gesture.setTranslation(.zero, in: self)
        guard controlling, mode == .mouse else { panPicture(by: delta); return }
        if gesture.state == .began { scrollRemainder = .zero }
        scroll(by: delta, at: cursor)
        if gesture.state == .ended { startInertia(gesture.velocity(in: self), at: cursor) }
    }

    @objc private func pinched(_ gesture: UIPinchGestureRecognizer) {
        guard gesture.numberOfTouches >= 2 || gesture.state == .ended else { return }
        setZoom(zoom * gesture.scale, anchor: gesture.location(in: self))
        gesture.scale = 1
        if mode == .mouse, controlling { followCursor() }
    }

    @objc private func longPressed(_ gesture: UILongPressGestureRecognizer) {
        guard controlling else { return }
        let location = gesture.location(in: self)
        switch gesture.state {
        case .began:
            let point = target(location)
            dragLocation = location
            dragging = true
            UIImpactFeedbackGenerator(style: .medium).impactOccurred()
            send(["kind": "down", "x": Double(point.x), "y": Double(point.y)])
        case .changed:
            guard dragging else { return }
            if mode == .touch {
                moveCursor(to: ratio(location))
            } else {
                let frame = pictureFrame
                guard frame.width > 0 else { return }
                moveCursor(to: CGPoint(x: min(1, max(0, cursor.x + (location.x - dragLocation.x) / frame.width)), y: min(1, max(0, cursor.y + (location.y - dragLocation.y) / frame.height))))
                followCursor()
            }
            dragLocation = location
            send(["kind": "move", "x": Double(cursor.x), "y": Double(cursor.y)], motion: true)
        default:
            guard dragging else { return }
            dragging = false
            send(["kind": "up", "x": Double(cursor.x), "y": Double(cursor.y)])
        }
    }

    // MARK: - 滚动

    /// 手指方向即内容移动方向（与手机上滚动一致）。
    private func scroll(by delta: CGPoint, at point: CGPoint) {
        let frame = pictureFrame
        guard frame.height > 0 else { return }
        let unit = Self.scrollPointsPerPicture / frame.height
        let dx = delta.x * unit + scrollRemainder.x, dy = delta.y * unit + scrollRemainder.y
        let whole = CGPoint(x: dx.rounded(.towardZero), y: dy.rounded(.towardZero))
        scrollRemainder = CGPoint(x: dx - whole.x, y: dy - whole.y)
        guard whole != .zero else { return }
        send(["kind": "scroll", "x": Double(point.x), "y": Double(point.y), "dx": Double(whole.x), "dy": Double(whole.y)])
    }

    private func startInertia(_ velocity: CGPoint, at point: CGPoint) {
        stopInertia()
        guard hypot(velocity.x, velocity.y) > 200 else { return }
        inertiaVelocity = velocity
        scrollPoint = point
        let link = CADisplayLink(target: self, selector: #selector(inertiaStep(_:)))
        link.add(to: .main, forMode: .common)
        inertia = link
    }

    @objc private func inertiaStep(_ link: CADisplayLink) {
        let elapsed = CGFloat(max(1.0 / 120, link.targetTimestamp - link.timestamp))
        scroll(by: CGPoint(x: inertiaVelocity.x * elapsed, y: inertiaVelocity.y * elapsed), at: scrollPoint)
        // 每 1/60 秒保留 94%，约半秒到一秒停下。
        let decay = pow(0.94, elapsed * 60)
        inertiaVelocity = CGPoint(x: inertiaVelocity.x * decay, y: inertiaVelocity.y * decay)
        if hypot(inertiaVelocity.x, inertiaVelocity.y) < 40 { stopInertia() }
    }

    private func stopInertia() {
        inertia?.invalidate()
        inertia = nil
    }

    override func willMove(toWindow newWindow: UIWindow?) {
        super.willMove(toWindow: newWindow)
        if newWindow == nil { stopInertia() }
    }
}
