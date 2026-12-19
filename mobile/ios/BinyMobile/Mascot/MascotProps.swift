import UIKit

/// 不跟着头变形的东西：枕着的胳膊、电脑、举的牌子，以及头旁的符号。对应桌面端的 mascot/props.ts，坐标是原稿像素。
enum MascotProps {
    /// 圆底下沿，道具立在这条线上。
    static let ledge: CGFloat = 1190
    /// 圆底只有几十点宽，符号放大一点才看得清。
    private static let symbolScale: CGFloat = 1.35
    private static let ink = CGColor.hex(0x3f3346)
    private static let violet = CGColor.hex(0x7567b8)
    private static let whiteEdge = CGColor.hex(0xffffff, 0.95)
    private static let seam = CGColor.hex(0x1d1c22)
    private static let cuff = CGColor.hex(0x45444e)

    static func isEmpty(_ pose: MascotPose) -> Bool {
        max(pose.arms, pose.laptop, pose.card) <= 0.02
            && max(max(pose.z, pose.note, pose.dots, pose.spin), max(pose.check, pose.cross, pose.off, pose.sweat), max(pose.spark, pose.anger, pose.bang)) <= 0.03
    }

    /// 三样道具都从圆底下面升上来。
    static func draw(_ c: CGContext, _ pose: MascotPose, time: Double) {
        if pose.arms > 0.02 { c.isolated { c.translateBy(x: 0, y: (1 - pose.arms) * 190); drawArms(c) } }
        if pose.laptop > 0.02 { c.isolated { c.translateBy(x: 0, y: (1 - pose.laptop) * 260); drawLaptop(c) } }
        if pose.card > 0.02 {
            c.isolated {
                c.translateBy(x: 1010, y: ledge + (1 - pose.card) * 620)
                c.rotate(by: 0.06 + sin(time * 3) * 0.025)
                c.translateBy(x: -1010, y: -ledge)
                drawCard(c)
            }
        }
    }

    private static func cloth(_ c: CGContext, _ path: CGPath, _ top: CGFloat, _ bottom: CGFloat, _ width: CGFloat) {
        c.fill(path, from: top, .hex(0x5c5b67), to: bottom, .hex(0x383741))
        c.stroke(path, width, seam)
    }

    private static func skin(_ c: CGContext, _ path: CGPath) {
        c.fill(path, .hex(0xfbdfd7))
        c.stroke(path, 5, .hex(0x74464c))
    }

    private static func drawArms(_ c: CGContext) {
        // 后面那只胳膊和手
        cloth(c, .build { $0.move(1112, 1200); $0.curve(1112, 1092, 1020, 1034, 890, 1044); $0.line(500, 1070); $0.line(520, 1200); $0.closeSubpath() }, 1034, 1200, 7)
        c.stroke(.build { $0.move(1010, 1090); $0.quad(985, 1120, 990, 1160); $0.move(950, 1080); $0.quad(936, 1102, 938, 1126) }, 5, seam)
        skin(c, .build { $0.move(780, 1094); $0.curve(840, 1078, 912, 1090, 926, 1120); $0.curve(936, 1150, 900, 1178, 780, 1180); $0.closeSubpath() })
        c.stroke(.lines([[(852, 1112), (916, 1118)], [(850, 1136), (922, 1140)], [(846, 1160), (900, 1162)]]), 4, .hex(0xa46a6c))
        // 前面那只胳膊和袖口
        cloth(c, .build { $0.move(138, 1200); $0.curve(138, 1100, 226, 1046, 356, 1054); $0.line(752, 1082); $0.line(752, 1194); $0.line(700, 1200); $0.closeSubpath() }, 1046, 1200, 7)
        c.stroke(.build { $0.move(250, 1104); $0.quad(276, 1128, 272, 1168); $0.move(312, 1090); $0.quad(328, 1112, 326, 1136) }, 5, seam)
        let band = CGPath.rounded(738, 1074, 58, 124, 22)
        c.fill(band, cuff)
        c.stroke(band, 6, seam)
        c.stroke(.lines([[(756, 1092), (756, 1180)], [(774, 1092), (774, 1180)]]), 4, .hex(0xffffff, 0.1))
    }

    private static func drawLaptop(_ c: CGContext) {
        for (x, direction) in [(CGFloat(322), CGFloat(1)), (930, -1)] {
            c.isolated {
                c.translateBy(x: x, y: ledge)
                c.scaleBy(x: direction, y: 1)
                cloth(c, .rounded(-80, -92, 170, 130, 50), -92, 10, 6)
            }
        }
        let lid = CGPath.rounded(366, 1012, 520, 200, 28)
        c.fill(lid, from: 1012, .hex(0xf1f0f5), to: 1200, .hex(0xc6c3d0))
        c.stroke(lid, 6, .hex(0x4b4654))
        c.fill(.ellipse(626, 1104, 24, 24), .hex(0x8f7fc4))
        let base = CGPath.rounded(330, 1180, 592, 20, 10)
        c.fill(base, .hex(0xa9a5b5))
        c.stroke(base, 5, .hex(0x4b4654))
    }

    private static func drawCard(_ c: CGContext) {
        cloth(c, .build { $0.move(946, 1210); $0.line(962, 960); $0.line(1066, 960); $0.line(1092, 1210); $0.closeSubpath() }, 950, 1200, 6)
        let card = CGPath.rounded(908, 690, 226, 206, 44)
        c.fill(card, .hex(0xffaa2b))
        c.stroke(card, 12, .hex(0xffffff))
        c.stroke(.rounded(901, 683, 240, 220, 50), 5, ink)
        c.fill(.rounded(1007, 724, 28, 88, 14), .hex(0xffffff))
        c.fill(.ellipse(1021, 846, 16, 16), .hex(0xffffff))
        for finger in [CGFloat(0), 1, 2] { skin(c, .rounded(966 + finger * 34, 882, 32, 78, 16)) }
        let band = CGPath.rounded(950, 936, 130, 36, 16)
        c.fill(band, cuff)
        c.stroke(band, 5, seam)
    }

    /// 先铺白边再上色，深浅底色上都看得见。
    private static func halo(_ c: CGContext, _ path: CGPath, _ width: CGFloat, _ color: CGColor, fill: CGColor? = nil) {
        c.stroke(path, width + 14, whiteEdge)
        if let fill { c.fill(path, fill) }
        c.stroke(path, width, color)
    }

    private static func bubble(_ c: CGContext, _ drop: CGFloat, _ amount: Double, _ content: () -> Void) {
        let scale = 0.92 * symbolScale * CGFloat(amount)
        c.isolated {
            c.translateBy(x: 1120, y: 250 + drop * 0.5)
            c.scaleBy(x: scale, y: scale)
            c.setAlpha(min(1, scale * 1.2))
            let shape = CGPath.build { path in
                path.addPath(.rounded(-104, -72, 208, 140, 66))
                path.move(-66, 54)
                path.quad(-92, 96, -126, 104)
                path.quad(-74, 106, -24, 66)
            }
            c.stroke(shape, 12, ink)
            c.fill(shape, .hex(0xffffff))
            content()
        }
    }

    /// `drop` 是头比平时低多少，符号跟着下移。
    static func drawSymbols(_ c: CGContext, _ pose: MascotPose, time: Double, drop: CGFloat) {
        let t = CGFloat(time)
        if pose.z > 0.03 { drawSnores(c, pose.z, t, drop) }
        if pose.note > 0.03 { drawNotes(c, pose.note, t, drop) }
        if pose.dots > 0.03 {
            bubble(c, drop, pose.dots) {
                for dot in [CGFloat(0), 1, 2] { c.fill(.ellipse(-52 + dot * 52, -2 - max(0, sin(t * 5 - dot * 0.8)) * 16, 15, 15), violet) }
            }
        }
        if pose.spin > 0.03 {
            bubble(c, drop, pose.spin) {
                c.stroke(.ellipse(0, -2, 36, 36), 15, .hex(0xe6e2f1))
                // 开机时间可能很大，角度先收进一圈，否则 CoreGraphics 画不出这段弧。
                let start = (t * 4).truncatingRemainder(dividingBy: 2 * .pi)
                c.stroke(.build { $0.addArc(center: CGPoint(x: 0, y: -2), radius: 36, startAngle: start, endAngle: start + 1.7, clockwise: false) }, 15, .hex(0xea6b17))
            }
        }
        if pose.check > 0.03 { bubble(c, drop, pose.check) { c.stroke(.lines([[(-40, 0), (-10, 28), (44, -32)]]), 22, .hex(0x2f9e5b)) } }
        if pose.cross > 0.03 { bubble(c, drop, pose.cross) { c.stroke(.lines([[(-30, -32), (30, 28)], [(30, -32), (-30, 28)]]), 22, .hex(0xd91f37)) } }
        if pose.off > 0.03 {
            // 划掉的信号
            bubble(c, drop, pose.off) {
                let gray = CGColor.hex(0x8b8b90)
                for radius in [CGFloat(26), 52] {
                    c.stroke(.build { $0.addArc(center: CGPoint(x: 0, y: 36), radius: radius, startAngle: -2.35, endAngle: -0.79, clockwise: false) }, 14, gray)
                }
                c.stroke(.ellipse(0, 34, 6, 6), 14, gray)
                c.stroke(.lines([[(-46, -40), (44, 44)]]), 14, gray)
            }
        }
        if pose.sweat > 0.03 {
            let slide = (t * 0.4).truncatingRemainder(dividingBy: 1)
            c.isolated {
                c.translateBy(x: 905, y: 470 + drop + slide * 50)
                c.setAlpha(CGFloat(min(1, pose.sweat)) * (slide > 0.8 ? (1 - slide) * 5 : 1))
                halo(c, .build { path in
                    path.move(0, -56)
                    path.curve(10, -26, 32, -4, 32, 16)
                    path.addArc(center: CGPoint(x: 0, y: 16), radius: 32, startAngle: 0, endAngle: .pi, clockwise: false)
                    path.curve(-32, -4, -10, -26, 0, -56)
                }, 6, .hex(0x5f88ad), fill: .hex(0xbfe2fb))
            }
        }
        if pose.spark > 0.03 { drawSparks(c, pose.spark, t, drop) }
        if pose.anger > 0.03 {
            let scale = symbolScale * CGFloat(pose.anger) * (1 + max(0, sin(t * 6)) * 0.1)
            c.isolated {
                c.translateBy(x: 300, y: 250 + drop)
                c.scaleBy(x: scale, y: scale)
                halo(c, .build { path in
                    for quarter in 0..<4 {
                        let corner = CGPath.build { $0.move(16, -60); $0.quad(16, -16, 60, -16) }
                        path.addPath(corner, transform: CGAffineTransform(rotationAngle: CGFloat(quarter) * .pi / 2))
                    }
                }, 15, .hex(0xe0485f))
            }
        }
        if pose.bang > 0.03 {
            for (x, y, angle) in [(CGFloat(150), CGFloat(260), CGFloat(-0.75)), (235, 150, -0.4), (1095, 260, 0.75), (1015, 150, 0.4)] {
                c.isolated {
                    c.setAlpha(CGFloat(min(1, pose.bang)))
                    c.translateBy(x: x, y: y + drop)
                    c.rotate(by: angle)
                    halo(c, .lines([[(0, 26), (0, -34)]]), 15, ink)
                }
            }
        }
    }

    private static func drawSnores(_ c: CGContext, _ amount: Double, _ t: CGFloat, _ drop: CGFloat) {
        for index in 0..<3 {
            let rise = (t * 0.22 + CGFloat(index) / 3).truncatingRemainder(dividingBy: 1)
            let half = (0.55 + rise * 0.75) * 33 * symbolScale
            c.isolated {
                c.translateBy(x: 950 + rise * 150 + sin(rise * 7) * 14, y: 370 + drop - rise * 270)
                c.rotate(by: -0.12 + rise * 0.2)
                c.setAlpha(max(0, CGFloat(min(1, amount)) * sin(.pi * min(1, rise * 1.05))))
                halo(c, .lines([[(-half, -half), (half, -half), (-half, half), (half, half)]]), 15, violet)
            }
        }
    }

    private static func drawNotes(_ c: CGContext, _ amount: Double, _ t: CGFloat, _ drop: CGFloat) {
        for (side, phase, pair) in [(-1, CGFloat(0), false), (1, 0.36, true), (-1, 0.68, true)] {
            let rise = (t * 0.2 + phase).truncatingRemainder(dividingBy: 1)
            let x = side < 0 ? 190 - rise * 70 : 1040 + rise * 60
            let heads = CGPath.build { path in
                for center in pair ? [CGPoint(x: -20, y: 34), CGPoint(x: 34, y: 22)] : [CGPoint(x: -20, y: 34)] {
                    path.addPath(.ellipse(0, 0, 22, 17), transform: CGAffineTransform(translationX: center.x, y: center.y).rotated(by: -0.35))
                }
            }
            let stem = CGPath.build { path in
                path.move(0, 30)
                path.line(0, -46)
                if pair { path.line(54, -58); path.line(54, 18) } else { path.quad(26, -34, 30, -8) }
            }
            c.isolated {
                c.translateBy(x: x + sin(rise * 8 + phase * 9) * 18, y: 470 + drop - rise * 330)
                c.rotate(by: sin(rise * 6) * 0.2)
                c.scaleBy(x: symbolScale, y: symbolScale)
                c.setAlpha(CGFloat(min(1, amount)) * sin(.pi * rise))
                c.stroke(stem, 26, whiteEdge)
                c.stroke(heads, 14, whiteEdge)
                c.stroke(stem, 12, violet)
                c.fill(heads, violet)
            }
        }
    }

    private static func drawSparks(_ c: CGContext, _ amount: Double, _ t: CGFloat, _ drop: CGFloat) {
        for (x, y, radius, phase) in [(CGFloat(190), CGFloat(300), CGFloat(62), CGFloat(0)), (1070, 250, 72, 2), (1110, 520, 44, 4)] {
            let size = radius * CGFloat(amount) * (0.65 + 0.35 * abs(sin(t * 2.6 + phase)))
            c.isolated {
                c.translateBy(x: x, y: y + drop)
                halo(c, .build { path in
                    path.move(size, 0)
                    for (endX, endY) in [(CGFloat(0), size), (-size, 0), (0, -size), (size, 0)] { path.quad(0, 0, endX, endY) }
                    path.closeSubpath()
                }, 5, .hex(0xb9801a), fill: .hex(0xffcb52))
            }
        }
    }
}
