// ProseDoc laid out: every line of it, where it stands, and how much of
// each is to be seen for a reveal that stopped between two characters.
// TextKit 2 breaks lines and spaces them as SwiftUI's Text does (it is the
// same engine), which TextKit 1 and Core Text do not.

import UIKit

/// How far a block has been written, in UTF-16 units of its text, and how
/// its newest characters fade in behind that front: the oldest of the tail
/// is whole, the newest barely there. Text once whole never dims again.
struct ProseInk: Equatable {
    static let tail = 25.0
    /// How long the tail takes to come up once nothing follows it.
    static let settle = 0.3

    private(set) var front = 0.0
    /// Everything before this is whole, whatever the front says.
    private(set) var solid = 0.0
    /// The tail coming up on its own, up to a unit, `lift` of 0…1.
    private(set) var closing: Double?
    private(set) var lift = 0.0

    init(front: Double = 0) {
        self.front = front
        solid = front
    }

    var whole: Bool { solid >= front }

    mutating func move(to unit: Double) { front = max(front, unit) }

    /// The block's text changed under it: `unit` is where it stands now.
    mutating func place(_ unit: Double, whole: Bool = false) {
        front = unit
        solid = whole ? unit : min(solid, unit)
        if let c = closing, c > unit { closing = unit }
        if whole { closing = nil; lift = 0 }
    }

    /// Nothing follows for now: what is written comes up whole.
    mutating func close(_ dt: Double) {
        if closing == nil {
            guard !whole else { return }
            closing = front
            lift = 0
        }
        lift = min(1, lift + dt / Self.settle)
        guard lift >= 1, let c = closing else { return }
        solid = max(solid, c)
        closing = nil
        lift = 0
    }

    func alpha(_ unit: Double) -> Double {
        if unit < solid { return 1 }
        let d = min(1, max(0, (front - unit) / Self.tail))
        guard let closing, unit < closing else { return d * d }
        return max(d * d, lift)
    }
}

@MainActor
final class ProseLayout {
    struct Line {
        let fragment: NSTextLineFragment
        /// The units on it, and where its paragraph's text starts.
        let start: Int
        let end: Int
        let base: Int
        /// Its typographic box in the block, and the block's height once it
        /// shows.
        let box: CGRect
        let bottom: CGFloat
        /// Where its letters stand, on a whole pixel.
        let baseline: CGFloat
        /// What is drawn, to tell a line that did not change.
        let text: NSAttributedString

        /// Where unit `u` stands on the line, between two characters too.
        func x(_ u: Double) -> CGFloat {
            let u = min(max(u, Double(start)), Double(end)), low = Int(u)
            let a = fragment.locationForCharacter(at: low - base).x
            guard Double(low) < u else { return a }
            return a + (fragment.locationForCharacter(at: low + 1 - base).x - a) * (u - Double(low))
        }
    }

    struct Mark {
        let kind: ProseDoc.Marker
        /// Its box: a number's is drawn from its top right corner.
        let box: CGRect
        let unit: Int
        let dim: Bool
    }

    struct Bar { let x: CGFloat; let top: CGFloat; let from: Int }

    let doc: ProseDoc
    let width: CGFloat
    let metrics: ProseMetrics
    private(set) var lines: [Line] = []
    private(set) var marks: [Mark] = []
    private(set) var bars: [Bar] = []
    private var leaves: [Leaf] = []

    /// A paragraph on its own, kept while its text and width stay.
    private struct Leaf {
        let text: NSAttributedString
        let width: CGFloat
        let height: CGFloat
        let lines: [(fragment: NSTextLineFragment, base: Int, range: NSRange, box: CGRect, baseline: CGFloat, text: NSAttributedString)]
        /// TextKit's fragments hold their manager weakly.
        let manager: NSTextLayoutManager
        let content: NSTextContentStorage
    }

    /// `last`: the layout it follows, whose paragraphs that did not change
    /// are not laid out again.
    init(_ doc: ProseDoc, width: CGFloat, metrics: ProseMetrics, scale: CGFloat, last: ProseLayout? = nil) {
        self.doc = doc
        self.width = width
        self.metrics = metrics
        var y: CGFloat = 0
        for (i, l) in doc.leaves.enumerated() {
            let w = max(1, width - l.inset)
            let leaf: Leaf
            if let old = last?.leaves, i < old.count, old[i].width == w, old[i].text.isEqual(to: l.text) {
                leaf = old[i]
            } else {
                leaf = Self.lay(l.text, width: w, scale: scale)
            }
            leaves.append(leaf)
            y += l.gap
            for q in doc.quotes where q.first == i { bars.append(Bar(x: q.x, top: y, from: l.start)) }
            y += l.pad
            for m in l.marks {
                let box: CGRect = switch m.kind {
                case .bullet: metrics.bullet.offsetBy(dx: m.x + m.width - metrics.column, dy: y)
                case .number: CGRect(x: m.x, y: y + metrics.numberTop, width: m.width, height: 0)
                }
                marks.append(Mark(kind: m.kind, box: box, unit: l.start, dim: doc.quotes.contains { $0.first <= i && $0.last >= i }))
            }
            for (k, line) in leaf.lines.enumerated() {
                let bottom = k == leaf.lines.count - 1 ? y + leaf.height : y + (line.box.maxY * scale).rounded(.up) / scale
                lines.append(Line(fragment: line.fragment, start: l.start + line.base + line.range.location,
                                  end: l.start + line.base + NSMaxRange(line.range), base: l.start + line.base,
                                  box: line.box.offsetBy(dx: l.inset, dy: y), bottom: bottom, baseline: y + line.baseline, text: line.text))
            }
            y += leaf.height
        }
    }

    private static func lay(_ text: NSAttributedString, width: CGFloat, scale: CGFloat) -> Leaf {
        let content = NSTextContentStorage(), manager = NSTextLayoutManager()
        let container = NSTextContainer(size: CGSize(width: width, height: 0))
        container.lineFragmentPadding = 0
        content.addTextLayoutManager(manager)
        manager.textContainer = container
        content.attributedString = text
        manager.ensureLayout(for: manager.documentRange)
        var lines: [(fragment: NSTextLineFragment, base: Int, range: NSRange, box: CGRect, baseline: CGFloat, text: NSAttributedString)] = []
        var first: CGFloat?
        var height: CGFloat = 0
        manager.enumerateTextLayoutFragments(from: nil, options: []) { f in
            let base = content.offset(from: content.documentRange.location, to: f.rangeInElement.location)
            for l in f.textLineFragments {
                let box = l.typographicBounds.offsetBy(dx: f.layoutFragmentFrame.minX, dy: f.layoutFragmentFrame.minY)
                // As Text does: the first baseline on the nearest pixel, the
                // others down from it, rounded up.
                let b = (box.minY + l.glyphOrigin.y) * scale, b0 = first ?? b
                first = b0
                let baseline = (b0.rounded() + (b - b0 - 0.001).rounded(.up)) / scale
                lines.append((l, base, l.characterRange, box, baseline, l.attributedString.attributedSubstring(from: l.characterRange)))
                height = box.maxY
            }
            return true
        }
        return Leaf(text: text, width: width, height: (height * scale).rounded(.up) / scale, lines: lines, manager: manager, content: content)
    }

    var height: CGFloat { lines.last?.bottom ?? 0 }

    /// The block's height when it is written up to `front`: to the bottom of
    /// the line it stands on.
    func height(at front: Double) -> CGFloat {
        guard front > 0 else { return 0 }
        return (lines.last { Double($0.start) < front } ?? lines.first)?.bottom ?? 0
    }

    /// The link under a point.
    func link(at p: CGPoint) -> URL? {
        guard doc.links, let line = lines.first(where: { $0.box.insetBy(dx: 0, dy: -2).contains(p) }) else { return nil }
        let i = line.fragment.characterIndex(for: CGPoint(x: p.x - line.box.minX, y: p.y - line.box.minY))
        guard i >= 0, i < line.fragment.attributedString.length else { return nil }
        return line.fragment.attributedString.attribute(ProseLook.link, at: i, effectiveRange: nil) as? URL
    }
}
