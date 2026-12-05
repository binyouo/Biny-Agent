import AppKit
import QuartzCore
import ImageIO

@MainActor final class ActionIndicatorView: NSView {
    let cursorLayer = CALayer()
    let pulseLayer = CAShapeLayer()
    let highlightLayer = CAShapeLayer()
    let badgeLayer = CALayer()
    private(set) var label = ""
    private var appliedScale: CGFloat = 0
    private var eventID: Int?
    private var hideTimer: Timer?
    private var point: CGPoint?
    override var isFlipped: Bool { true }
    nonisolated static let maximumTravel: TimeInterval = 0.25
    static let color = NSColor(srgbRed: 217.0/255, green: 119.0/255, blue: 87.0/255, alpha: 1)
    private static var cachedAppearance: CursorAppearance?

    nonisolated static func label(for action: ActionCursor.Action, symbol: String?) -> String {
        let arrows = ["arrow.up": "↑", "arrow.down": "↓", "arrow.left": "←", "arrow.right": "→"]
        switch action {
        case .click: return "点击"
        case .drag: return "拖动"
        case .type: return "输入"
        case .scroll: return "滚动" + (symbol.flatMap { arrows[$0] }.map { " " + $0 } ?? "")
        }
    }

    nonisolated static func travelDuration(distance: CGFloat) -> TimeInterval {
        distance < 1 ? 0 : min(maximumTravel, max(0.12, Double(distance) / 1600))
    }

    static func systemCursorScale() -> CGFloat {
        let domain = "com.apple.universalaccess" as CFString
        CFPreferencesAppSynchronize(domain)
        let value = (CFPreferencesCopyAppValue("mouseDriverCursorSize" as CFString, domain) as? NSNumber)?.doubleValue ?? 1
        return CGFloat(min(4, max(1, value.isFinite ? value : 1)))
    }

    static var appearance: CursorAppearance {
        let scale = systemCursorScale()
        if let cached = cachedAppearance, cached.scale == scale { return cached }
        let value = makeAppearance(scale: scale)
        cachedAppearance = value
        return value
    }

    static func makeAppearance(scale: CGFloat) -> CursorAppearance {
        let arrow = NSCursor.arrow
        let size = CGSize(width: arrow.image.size.width * scale, height: arrow.image.size.height * scale)
        let hotspot = CGPoint(x: arrow.hotSpot.x * scale, y: arrow.hotSpot.y * scale)
        let width = Int(ceil(size.width * 2)), height = Int(ceil(size.height * 2))
        guard width > 0, height > 0,
              let source = arrow.image.representations.max(by: { $0.pixelsWide < $1.pixelsWide })?.cgImage(forProposedRect: nil, context: nil, hints: nil),
              let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                                      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue),
              let pixels = context.data?.bindMemory(to: UInt8.self, capacity: width * height * 4)
        else { return CursorAppearance(scale: scale, image: nil, size: size, hotspot: hotspot) }
        context.interpolationQuality = .high
        context.draw(source, in: CGRect(x: 0, y: 0, width: width, height: height))
        let accent = color.usingColorSpace(.deviceRGB) ?? color
        let tint = [accent.redComponent, accent.greenComponent, accent.blueComponent].map { Double($0) * 255 }
        for index in stride(from: 0, to: width * height * 4, by: 4) {
            let alpha = Double(pixels[index + 3])
            guard alpha > 0 else { continue }
            let rgb = (0..<3).map { Double(pixels[index + $0]) * 255 / alpha }
            let lightness = min(1, (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255)
            if alpha < 128 && lightness < 0.5 { continue }
            for channel in 0..<3 {
                pixels[index + channel] = UInt8(min(alpha, (tint[channel] * (1 - lightness) + 255 * lightness) * alpha / 255).rounded())
            }
        }
        return CursorAppearance(scale: scale, image: context.makeImage(), size: size, hotspot: hotspot)
    }

    override init(frame: NSRect) {
        super.init(frame: frame)
        wantsLayer = true; layer?.isGeometryFlipped = true
        cursorLayer.contentsGravity = .resizeAspect
        applyAppearance()
        pulseLayer.bounds = CGRect(x: -15, y: -15, width: 30, height: 30)
        pulseLayer.path = CGPath(ellipseIn: CGRect(x: -15, y: -15, width: 30, height: 30), transform: nil)
        pulseLayer.fillColor = Self.color.withAlphaComponent(0.12).cgColor
        pulseLayer.strokeColor = Self.color.cgColor; pulseLayer.lineWidth = 2
        highlightLayer.fillColor = Self.color.withAlphaComponent(0.08).cgColor
        highlightLayer.strokeColor = Self.color.cgColor; highlightLayer.lineWidth = 2
        badgeLayer.contentsGravity = .resizeAspect; badgeLayer.backgroundColor = Self.color.cgColor
        badgeLayer.cornerRadius = 5
        for item in [highlightLayer, pulseLayer, cursorLayer, badgeLayer] { item.opacity = 0; layer?.addSublayer(item) }
    }
    required init?(coder: NSCoder) { nil }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    private func applyAppearance() {
        let appearance = Self.appearance
        guard appearance.scale != appliedScale else { return }
        appliedScale = appearance.scale
        cursorLayer.bounds = CGRect(origin: .zero, size: appearance.size)
        cursorLayer.anchorPoint = CGPoint(x: appearance.hotspot.x / appearance.size.width, y: appearance.hotspot.y / appearance.size.height)
        cursorLayer.contents = appearance.image
    }

    private func badgePosition(_ target: CGPoint) -> CGPoint {
        let half = badgeLayer.bounds.width / 2
        let size = cursorLayer.bounds.size, hotspot = CGPoint(x: cursorLayer.anchorPoint.x * size.width, y: cursorLayer.anchorPoint.y * size.height)
        let right = target.x + size.width - hotspot.x + half
        let x = right + half <= bounds.maxX || bounds.width == 0 ? right : target.x - 6 - half
        return CGPoint(x: x, y: target.y + size.height - hotspot.y)
    }

    private func glide(_ item: CALayer, from: CGPoint, to: CGPoint, duration: TimeInterval) {
        let position = CABasicAnimation(keyPath: "position")
        position.fromValue = NSValue(point: from); position.toValue = NSValue(point: to)
        position.duration = duration; position.timingFunction = CAMediaTimingFunction(name: .easeOut)
        item.add(position, forKey: "move")
    }

    private func renderBadge(_ text: String) {
        guard text != label || badgeLayer.contents == nil else { return }
        label = text
        let attributes: [NSAttributedString.Key: Any] = [.font: NSFont.systemFont(ofSize: 10, weight: .semibold), .foregroundColor: NSColor.white]
        let width = ceil((text as NSString).size(withAttributes: attributes).width) + 12
        badgeLayer.bounds = CGRect(x: 0, y: 0, width: width, height: 18)
        let badge = NSImage(size: badgeLayer.bounds.size)
        badge.lockFocus()
        (text as NSString).draw(at: NSPoint(x: 6, y: 3), withAttributes: attributes)
        badge.unlockFocus()
        badgeLayer.contents = badge.cgImage(forProposedRect: nil, context: nil, hints: nil)
    }

    private func setHighlight(_ rect: CGRect?) {
        if let rect, rect.width > 0, rect.height > 0 {
            highlightLayer.path = CGPath(roundedRect: rect.insetBy(dx: -3, dy: -3), cornerWidth: 5, cornerHeight: 5, transform: nil)
            highlightLayer.opacity = 1
        } else { highlightLayer.opacity = 0 }
    }

    private func scheduleHide(_ duration: TimeInterval) {
        hideTimer?.invalidate()
        hideTimer = Timer.scheduledTimer(withTimeInterval: max(0, duration), repeats: false) { [weak self] _ in
            MainActor.assumeIsolated { self?.hide() }
        }
    }

    @discardableResult
    func prepare(at target: CGPoint, from origin: CGPoint? = nil, label text: String, highlight: CGRect?, eventID: Int,
                 duration: TimeInterval = ActionCursor.lifetime,
                 reduceMotion: Bool = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion) -> TimeInterval {
        let visible = point != nil
        let previous = visible ? cursorLayer.presentation()?.position ?? point : origin
        let previousBadge = visible ? badgeLayer.presentation()?.position : nil
        let newEvent = self.eventID != eventID
        CATransaction.begin(); CATransaction.setDisableActions(true)
        applyAppearance()
        renderBadge("Biny · " + text)
        cursorLayer.position = target; cursorLayer.opacity = 1; pulseLayer.position = target
        badgeLayer.position = badgePosition(target); badgeLayer.opacity = 1
        setHighlight(highlight)
        if newEvent { pulseLayer.removeAllAnimations(); pulseLayer.opacity = 0 }
        CATransaction.commit()
        var travel: TimeInterval = 0
        if reduceMotion { cursorLayer.removeAllAnimations(); badgeLayer.removeAllAnimations() }
        else {
            if newEvent, let previous, previous != target {
                travel = Self.travelDuration(distance: hypot(target.x - previous.x, target.y - previous.y))
                if travel > 0 {
                    glide(cursorLayer, from: previous, to: target, duration: travel)
                    glide(badgeLayer, from: previousBadge ?? badgePosition(previous), to: badgeLayer.position, duration: travel)
                }
            }
        }
        point = target; self.eventID = eventID
        scheduleHide(duration)
        return travel
    }

    func land(action: ActionCursor.Action, reduceMotion: Bool = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion) {
        pulseLayer.removeAllAnimations()
        guard action == .click else { return }
        CATransaction.begin(); CATransaction.setDisableActions(true); pulseLayer.opacity = reduceMotion ? 0.7 : 0; CATransaction.commit()
        guard !reduceMotion else { return }
        let scale = CABasicAnimation(keyPath: "transform.scale"); scale.fromValue = 0.35; scale.toValue = 1.5
        let opacity = CABasicAnimation(keyPath: "opacity"); opacity.fromValue = 0.9; opacity.toValue = 0
        let pulse = CAAnimationGroup(); pulse.animations = [scale, opacity]; pulse.duration = 0.35
        pulseLayer.add(pulse, forKey: "click")
    }

    func relocate(to target: CGPoint, highlight: CGRect?) {
        CATransaction.begin(); CATransaction.setDisableActions(true)
        for item in [cursorLayer, badgeLayer] { item.removeAnimation(forKey: "move") }
        cursorLayer.position = target; pulseLayer.position = target
        badgeLayer.position = badgePosition(target)
        setHighlight(highlight)
        CATransaction.commit()
        point = target
    }

    func show(at target: CGPoint, action: ActionCursor.Action, symbol: String?, eventID: Int, duration: TimeInterval = ActionCursor.lifetime, reduceMotion: Bool = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion) {
        let newEvent = self.eventID != eventID
        prepare(at: target, label: Self.label(for: action, symbol: symbol), highlight: nil, eventID: eventID, duration: duration, reduceMotion: reduceMotion)
        if newEvent { land(action: action, reduceMotion: reduceMotion) }
    }

    func hide() {
        hideTimer?.invalidate(); hideTimer = nil
        CATransaction.begin(); CATransaction.setDisableActions(true)
        for item in [cursorLayer, pulseLayer, badgeLayer, highlightLayer] { item.removeAllAnimations(); item.opacity = 0 }
        CATransaction.commit()
        point = nil; eventID = nil
    }
}

struct CursorAppearance {
    let scale: CGFloat
    let image: CGImage?
    let size: CGSize
    let hotspot: CGPoint
    let feedbackFields: [String: Any]

    init(scale: CGFloat, image: CGImage?, size: CGSize, hotspot: CGPoint) {
        self.scale = scale; self.image = image; self.size = size; self.hotspot = hotspot
        var fields: [String: Any] = ["hotspot": ["x": hotspot.x, "y": hotspot.y], "size": ["width": size.width, "height": size.height]]
        if let image, let png = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]) {
            fields["image"] = ["mimeType": "image/png", "dataBase64": png.base64EncodedString()]
        }
        feedbackFields = fields
    }
}
