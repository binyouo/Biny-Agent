#if DEBUG
import SwiftUI
import UIKit

/// Annotate & Edit with no pairing (BINY_DEV_SCREEN=annotate): a drawn
/// test card with fine print in it, the thing one zooms in to mark, for
/// pinch and draw runs. BINY_DEV_ANNOTATE_SAMPLE=1 seeds marks as usual.
struct DevAnnotateSurface: View {
    @State private var sent = false

    private static let card: UIImage = {
        let size = CGSize(width: 1200, height: 1600)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        return UIGraphicsImageRenderer(size: size, format: format).image { ctx in
            UIColor(white: 0.93, alpha: 1).setFill()
            ctx.fill(CGRect(origin: .zero, size: size))
            let cg = ctx.cgContext
            cg.setStrokeColor(UIColor(white: 0.75, alpha: 1).cgColor)
            cg.setLineWidth(2)
            for x in stride(from: 0, through: size.width, by: 100) { cg.move(to: CGPoint(x: x, y: 0)); cg.addLine(to: CGPoint(x: x, y: size.height)) }
            for y in stride(from: 0, through: size.height, by: 100) { cg.move(to: CGPoint(x: 0, y: y)); cg.addLine(to: CGPoint(x: size.width, y: y)) }
            cg.strokePath()
            let colors: [UIColor] = [.systemTeal, .systemOrange, .systemIndigo, .systemPink]
            for (i, c) in colors.enumerated() {
                c.setFill()
                UIBezierPath(roundedRect: CGRect(x: 120 + CGFloat(i % 2) * 520, y: 160 + CGFloat(i / 2) * 640, width: 440, height: 520), cornerRadius: 40).fill()
            }
            let fine = NSAttributedString(string: "fine print 12 px: the spot to mark", attributes: [.font: UIFont.systemFont(ofSize: 12), .foregroundColor: UIColor.black])
            fine.draw(at: CGPoint(x: 540, y: 790))
        }
    }()

    var body: some View {
        ImageAnnotateView(image: Self.card, onCancel: {}, onApply: { _ in sent = true })
    }
}
#endif
