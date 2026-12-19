import UIKit

/// 人物分层，与桌面端共用 src/desktop/renderer/src/assets/mascot 里的同一份文件。坐标都是原稿像素。
struct MascotArt {
    struct Eye {
        /// 睫毛按列切开：每列眼皮线以上一条、以下一条睫毛尖。眼皮线的位置不随姿势变，所以只切一次。
        struct Lash {
            let x: CGFloat
            let upper: CGImage
            let tip: CGImage?
            let cut: CGFloat
        }
        let left: Bool
        let box: CGRect
        let iris: CGPoint
        let white: CGImage
        let irisImage: CGImage
        let hairTip: CGImage
        let lashes: [Lash]

        /// 睁开时上眼皮的弧线。
        func lidTop(_ x: CGFloat) -> CGFloat { 594 + 24 * pow((x - middle) / 92, 2) }
        var middle: CGFloat { box.midX + (left ? -4 : 4) }
    }

    /// 抹掉眼、眉、嘴的立绘。
    let base: CGImage
    /// R 深度，G 跟着头动的程度，B 发梢摆动的程度。
    let depth: CGImage
    let eyes: [Eye]

    private struct Rig: Decodable {
        struct Eye: Decodable { let box: [CGFloat]; let low: [CGFloat]; let iris: [CGFloat] }
        let eyes: [String: Eye]
    }

    static let lashStep = 4

    static func load() throws -> MascotArt {
        func file(_ name: String, _ type: String) throws -> Data {
            guard let url = Bundle.main.url(forResource: name, withExtension: type, subdirectory: "mascot") else { throw CocoaError(.fileNoSuchFile) }
            return try Data(contentsOf: url)
        }
        func image(_ name: String, _ type: String = "png") throws -> CGImage {
            guard let image = UIImage(data: try file(name, type))?.cgImage else { throw CocoaError(.fileReadCorruptFile) }
            return image
        }
        let rig = try JSONDecoder().decode(Rig.self, from: file("rig", "json"))
        let eyes = try ["left", "right"].map { side -> Eye in
            guard let layout = rig.eyes[side], layout.box.count == 4, layout.iris.count >= 2 else { throw CocoaError(.fileReadCorruptFile) }
            let box = CGRect(x: layout.box[0], y: layout.box[1], width: layout.box[2], height: layout.box[3])
            let plain = Eye(left: side == "left", box: box, iris: CGPoint(x: layout.iris[0], y: layout.iris[1]),
                            white: try flipped(image("white-\(side)")), irisImage: try flipped(image("iris-\(side)")), hairTip: try flipped(image("tip-\(side)")), lashes: [])
            let lash = try flipped(image("lash-\(side)"))
            let lashes = stride(from: 0, to: Int(box.width), by: lashStep).compactMap { column -> Eye.Lash? in
                guard column < layout.low.count, layout.low[column] > 0 else { return nil }
                let low = layout.low[column] - box.minY
                let cut = min((plain.lidTop(box.minX + CGFloat(column)) + 5 - box.minY).rounded(), box.height)
                // 图已经上下翻过，行号从下往上数。
                func strip(_ top: CGFloat, _ bottom: CGFloat) -> CGImage? {
                    lash.cropping(to: CGRect(x: CGFloat(column), y: box.height - bottom, width: min(CGFloat(lashStep + 1), box.width - CGFloat(column)), height: bottom - top))
                }
                guard let upper = strip(0, cut) else { return nil }
                return Eye.Lash(x: box.minX + CGFloat(column), upper: upper, tip: low > cut ? strip(cut, low) : nil, cut: cut)
            }
            return Eye(left: plain.left, box: box, iris: plain.iris, white: plain.white, irisImage: plain.irisImage, hairTip: plain.hairTip, lashes: lashes)
        }
        return MascotArt(base: try image("base", "webp"), depth: try image("depth"), eyes: eyes)
    }

    /// CoreGraphics 在 y 向下的画布里画图会上下颠倒；先翻好，画的时候就不用每次变换。
    private static func flipped(_ image: CGImage) throws -> CGImage {
        guard let context = MascotBitmap.context(width: image.width, height: image.height) else { throw CocoaError(.fileReadCorruptFile) }
        context.translateBy(x: 0, y: CGFloat(image.height))
        context.scaleBy(x: 1, y: -1)
        context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
        guard let result = context.makeImage() else { throw CocoaError(.fileReadCorruptFile) }
        return result
    }
}

enum MascotBitmap {
    static let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()

    /// 预乘 BGRA，和 Metal 的 bgra8Unorm 贴图同一种排列。
    static func context(width: Int, height: Int) -> CGContext? {
        CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4, space: colorSpace,
                  bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)
    }
}

extension CGContext {
    func fill(_ path: CGPath, _ color: CGColor) {
        addPath(path)
        setFillColor(color)
        fillPath()
    }

    func stroke(_ path: CGPath, _ width: CGFloat, _ color: CGColor) {
        addPath(path)
        setStrokeColor(color)
        setLineWidth(width)
        setLineCap(.round)
        setLineJoin(.round)
        strokePath()
    }

    /// 从上到下的渐变填色。
    func fill(_ path: CGPath, from top: CGFloat, _ first: CGColor, to bottom: CGFloat, _ last: CGColor) {
        guard let gradient = CGGradient(colorsSpace: MascotBitmap.colorSpace, colors: [first, last] as CFArray, locations: nil) else { return }
        isolated {
            addPath(path)
            clip()
            drawLinearGradient(gradient, start: CGPoint(x: 0, y: top), end: CGPoint(x: 0, y: bottom), options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
        }
    }

    func isolated(_ draw: () -> Void) {
        saveGState()
        draw()
        restoreGState()
    }
}

extension CGColor {
    static func hex(_ value: UInt32, _ alpha: CGFloat = 1) -> CGColor {
        CGColor(srgbRed: CGFloat(value >> 16 & 0xff) / 255, green: CGFloat(value >> 8 & 0xff) / 255, blue: CGFloat(value & 0xff) / 255, alpha: alpha)
    }
}

extension CGPath {
    static func build(_ draw: (CGMutablePath) -> Void) -> CGPath {
        let path = CGMutablePath()
        draw(path)
        return path
    }

    static func rounded(_ x: CGFloat, _ y: CGFloat, _ width: CGFloat, _ height: CGFloat, _ radius: CGFloat) -> CGPath {
        let corner = min(radius, width / 2, height / 2)
        return CGPath(roundedRect: CGRect(x: x, y: y, width: width, height: height), cornerWidth: corner, cornerHeight: corner, transform: nil)
    }

    static func ellipse(_ x: CGFloat, _ y: CGFloat, _ radiusX: CGFloat, _ radiusY: CGFloat) -> CGPath {
        CGPath(ellipseIn: CGRect(x: x - radiusX, y: y - radiusY, width: radiusX * 2, height: radiusY * 2), transform: nil)
    }

    static func lines(_ segments: [[(CGFloat, CGFloat)]]) -> CGPath {
        build { path in for segment in segments { path.addLines(between: segment.map { CGPoint(x: $0.0, y: $0.1) }) } }
    }
}

extension CGMutablePath {
    func move(_ x: CGFloat, _ y: CGFloat) { move(to: CGPoint(x: x, y: y)) }
    func line(_ x: CGFloat, _ y: CGFloat) { addLine(to: CGPoint(x: x, y: y)) }
    func quad(_ controlX: CGFloat, _ controlY: CGFloat, _ x: CGFloat, _ y: CGFloat) {
        addQuadCurve(to: CGPoint(x: x, y: y), control: CGPoint(x: controlX, y: controlY))
    }
    func curve(_ x1: CGFloat, _ y1: CGFloat, _ x2: CGFloat, _ y2: CGFloat, _ x: CGFloat, _ y: CGFloat) {
        addCurve(to: CGPoint(x: x, y: y), control1: CGPoint(x: x1, y: y1), control2: CGPoint(x: x2, y: y2))
    }
}
