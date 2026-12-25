import SwiftUI
import UIKit

/// One line of text that, when it doesn't fit, runs from right to left
/// round and round, a pause at the start of each lap (Discord: Alex).
/// Constant motion: linear. With Reduce Motion it stays still and ends in
/// an ellipsis.
///
/// The running line is drawn and moved by Core Animation (`MarqueeRun`), not
/// a SwiftUI `repeatForever`. That one re-rendered the title bar 60–120 times
/// a second for as long as a chat with a long title was open (postmortem
/// 331), and, started from `onAppear`, it took the run's place in the bar
/// into the endless animation along with its offset: the plain line was
/// hidden for the run, the run was off where the capsule clips, and the
/// capsule stood empty — glass and no title.
struct MarqueeText: View {
    let text: String
    let style: Font.TextStyle
    var weight: UIFont.Weight = .semibold
    var color: Color = Theme.Text.primary
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.legibilityWeight) private var legibility
    @State private var textWidth: CGFloat = 0
    @State private var boxWidth: CGFloat = 0

    /// Between the end of the text and its next lap.
    static let gap: CGFloat = 36
    /// Points a second: slow enough to read.
    static let speed: CGFloat = 32
    static let pause: Double = 1.6
    /// The soft ends while it runs, so the words come and go.
    static let fade: CGFloat = 8

    private var runs: Bool { !reduceMotion && boxWidth > 0 && textWidth > boxWidth + 0.5 }

    /// One font for the still line and the running one, so the swap between
    /// them never shifts a glyph.
    private var uiFont: UIFont {
        Self.font(style, weight: legibility == .bold ? .bold : weight, size: typeSize)
    }

    var body: some View {
        let font = uiFont
        // Sized as the plain line: as wide as the text, or the room there is.
        Text(text)
            .font(Font(font))
            .foregroundStyle(color)
            .lineLimit(1)
            .opacity(runs ? 0 : 1)
            .overlay {
                if runs { MarqueeRun(text: text, font: font, color: color) }
            }
            .clipped()
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { boxWidth = $0 }
            .background {
                Text(text)
                    .font(Font(font))
                    .fixedSize()
                    .hidden()
                    .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { textWidth = $0 }
            }
            .accessibilityElement()
            .accessibilityLabel(text)
    }

    static func font(_ style: Font.TextStyle, weight: UIFont.Weight, size: DynamicTypeSize) -> UIFont {
        let traits = UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(size))
        let base = UIFontDescriptor.preferredFontDescriptor(withTextStyle: style.uiKit, compatibleWith: traits)
        let weighted = base.addingAttributes([.traits: [UIFontDescriptor.TraitKey.weight: weight]])
        return UIFont(descriptor: weighted, size: 0)
    }
}

private extension Font.TextStyle {
    var uiKit: UIFont.TextStyle {
        switch self {
        case .largeTitle: .largeTitle
        case .title: .title1
        case .title2: .title2
        case .title3: .title3
        case .headline: .headline
        case .subheadline: .subheadline
        case .callout: .callout
        case .footnote: .footnote
        case .caption: .caption1
        case .caption2: .caption2
        default: .body
        }
    }
}

/// The running line: the text twice, a gap between, moved left by one lap
/// and back, over and over, on the render server.
private struct MarqueeRun: UIViewRepresentable {
    let text: String
    let font: UIFont
    let color: Color

    func makeUIView(context: Context) -> RunView { RunView() }

    func updateUIView(_ view: RunView, context: Context) {
        view.set(text: text, font: font, color: UIColor(Color(color.resolve(in: context.environment))))
    }

    /// Exactly the still line's box, which it stands in for.
    func sizeThatFits(_ proposal: ProposedViewSize, uiView: RunView, context: Context) -> CGSize? {
        CGSize(width: proposal.width ?? 0, height: proposal.height ?? 0)
    }
}

final class RunView: UIView {
    private let strip = UIView()
    private let first = UILabel()
    private let second = UILabel()
    private let fade = CAGradientLayer()
    private(set) var lap: CGFloat = 0
    static let key = "marquee"

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        clipsToBounds = true
        for label in [first, second] {
            label.numberOfLines = 1
            label.lineBreakMode = .byClipping
            strip.addSubview(label)
        }
        addSubview(strip)
        fade.startPoint = CGPoint(x: 0, y: 0.5)
        fade.endPoint = CGPoint(x: 1, y: 0.5)
        fade.colors = [UIColor.clear.cgColor, UIColor.black.cgColor, UIColor.black.cgColor, UIColor.clear.cgColor]
        layer.mask = fade
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    func set(text: String, font: UIFont, color: UIColor) {
        for label in [first, second] {
            if label.text != text { label.text = text }
            if label.font != font { label.font = font }
            if label.textColor != color { label.textColor = color }
        }
        setNeedsLayout()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let fit = first.sizeThatFits(CGSize(width: CGFloat.greatestFiniteMagnitude, height: .greatestFiniteMagnitude))
        let w = ceil(fit.width), h = ceil(fit.height)
        let y = ((bounds.height - h) / 2).rounded()
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        first.frame = CGRect(x: 0, y: y, width: w, height: h)
        second.frame = CGRect(x: w + MarqueeText.gap, y: y, width: w, height: h)
        // Set through bounds and position, never frame: a frame read back
        // through the running transform would be off by however far it ran.
        strip.bounds = CGRect(x: 0, y: 0, width: w * 2 + MarqueeText.gap, height: bounds.height)
        strip.layer.anchorPoint = .zero
        strip.layer.position = .zero
        fade.frame = bounds
        let edge = bounds.width > 0 ? min(0.5, MarqueeText.fade / bounds.width) : 0
        fade.locations = [0, NSNumber(value: Double(edge)), NSNumber(value: Double(1 - edge)), 1]
        CATransaction.commit()
        let newLap = w + MarqueeText.gap
        if abs(newLap - lap) > 0.5 || strip.layer.animation(forKey: Self.key) == nil {
            lap = newLap
            sync()
        }
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        sync()
    }

    private func sync() {
        strip.layer.removeAnimation(forKey: Self.key)
        guard window != nil, lap > MarqueeText.gap else { return }
        let run = Double(lap / MarqueeText.speed)
        let total = MarqueeText.pause + run
        let a = CAKeyframeAnimation(keyPath: "transform.translation.x")
        a.values = [0, 0, -lap]
        a.keyTimes = [0, NSNumber(value: MarqueeText.pause / total), 1]
        a.calculationMode = .linear
        a.duration = total
        // Kept when the app goes to the background, or the line would stand
        // still at its start on the way back.
        a.endless(.ambientMove)
        strip.layer.add(a, forKey: Self.key)
    }

    #if DEBUG
    var isRunning: Bool { strip.layer.animation(forKey: Self.key) != nil }
    var stripFrame: CGRect { strip.frame }
    var labelText: String? { first.text }
    #endif
}
