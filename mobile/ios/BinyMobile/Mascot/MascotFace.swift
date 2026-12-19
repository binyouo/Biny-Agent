import UIKit

/// 每帧重画的五官：眼、眉、嘴、腮红和眼泪，画进一张小图再作为贴图跟着头一起变形。对应桌面端的 mascot/face.ts。
final class MascotFace {
    /// 五官在原稿里的范围；头像只有几十点宽，半分辨率就够。
    static let area = CGRect(x: 330, y: 430, width: 600, height: 470)
    private static let scale: CGFloat = 0.5
    private static let centerX: CGFloat = 625

    let context: CGContext
    private let eye: CGContext
    private let art: MascotArt
    private var drawn: MascotPose?

    init?(_ art: MascotArt) {
        guard let box = art.eyes.first?.box,
              let context = MascotBitmap.context(width: Int(Self.area.width * Self.scale), height: Int(Self.area.height * Self.scale)),
              let eye = MascotBitmap.context(width: Int(box.width), height: Int(box.height)) else { return nil }
        self.art = art
        self.context = context
        self.eye = eye
        context.translateBy(x: 0, y: CGFloat(context.height))
        context.scaleBy(x: Self.scale, y: -Self.scale)
        context.translateBy(x: -Self.area.minX, y: -Self.area.minY)
        // 眼睛单独画好再整块贴回去，翻一次坐标让它和翻好的素材同向。
        eye.translateBy(x: 0, y: box.height)
        eye.scaleBy(x: 1, y: -1)
    }

    /// 返回五官是否变了；平静待着时大多数帧只有头在动，不用重画和重新上传。
    func draw(_ pose: MascotPose, time: Double) -> Bool {
        guard changed(pose) else { return false }
        drawn = pose
        context.clear(Self.area)
        if pose.blush > 0.02 { drawBlush(pose.blush) }
        for side in art.eyes {
            // wink 为正时右眼闭上，为负时在闭着的时候睁开一条缝
            drawEye(side, pose, side.left ? pose.open : pose.open * (1 - clamp(pose.wink, 0, 1)) - min(0, pose.wink))
        }
        if pose.tear > 0.05 { drawTears(pose.tear, time) }
        drawMouth(pose, time)
        drawBrow(left: true, pose)
        drawBrow(left: false, pose)
        return true
    }

    private func changed(_ pose: MascotPose) -> Bool {
        guard let drawn, pose.wave <= 0.01, drawn.wave <= 0.01, pose.tear <= 0.05, drawn.tear <= 0.05 else { return true }
        let paths: [KeyPath<MascotPose, Double>] = [\.open, \.wink, \.arc, \.gx, \.gy, \.iris, \.brow, \.tilt, \.smile, \.mouth, \.round, \.blush]
        return paths.contains { abs(pose[keyPath: $0] - drawn[keyPath: $0]) > 0.003 }
    }

    /// 左右脸共用一套坐标：右脸按中线镜像。
    private func mirror(_ left: Bool) -> (CGFloat) -> CGFloat {
        { Self.centerX + (left ? $0 - Self.centerX : Self.centerX - $0) }
    }

    private func drawEye(_ side: MascotArt.Eye, _ pose: MascotPose, _ openness: Double) {
        let box = side.box
        let open = CGFloat(clamp(openness, 0, 1.2))
        let shut = 1 - min(1, open)
        let wide = max(0, open - 1)
        func closedLine(_ x: CGFloat) -> CGFloat {
            let u = CGFloat(clamp(Double((x - side.middle) / 96), -1.1, 1.1))
            return pose.arc > 0 ? 664 - 44 * CGFloat(pose.arc) * (1 - u * u) : 636 + 18 * (1 - u * u)
        }
        func shift(_ x: CGFloat) -> CGFloat {
            (closedLine(x) - side.lidTop(x)) * shut - wide * 60 * (1 - pow((x - side.middle) / 110, 2))
        }
        if open > 0.06 {
            drawEyeball(side, pose, wide) { side.lidTop($0) + shift($0) }
            if let image = eye.makeImage() { context.draw(image, in: box) }
            drawLowerLashes(side, open)
        }
        let crease = CGFloat(clamp(Double((open - 0.12) / 0.5), 0, 1))
        if crease > 0.02 {
            let at = mirror(side.left)
            let drop = shut * 16
            context.stroke(.build { $0.move(at(420), 571 + drop); $0.curve(at(452), 560 + drop, at(512), 558 + drop, at(541), 580 + drop) }, 2.2, .hex(0x8d5a5e, crease * 0.62))
        }
        // 睫毛按列跟着眼皮走；眼皮线以下的部分是睫毛尖，合眼时压短
        for lash in side.lashes {
            let top = box.minY + shift(lash.x)
            context.draw(lash.upper, in: CGRect(x: lash.x, y: top, width: CGFloat(lash.upper.width), height: lash.cut))
            if let tip = lash.tip {
                context.draw(tip, in: CGRect(x: lash.x, y: top + lash.cut - 0.5, width: CGFloat(tip.width), height: CGFloat(tip.height) * max(0.02, min(1, open))))
            }
        }
        context.draw(side.hairTip, in: box)
    }

    private func drawEyeball(_ side: MascotArt.Eye, _ pose: MascotPose, _ wide: CGFloat, lid: (CGFloat) -> CGFloat) {
        let box = side.box
        let full = CGRect(origin: .zero, size: box.size)
        eye.saveGState()
        eye.clear(full)
        eye.draw(side.white, in: full)
        if wide > 0 { eye.draw(side.white, in: full.offsetBy(dx: 0, dy: -wide * 70)) }
        eye.setBlendMode(.sourceAtop)
        let x = side.iris.x - box.minX
        let y = side.iris.y - box.minY
        eye.saveGState()
        eye.translateBy(x: x + CGFloat(pose.gx) * 17, y: y + CGFloat(pose.gy) * (pose.gy < 0 ? 13 : 9))
        eye.scaleBy(x: CGFloat(pose.iris), y: CGFloat(pose.iris))
        eye.translateBy(x: -x, y: -y)
        eye.draw(side.irisImage, in: full)
        eye.fill(.ellipse(x - 10, y - 23, 8.4, 9), .hex(0xffffff))
        if pose.iris > 1.03 || pose.tear > 0.3 { eye.fill(.ellipse(x + 15, y + 14, 5, 5), .hex(0xffffff)) }
        eye.restoreGState()
        // 眼皮以上擦掉
        eye.setBlendMode(.destinationOut)
        eye.fill(.build { path in
            path.move(0, -40)
            for column in stride(from: CGFloat(0), through: box.width, by: 6) { path.line(column, lid(column + box.minX) - box.minY - 3) }
            path.line(box.width, -40)
        }, .hex(0))
        eye.restoreGState()
    }

    private func drawLowerLashes(_ side: MascotArt.Eye, _ open: CGFloat) {
        let x = side.iris.x
        let outward: CGFloat = side.left ? 1 : -1
        let color = CGColor.hex(0x7a5260, min(1, (open - 0.06) * 5) * 0.75)
        context.stroke(.build { $0.move(x - 42, 664); $0.quad(x, 668, x + 40, 663) }, 2.4, color)
        let corner = CGPath.build { path in
            for step in [CGFloat(0), 10] {
                path.move(x - outward * (54 + step), 660 - step * 0.6)
                path.line(x - outward * (59 + step), 664 - step * 0.6)
            }
        }
        context.stroke(corner, 3, color)
    }

    /// 笑的时候收成一道短弧，不是把直眉抬高。
    private func drawBrow(left: Bool, _ pose: MascotPose) {
        let at = mirror(left)
        let tilt = CGFloat(pose.tilt)
        let joy = tilt < -0.2 ? 0 : CGFloat(clamp(pose.smile, 0, 1))
        let lift = -CGFloat(pose.brow) * 20
        let inner = -tilt * (tilt > 0 ? 22 : 26) + joy * 6
        let outer = tilt * (tilt > 0 ? 9 : 12) + joy * 5
        let (innerX, innerY) = (528 - joy * 12, 509 + lift + inner)
        let (outerX, outerY) = (378 + joy * 22, 524 + lift + outer)
        let (middleX, middleY) = ((innerX + outerX) / 2 + 8, 500 + lift + (inner + outer) * 0.25 - joy * 21)
        let width = 4.2 + abs(tilt) * 2.4
        context.fill(.build { path in
            path.move(at(innerX), innerY - width * 0.45)
            path.quad(at(middleX), middleY - width, at(outerX), outerY)
            path.quad(at(middleX), middleY + width * 0.9, at(innerX), innerY + width * 0.75)
            path.closeSubpath()
        }, .hex(0x4e4056, 0.8))
    }

    private func drawMouth(_ pose: MascotPose, _ time: Double) {
        let (x, y): (CGFloat, CGFloat) = (624, 815)
        let open = CGFloat(clamp(pose.mouth, 0, 1))
        let smile = CGFloat(pose.smile)
        let half = (42 + max(0, smile) * 8 - max(0, -smile) * 8) * (1 - CGFloat(pose.round) * 0.52)
        let ink = CGColor.hex(0x5c2c34)
        guard open >= 0.05 else {
            let line = CGPath.lines([(0...20).map { step -> (CGFloat, CGFloat) in
                let u = CGFloat(step) / 10 - 1
                let curve = (1 - u * u) * smile * 17
                let tremble = CGFloat(pose.wave) * 4 * sin(u * 8 + CGFloat(time) * 5)
                return (x + u * half, y - smile * 4 + curve + tremble)
            }])
            let faint = CGColor.hex(0x5c2c34, 0.12)
            if abs(smile) < 0.14, pose.wave < 0.1, let gradient = CGGradient(colorsSpace: MascotBitmap.colorSpace, colors: [ink, faint, faint, ink] as CFArray, locations: [0, 0.42, 0.58, 1]) {
                // 平静时嘴中间淡下去，只剩两个嘴角
                context.isolated {
                    context.addPath(line.copy(strokingWithWidth: 5, lineCap: .round, lineJoin: .round, miterLimit: 10))
                    context.clip()
                    context.drawLinearGradient(gradient, start: CGPoint(x: x - half, y: y), end: CGPoint(x: x + half, y: y), options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
                }
            } else { context.stroke(line, 5, ink) }
            return
        }
        let height = 10 + open * 56
        let shape: CGPath = pose.round > 0.5 ? .ellipse(x, y + height * 0.28, max(9, half * (0.75 + open * 0.5)), height * 0.62) : .build { path in
            path.move(x - half, y - smile * 5)
            path.quad(x, y - 4 + smile * 7, x + half, y - smile * 5)
            path.curve(x + half * 0.8, y + height, x - half * 0.8, y + height, x - half, y - smile * 5)
            path.closeSubpath()
        }
        context.fill(shape, .hex(0x8a3743))
        context.isolated {
            context.addPath(shape)
            context.clip()
            context.fill(.ellipse(x, y + height * 0.86, half * 0.75, height * 0.42), .hex(0xef9aa0))
        }
        context.stroke(shape, 4.5, ink)
    }

    private func drawBlush(_ amount: Double) {
        let strength = CGFloat(min(1, amount))
        guard let gradient = CGGradient(colorsSpace: MascotBitmap.colorSpace, colors: [CGColor.hex(0xf6788c, 0.5 * strength), CGColor.hex(0xf6788c, 0)] as CFArray, locations: nil) else { return }
        for x in [CGFloat(466), 782] {
            context.isolated {
                context.translateBy(x: x, y: 722)
                context.scaleBy(x: 1, y: 0.5)
                context.drawRadialGradient(gradient, startCenter: .zero, startRadius: 4, endCenter: .zero, endRadius: 66, options: .drawsBeforeStartLocation)
            }
            if amount > 0.7 {
                let marks = CGPath.lines([CGFloat(-20), 0, 20].map { step -> [(CGFloat, CGFloat)] in [(x + step - 5, 731), (x + step + 5, 714)] })
                context.stroke(marks, 4, .hex(0xce5268, min(1, CGFloat(amount - 0.7) * 2.4)))
            }
        }
    }

    private func drawTears(_ amount: Double, _ time: Double) {
        for (x, phase) in [(CGFloat(424), 0.0), (824, 0.5)] {
            let fall = CGFloat((time * 0.35 + phase).truncatingRemainder(dividingBy: 1))
            context.isolated {
                context.setAlpha(CGFloat(min(1, amount)) * (1 - fall * fall))
                context.translateBy(x: x, y: 672 + fall * 90)
                let drop = CGPath.build { path in
                    path.move(0, -20)
                    path.curve(4, -8, 12, 0, 12, 8)
                    path.addArc(center: CGPoint(x: 0, y: 8), radius: 12, startAngle: 0, endAngle: .pi, clockwise: false)
                    path.curve(-12, 0, -4, -8, 0, -20)
                }
                context.fill(drop, .hex(0xb9e0fb))
                context.stroke(drop, 3, .hex(0x6d93b8))
            }
        }
    }
}
