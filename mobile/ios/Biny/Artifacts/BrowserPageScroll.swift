// The Remote Browser's page moves under the finger on the phone itself.
//
// A scroll goes to the computer's Chrome and comes back as a frame a round
// trip later (the relay, Chrome, the JPEG); a page that only moved when that
// frame came felt stuck to the finger by a rubber band. So the phone shifts
// the frame it has by the scrolls the computer has not shown yet, and the
// frames catch up behind: each says the last numbered scroll it shows and
// where the page was scrolled to (electron/chrome-live-scroll.ts).
//
// Where a frame disagrees with what was shown (a scroll the page could not
// take, a page that moved on its own), the difference eases away instead of
// jumping. At the page's ends the shift stretches like a rubber band while
// the finger pulls, and settles back once it stops.

import QuartzCore
import UIKit

@MainActor
final class BrowserPageScroll {
    /// The computer numbers its frames' scrolls (an older one does not, and
    /// then nothing moves until its frame comes, as before).
    private(set) var tagged = false
    private var nextId = 0
    private var pending: [(id: Int, dy: CGFloat)] = []
    private var applied = 0
    /// The document's scroll offset in the frame on screen (DIP), when known.
    private var frameY: CGFloat?
    /// How far the document scrolls (DIP), when known.
    private var maxY: CGFloat?
    /// The frame's height (DIP): how far a rubber band stretches.
    var viewHeight: CGFloat = 0
    /// A frame that disagreed with what was shown, easing away (DIP).
    private var correction: CGFloat = 0
    /// The finger (or its flick) is moving the page: the ends stretch.
    private var active = false
    private var settleWork: DispatchWorkItem?
    private var link: CADisplayLink?
    private var lastTick: CFTimeInterval = 0

    /// Called whenever `offset` changes.
    var onChange: (() -> Void)?

    // MARK: - From the phone

    /// A scroll the phone is about to send: its number for the computer.
    func send(dy: CGFloat) -> Int {
        nextId += 1
        if tagged { pending.append((nextId, dy)) }
        active = true
        settleWork?.cancel()
        let work = DispatchWorkItem { [weak self] in self?.settle() }
        settleWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.08, execute: work)
        if tagged { onChange?() }
        return nextId
    }

    // MARK: - From the computer

    /// A frame is on screen now; `scrolled` and `sy` came with it.
    func frameShown(scrolled: Int?, sy: CGFloat?) {
        guard let scrolled else {
            // An older computer: its frames are the page as it is.
            tagged = false
            frameY = nil
            correction = 0
            onChange?()
            return
        }
        let before = visibleTop
        tagged = true
        let moved = sy != nil && frameY != nil && abs(sy! - frameY!) > 0.01
        take(upTo: scrolled)
        if let sy {
            frameY = sy
            if let m = maxY, sy > m { maxY = sy }
        }
        // The document moved: keep what is on screen where it was, and ease
        // whatever the frame disagrees with. (An inner scroller's frame shows
        // its own move; shifting it back would show that move twice.)
        if moved, let before { ease(from: before) }
        onChange?()
    }

    /// Scrolls the computer took without a new frame (the page's end).
    func scrolled(_ id: Int) {
        guard tagged else { return }
        let before = visibleTop
        take(upTo: id)
        if let before { ease(from: before) }
        onChange?()
    }

    func extent(maxY m: CGFloat) {
        let before = visibleTop
        maxY = max(m, frameY ?? 0)
        if let before { ease(from: before) }
        onChange?()
    }

    /// Another tab, a new connection: nothing carries over.
    func reset() {
        pending.removeAll()
        frameY = nil
        maxY = nil
        correction = 0
        tagged = false
        stopLink()
        onChange?()
    }

    // MARK: - Shown

    /// How far up the frame on screen is moved (DIP of the frame; negative
    /// moves it down).
    var offset: CGFloat {
        guard tagged else { return 0 }
        return shift + correction
    }

    /// The shift the unshown scrolls make, held to the page's ends.
    private var shift: CGFloat {
        let residual = pending.reduce(0) { $0 + $1.dy }
        guard let y = frameY, let m = maxY else { return residual }
        let top = y + residual
        let held: CGFloat
        if top < 0 {
            held = active ? -rubber(-top) : 0
        } else if top > m {
            held = active ? m + rubber(top - m) : m
        } else {
            held = top
        }
        return held - y
    }

    /// The document offset at the screen's top, when it is known.
    private var visibleTop: CGFloat? {
        guard tagged, let y = frameY else { return nil }
        return y + offset
    }

    /// UIScrollView's: the further it is pulled, the less it gives.
    private func rubber(_ x: CGFloat) -> CGFloat {
        let d = max(viewHeight, 1)
        return (1 - 1 / (x * 0.55 / d + 1)) * d
    }

    private func take(upTo id: Int) {
        applied = max(applied, id)
        pending.removeAll { $0.id <= applied }
    }

    /// The finger has stopped: an end pulled past settles back.
    private func settle() {
        let before = visibleTop
        active = false
        if let before { ease(from: before) }
        onChange?()
    }

    /// Keeps the screen's top at `before` for now and eases it to where it belongs.
    private func ease(from before: CGFloat) {
        guard let y = frameY else { return }
        let now = y + shift
        correction = before - now
        if abs(correction) < 0.5 {
            correction = 0
            return
        }
        startLink()
    }

    private func startLink() {
        guard link == nil else { return }
        let l = CADisplayLink(target: LinkTarget(self), selector: #selector(LinkTarget.tick(_:)))
        l.preferredFrameRateRange = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
        l.add(to: .main, forMode: .common)
        link = l
        lastTick = CACurrentMediaTime()
    }

    private func stopLink() {
        link?.invalidate()
        link = nil
    }

    fileprivate func tick(_ l: CADisplayLink) {
        let now = l.targetTimestamp
        let dt = max(0, min(now - lastTick, 0.05))
        lastTick = now
        // A critically quick fade: most of it gone in about 150ms.
        correction *= CGFloat(exp(-dt / 0.06))
        if abs(correction) < 0.3 {
            correction = 0
            stopLink()
        }
        onChange?()
    }

    /// The link holds its target strongly; this one holds the scroll weakly.
    @MainActor private final class LinkTarget: NSObject {
        weak var owner: BrowserPageScroll?
        init(_ owner: BrowserPageScroll) { self.owner = owner }
        @objc func tick(_ l: CADisplayLink) {
            guard let owner else { return l.invalidate() }
            owner.tick(l)
        }
    }
}

/// The streamed page's picture, moved by `BrowserPageScroll` without going
/// through SwiftUI: a layer whose contents and position are set directly,
/// many times a second.
final class BrowserFrameCanvas: UIView {
    private let imageLayer = CALayer()
    private var frameSize: CGSize = .zero
    private var offset: CGFloat = 0
    /// What shows where the page has not been painted yet (above and below
    /// the frame while it is moved): the frame's own top and bottom colour.
    private var topColor: UIColor = .clear
    private var bottomColor: UIColor = .clear

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        clipsToBounds = true
        imageLayer.contentsGravity = .resize
        imageLayer.actions = ["contents": NSNull(), "position": NSNull(), "bounds": NSNull(), "transform": NSNull()]
        layer.addSublayer(imageLayer)
    }

    required init?(coder: NSCoder) { fatalError() }

    func show(_ image: UIImage?, size: CGSize, edges: (top: UIColor, bottom: UIColor)?) {
        imageLayer.contents = image?.cgImage
        frameSize = size
        if let edges {
            topColor = edges.top
            bottomColor = edges.bottom
        }
        place()
    }

    func move(to offset: CGFloat) {
        guard offset != self.offset else { return }
        self.offset = offset
        place()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        place()
    }

    private func place() {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        imageLayer.frame = bounds
        let k = frameSize.width > 0 ? bounds.width / frameSize.width : 1
        let dy = (offset * k).rounded(toScale: traitCollection.displayScale)
        imageLayer.transform = CATransform3DMakeTranslation(0, -dy, 0)
        backgroundColor = dy > 0 ? bottomColor : (dy < 0 ? topColor : .clear)
        CATransaction.commit()
    }
}

private extension CGFloat {
    func rounded(toScale s: CGFloat) -> CGFloat {
        guard s > 0 else { return rounded() }
        return (self * s).rounded() / s
    }
}

enum FrameEdges {
    /// The average colour of an image's top and bottom rows: the page's
    /// background where it runs past the frame. Off the main thread.
    nonisolated static func of(_ image: UIImage) -> (top: UIColor, bottom: UIColor)? {
        guard let cg = image.cgImage, cg.width > 0, cg.height > 2 else { return nil }
        func row(_ y: Int) -> UIColor? {
            guard let strip = cg.cropping(to: CGRect(x: 0, y: y, width: cg.width, height: 1)) else { return nil }
            var px = [UInt8](repeating: 0, count: 4)
            guard let ctx = CGContext(data: &px, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
                                      space: CGColorSpaceCreateDeviceRGB(),
                                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
            ctx.interpolationQuality = .medium
            ctx.draw(strip, in: CGRect(x: 0, y: 0, width: 1, height: 1))
            return UIColor(red: CGFloat(px[0]) / 255, green: CGFloat(px[1]) / 255, blue: CGFloat(px[2]) / 255, alpha: 1)
        }
        guard let top = row(1), let bottom = row(cg.height - 2) else { return nil }
        return (top, bottom)
    }
}
