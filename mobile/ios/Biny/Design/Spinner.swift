import SwiftUI

/// The system's spoked activity indicator, quicker and in the text's colour.
/// A UIKit view (`FrameLoop`), so never under a layer effect, which can't
/// draw one: a ProgressView under the send ripple showed as a yellow "no
/// entry" sign (the user: "这个好诡异啊，这到底是什么东西？"). The ripple is on
/// the lines of text alone (`sendRippleLeaf`).
struct Spinner: View {
    enum Size { case mini, small }

    var size: Size = .mini
    var tint: Color? = nil

    /// One turn; a quick one makes waiting feel shorter.
    static let period = 0.8
    private static let spokes = 8

    var body: some View {
        FrameLoop(clip: Self.clip(size == .mini ? 13 : 17))
            .foregroundStyle(tint.map(AnyShapeStyle.init) ?? AnyShapeStyle(.secondary))
            .accessibilityElement()
            .accessibilityLabel(Text("Loading…"))
            .accessibilityAddTraits(.updatesFrequently)
    }

    /// A turn, one frame a spoke.
    private static func clip(_ side: CGFloat) -> FrameLoop.Clip {
        .init(name: "spinner", side: side, count: spokes, period: period) { cg, head in
            let w = side * 0.1, h = side * 0.29
            let spoke = CGPath(roundedRect: CGRect(x: -w / 2, y: -side * 0.355 - h / 2, width: w, height: h),
                               cornerWidth: w / 2, cornerHeight: w / 2, transform: nil)
            for i in 0..<spokes {
                cg.saveGState()
                cg.translateBy(x: side / 2, y: side / 2)
                cg.rotate(by: CGFloat(i) * 2 * .pi / CGFloat(spokes))
                cg.setFillColor(gray: 0, alpha: max(0.25, 1 - Double((head - i + spokes) % spokes) * 0.12))
                cg.addPath(spoke)
                cg.fillPath()
                cg.restoreGState()
            }
        }
    }
}

/// A system spinner standing where a symbol of the row's font would, for rows
/// set on the text's baseline. A bare ProgressView gives its top edge as its
/// baseline, so in such a row it hung below the words and made the row taller
/// (the user: "图标和右边的文字没有水平对齐"). A hidden circle holds the place;
/// the spinner turns at its centre.
struct SpinnerMark: View {
    var body: some View {
        Image(systemName: "circle")
            .hidden()
            .overlay { ProgressView().controlSize(.mini) }
    }
}
