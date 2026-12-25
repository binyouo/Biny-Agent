// A progressive blur: what's behind it blurs more the further down it is,
// with no tint at all. SwiftUI's materials can't do this: a material is a
// fixed blur plus its own grey, and fading one out with a mask only
// crossfades sharp rows with frosted ones — thin, it reads as plain
// transparency; thick, as a grey slab.
//
// The blur is Core Animation's variable blur (the one the system's own
// scroll-edge effect uses), set on a UIVisualEffectView's backdrop layer,
// with the effect view's tint and grain hidden.

import SwiftUI
import UIKit

struct ProgressiveBlur: UIViewRepresentable {
    /// Blur radius at the bottom, in points.
    var radius: CGFloat = 14
    /// From the top: the blur grows over `ramp` points, full below that.
    var ramp: CGFloat = 112

    func makeUIView(context: Context) -> ProgressiveBlurView {
        ProgressiveBlurView(radius: radius, ramp: ramp)
    }

    func updateUIView(_ view: ProgressiveBlurView, context: Context) {
        view.radius = radius
        view.ramp = ramp
        view.setNeedsLayout()
    }
}

final class ProgressiveBlurView: UIVisualEffectView {
    private final class MaskBox {
        let image: CGImage
        init(_ image: CGImage) { self.image = image }
    }
    private static let maskCache: NSCache<NSString, MaskBox> = {
        let c = NSCache<NSString, MaskBox>()
        c.countLimit = 32
        return c
    }()

    var radius: CGFloat
    var ramp: CGFloat
    private var maskedFor: CGSize = .zero
    private var appliedRadius: CGFloat = -1
    private var appliedRamp: CGFloat = -1

    init(radius: CGFloat, ramp: CGFloat) {
        self.radius = radius
        self.ramp = ramp
        super.init(effect: UIBlurEffect(style: .regular))
        isUserInteractionEnabled = false
        backgroundColor = .clear
    }

    required init?(coder: NSCoder) { fatalError() }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        // Without the screen's scale the unblurred top edge pixelates.
        if let window, let backdrop = subviews.first {
            backdrop.layer.setValue(window.screen.scale, forKey: "scale")
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        // The effect view re-adds its tint on trait changes; keep it gone.
        for view in subviews.dropFirst() { view.alpha = 0 }
        guard bounds.width > 0, bounds.height > 0 else { return }
        guard bounds.size != maskedFor || radius != appliedRadius || ramp != appliedRamp else { return }
        maskedFor = bounds.size
        appliedRadius = radius
        appliedRamp = ramp
        guard let filter = Self.variableBlur(), let backdrop = subviews.first else {
            // No variable blur on this OS: no blur rather than a grey slab.
            effect = nil
            return
        }
        filter.setValue(radius, forKey: "inputRadius")
        filter.setValue(Self.mask(height: bounds.height, ramp: ramp), forKey: "inputMaskImage")
        filter.setValue(true, forKey: "inputNormalizeEdges")
        backdrop.layer.filters = [filter]
    }

    private static func variableBlur() -> NSObject? {
        guard let type = NSClassFromString(["CA", "Filter"].joined()) as? NSObject.Type else { return nil }
        let make = NSSelectorFromString("filterWithType:")
        guard type.responds(to: make),
              let filter = type.perform(make, with: ["variable", "Blur"].joined())?.takeUnretainedValue() as? NSObject
        else { return nil }
        return filter
    }

    /// Alpha is blur strength: clear at the top, eased in over `ramp`
    /// points, opaque below.
    private static func mask(height: CGFloat, ramp: CGFloat) -> CGImage? {
        let rows = max(2, Int(height.rounded(.up)))
        let key = "\(rows)|\(Int(ramp.rounded()))" as NSString
        if let hit = maskCache.object(forKey: key) { return hit.image }
        let size = CGSize(width: 1, height: rows)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = false
        let image = UIGraphicsImageRenderer(size: size, format: format).image { ctx in
            for y in 0..<rows {
                let t = min(1, CGFloat(y) / max(1, ramp))
                let eased = t * t * (3 - 2 * t)  // smoothstep: no visible start or end of the ramp
                UIColor(white: 0, alpha: eased).setFill()
                ctx.fill(CGRect(x: 0, y: CGFloat(y), width: 1, height: 1))
            }
        }
        if let cg = image.cgImage {
            maskCache.setObject(MaskBox(cg), forKey: key)
            return cg
        }
        return nil
    }
}
