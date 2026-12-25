// The block of a reply being written, drawn by us: a layer for each line,
// drawn once when the reveal reaches it. A frame of the reveal then moves
// the gradient over the one or two lines still coming up, and nothing is
// parsed, measured or drawn again (ProseLayout, ProseFlow).

import SwiftUI
import UIKit

final class ProseUIView: UIView {
    private(set) var layout: ProseLayout?
    private var ink = ProseInk()
    private var lines: [LineLayer?] = []
    private var marks: [MarkLayer?] = []
    private var bars: [CALayer?] = []
    var open: (URL) -> Void = { _ in }

    override init(frame: CGRect) {
        super.init(frame: frame)
        isOpaque = false
        isAccessibilityElement = true
        accessibilityTraits = .staticText
        let tap = UITapGestureRecognizer(target: self, action: #selector(tapped))
        tap.delegate = self
        addGestureRecognizer(tap)
        registerForTraitChanges([UITraitUserInterfaceStyle.self, UITraitAccessibilityContrast.self, UITraitDisplayScale.self]) { (view: Self, _) in
            view.recolour()
        }
    }

    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    /// Moves to `layout`, keeping every line that is the same.
    func show(_ new: ProseLayout, _ ink: ProseInk) {
        guard new !== layout else { return reveal(ink) }
        let old = layout?.lines ?? []
        layout = new
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        for i in new.lines.count..<max(new.lines.count, lines.count) { lines[i]?.removeFromSuperlayer() }
        lines = (0..<new.lines.count).map { i in
            guard i < lines.count, let l = lines[i] else { return nil }
            let a = old[i], b = new.lines[i]
            l.line = b
            l.place()
            if a.box.size != b.box.size || !a.text.isEqual(to: b.text) { l.setNeedsDisplay() }
            return l
        }
        (marks + bars).forEach { $0?.removeFromSuperlayer() }
        marks = Array(repeating: nil, count: new.marks.count)
        bars = Array(repeating: nil, count: new.bars.count)
        accessibilityLabel = new.doc.sites.isEmpty ? new.doc.string : new.doc.string.replacingOccurrences(of: "\u{FFFC}", with: "")
        apply(ink)
        CATransaction.commit()
    }

    func reveal(_ ink: ProseInk) {
        guard ink != self.ink else { return }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        apply(ink)
        CATransaction.commit()
    }

    /// The icon of `site` is here: only the lines with it are drawn again.
    func came(_ site: String) {
        for l in lines { if let l, l.has(site) { l.setNeedsDisplay() } }
    }

    private func apply(_ ink: ProseInk) {
        self.ink = ink
        guard let layout else { return }
        let scale = traitCollection.displayScale
        for (i, line) in layout.lines.enumerated() {
            // Lines after the front are not there yet; they come in order.
            guard Double(line.start) < ink.front else {
                guard lines[i] != nil else { continue }
                lines[i]?.isHidden = true
                continue
            }
            let l = lines[i] ?? {
                let l = LineLayer()
                l.line = line
                l.contentsScale = scale
                l.traits = traitCollection
                l.place()
                l.setNeedsDisplay()
                layer.addSublayer(l)
                lines[i] = l
                return l
            }()
            l.isHidden = false
            l.fade(ink)
        }
        for (i, m) in layout.marks.enumerated() where Double(m.unit) < ink.front {
            let l = marks[i] ?? {
                let l = MarkLayer()
                l.mark = m
                l.metrics = layout.metrics
                l.contentsScale = scale
                l.traits = traitCollection
                l.place()
                l.setNeedsDisplay()
                layer.addSublayer(l)
                marks[i] = l
                return l
            }()
            l.opacity = Float(ink.alpha(Double(m.unit)))
        }
        let height = layout.height(at: ink.front)
        for (i, b) in layout.bars.enumerated() where Double(b.from) < ink.front {
            let l = bars[i] ?? {
                let l = CALayer()
                l.backgroundColor = UIColor(Theme.Text.primary.opacity(0.22)).resolvedColor(with: traitCollection).cgColor
                layer.addSublayer(l)
                bars[i] = l
                return l
            }()
            let to = layout.doc.quotes[i].last + 1 < layout.doc.leaves.count
                ? min(height, layout.height(at: Double(layout.doc.leaves[layout.doc.quotes[i].last + 1].start))) : height
            l.frame = CGRect(x: b.x, y: b.top, width: 2, height: max(0, to - b.top))
        }
    }

    private func recolour() {
        for l in lines { l?.traits = traitCollection; l?.contentsScale = traitCollection.displayScale; l?.setNeedsDisplay() }
        for l in marks { l?.traits = traitCollection; l?.contentsScale = traitCollection.displayScale; l?.setNeedsDisplay() }
        for l in bars { l?.backgroundColor = UIColor(Theme.Text.primary.opacity(0.22)).resolvedColor(with: traitCollection).cgColor }
    }

    @objc private func tapped(_ g: UITapGestureRecognizer) {
        if let url = layout?.link(at: g.location(in: self)) { open(url) }
    }
}

extension ProseUIView: UIGestureRecognizerDelegate {
    /// Only a touch on a link is ours: the rest is the row's.
    override func gestureRecognizerShouldBegin(_ g: UIGestureRecognizer) -> Bool {
        layout?.link(at: g.location(in: self)) != nil
    }
}

/// A line, drawn with room around it for what reaches past its box: an
/// italic's last letter, stacked accents.
private final class LineLayer: CALayer {
    static let room: CGFloat = 6
    var line: ProseLayout.Line?
    var traits = UITraitCollection.current
    private var gradient: CAGradientLayer?
    /// Where the line's box starts in the layer.
    private var at = CGPoint(x: room, y: room)

    func place() {
        guard let line else { return }
        // The layer stands on whole pixels, or it is resampled and blurs; what
        // is left of a pixel goes into the drawing.
        let s = contentsScale, x = (line.box.minX * s).rounded(.down) / s
        let top = line.baseline - line.fragment.glyphOrigin.y, y = (top * s).rounded(.down) / s
        let was = at
        at = CGPoint(x: Self.room + line.box.minX - x, y: Self.room + top - y)
        if abs(was.x - at.x) > 0.001 || abs(was.y - at.y) > 0.001 { setNeedsDisplay() }
        frame = CGRect(x: x - Self.room, y: y - Self.room,
                       width: (line.box.width + 2 * Self.room + 1).rounded(.up), height: (line.box.height + 2 * Self.room + 1).rounded(.up))
    }

    override func action(forKey event: String) -> (any CAAction)? { NSNull() }

    override func draw(in context: CGContext) {
        // Our layers are drawn on the main thread, as any view's.
        nonisolated(unsafe) let ctx = context, me = self
        MainActor.assumeIsolated { me.paint(ctx) }
    }

    @MainActor func has(_ site: String) -> Bool {
        guard let text = line?.text else { return false }
        var found = false
        text.enumerateAttribute(ProseLook.site, in: NSRange(location: 0, length: text.length)) { value, _, stop in
            if value as? String == site { found = true; stop.pointee = true }
        }
        return found
    }

    @MainActor private func paint(_ ctx: CGContext) {
        guard let line else { return }
        traits.performAsCurrent {
            UIGraphicsPushContext(ctx)
            defer { UIGraphicsPopContext() }
            let f = line.fragment
            f.attributedString.enumerateAttribute(ProseLook.fill, in: f.characterRange) { value, range, _ in
                guard let colour = value as? UIColor, let font = f.attributedString.attribute(.font, at: range.location, effectiveRange: nil) as? UIFont else { return }
                let a = f.locationForCharacter(at: range.location).x, b = f.locationForCharacter(at: NSMaxRange(range)).x
                let base = at.y + f.glyphOrigin.y
                ctx.setFillColor(colour.cgColor)
                // Out to whole pixels, as Text fills it.
                let s = contentsScale, r = CGRect(x: (at.x + min(a, b)) * s, y: (base - font.ascender) * s, width: abs(b - a) * s, height: (font.ascender - font.descender) * s)
                    .insetBy(dx: 0.01, dy: 0.01).integral
                ctx.fill(CGRect(x: r.minX / s, y: r.minY / s, width: r.width / s, height: r.height / s))
            }
            f.draw(at: at, in: ctx)
            // On the baseline, as Text stands a picture.
            f.attributedString.enumerateAttribute(ProseLook.site, in: f.characterRange) { value, range, _ in
                guard let site = value as? String, let icon = Favicons.shared.cached(site) else { return }
                for i in range.location..<NSMaxRange(range) {
                    icon.draw(at: CGPoint(x: at.x + f.locationForCharacter(at: i).x, y: at.y + f.glyphOrigin.y - icon.size.height))
                }
            }
        }
    }

    /// The gradient over the characters still coming up; none once the line
    /// is whole.
    func fade(_ ink: ProseInk) {
        guard let line else { return }
        let start = Double(line.start), end = Double(line.end)
        let from = max(start, ink.front - ProseInk.tail, ink.solid)
        // Whole: its last character is.
        if ink.whole || from >= end || ink.alpha(end - 0.001) >= 0.999 {
            if gradient != nil { mask = nil; gradient = nil }
            opacity = 1
            return
        }
        let to = min(end, ink.front)
        var stops: [(x: CGFloat, a: Double)] = []
        if from > start, ink.solid >= from { stops.append((line.x(from), 1)) }
        let n = max(1, min(8, Int((to - from).rounded(.up))))
        for k in 0...n {
            let u = from + (to - from) * Double(k) / Double(n)
            // Just inside, so the ends of a step read the side they are on.
            stops.append((line.x(u), ink.alpha(min(u, to - 0.0001))))
        }
        if to < end { stops.append((line.x(to), 0)) }
        let rising = zip(stops, stops.dropFirst()).allSatisfy { $0.x <= $1.x + 0.01 }
        let falling = zip(stops, stops.dropFirst()).allSatisfy { $0.x >= $1.x - 0.01 }
        guard rising || falling else {
            // Both directions on one line: no single sweep covers it.
            mask = nil
            gradient = nil
            opacity = Float(ink.alpha((from + to) / 2))
            return
        }
        if falling, !rising { stops.reverse() }
        opacity = 1
        let g = gradient ?? {
            let g = StillGradient()
            g.startPoint = CGPoint(x: 0, y: 0.5)
            g.endPoint = CGPoint(x: 1, y: 0.5)
            gradient = g
            mask = g
            return g
        }()
        g.frame = bounds
        g.colors = stops.map { CGColor(gray: 0, alpha: $0.a) }
        g.locations = stops.map { NSNumber(value: Double((Self.room + $0.x) / bounds.width)) }
    }
}

private final class StillGradient: CAGradientLayer {
    override func action(forKey event: String) -> (any CAAction)? { NSNull() }
}

/// A list's bullet or number.
private final class MarkLayer: CALayer {
    var mark: ProseLayout.Mark?
    var metrics: ProseMetrics?
    var traits = UITraitCollection.current

    override func action(forKey event: String) -> (any CAAction)? { NSNull() }

    func place() {
        guard let mark, let metrics else { return }
        switch mark.kind {
        case .bullet:
            let s = contentsScale
            frame = CGRect(x: (mark.box.minX * s).rounded() / s - 2, y: (mark.box.minY * s).rounded() / s - 2,
                           width: mark.box.width + 4, height: mark.box.height + 4)
        case .number: frame = CGRect(x: mark.box.minX - 2, y: mark.box.minY - 2, width: mark.box.width + 4, height: (metrics.size * 1.6 + 4).rounded(.up))
        }
    }

    override func draw(in context: CGContext) {
        // Our layers are drawn on the main thread, as any view's.
        nonisolated(unsafe) let ctx = context, me = self
        MainActor.assumeIsolated { me.paint(ctx) }
    }

    @MainActor private func paint(_ ctx: CGContext) {
        guard let mark, let metrics else { return }
        traits.performAsCurrent {
            UIGraphicsPushContext(ctx)
            defer { UIGraphicsPopContext() }
            let colour = mark.dim ? UIColor.secondaryLabel : UIColor.label
            switch mark.kind {
            case .bullet(let level):
                let name = level <= 1 ? "circle.fill" : level == 2 ? "circle" : "square.fill"
                let c = UIImage.SymbolConfiguration(pointSize: round(metrics.size / 3))
                guard let image = UIImage(systemName: name, withConfiguration: c)?.withTintColor(colour, renderingMode: .alwaysOriginal) else { return }
                let box = CGRect(x: 2, y: 2, width: mark.box.width, height: mark.box.height)
                image.draw(at: CGPoint(x: box.maxX - image.size.width, y: box.midY - image.size.height / 2))
            case .number(let n):
                let font = ProseMetrics.digits(metrics.size), s = contentsScale
                let text = NSAttributedString(string: "\(n).", attributes: [.font: font, .foregroundColor: colour])
                text.draw(at: CGPoint(x: 2 + mark.box.width - metrics.width(ofNumber: n), y: ((2 + font.ascender) * s).rounded() / s - font.ascender))
            }
        }
    }
}
