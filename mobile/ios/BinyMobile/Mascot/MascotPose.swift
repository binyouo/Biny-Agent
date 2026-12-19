import Foundation

/// 个人助手的作息、活动和情绪，取值与 src/runtime/personalPresence.ts 一致；电脑端算好后推过来。
struct PersonalPresence: Codable, Equatable {
    enum Vital: String, Codable { case awake, tired, sleepy, sleeping }
    /// listen 和 offline 只有手机自己知道，电脑不会发来。
    enum Activity: String, Codable { case idle, listen, music, think, speak, work, wait, done, fail, offline }
    enum Mood: String, Codable { case calm, content, happy, excited, shy, surprised, nervous, annoyed, low, upset }

    var vital = Vital.awake
    var act = Activity.idle
    var mood = Mood.calm

    static let resting = PersonalPresence()
    static let offline = PersonalPresence(act: .offline)

    /// 读屏用的一句状态；醒着又没事时为空。
    var text: String {
        if act == .offline { return "连不上电脑" }
        let rest = switch vital { case .awake: ""; case .tired: "有点累"; case .sleepy: "犯困"; case .sleeping: "睡着" }
        let doing = switch act {
        case .idle, .offline: ""
        case .listen: "在听"
        case .music: "听歌"
        case .think: "在想"
        case .speak: "在说"
        case .work: vital == .sleeping ? "后台在跑" : "在干活"
        case .wait: "等你"
        case .done: "做完了"
        case .fail: "没做成"
        }
        return [rest, doing].filter { !$0.isEmpty }.joined(separator: "，")
    }
}

extension PersonalPresence {
    /// 新版电脑可能发来这里还不认识的取值，按平静待着处理，不让整条推送失效。
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        vital = (try values.decodeIfPresent(String.self, forKey: .vital)).flatMap(Vital.init) ?? .awake
        act = (try values.decodeIfPresent(String.self, forKey: .act)).flatMap(Activity.init) ?? .idle
        mood = (try values.decodeIfPresent(String.self, forKey: .mood)).flatMap(Mood.init) ?? .calm
    }
}

/// Biny 人物的姿势参数。与桌面端 mascot/pose.ts 是同一套公式，用 tests/fixtures/mascot-pose.json 对齐；
/// 改一边要一起改另一边并更新样例。坐标和幅度以原稿（1254 像素）为准。
struct MascotPose: Equatable {
    // 眼睛：open 张开程度，arc 合眼弧线朝上（1）或朝下（-1），gx/gy 视线，wink 只影响右眼
    var open = 1.0, wink = 0.0, arc = -1.0, gx = 0.0, gy = 0.0, iris = 1.0
    // 眉、嘴、脸颊
    var brow = 0.0, tilt = 0.0, smile = 0.0, mouth = 0.0, round = 0.0, wave = 0.0, blush = 0.0, tear = 0.0
    // 头和身体
    var roll = 0.0, yaw = 0.0, pitch = 0.0, lean = 0.0, sink = 0.0
    // 道具
    var arms = 0.0, laptop = 0.0, card = 0.0
    // 头旁的符号
    var z = 0.0, dots = 0.0, spin = 0.0, sweat = 0.0, spark = 0.0, anger = 0.0, note = 0.0, bang = 0.0, check = 0.0, cross = 0.0
    /// 睡着时整体压暗。
    var dim = 0.0
    /// 连不上电脑：褪色，头旁是断开的信号。只有手机有这个状态。
    var gray = 0.0, off = 0.0

    /// 每个参数和它的跟随速度。
    static let parameters: [(name: String, path: WritableKeyPath<MascotPose, Double>, rate: Double)] = [
        ("open", \.open, 26), ("wink", \.wink, 22), ("arc", \.arc, 9), ("gx", \.gx, 15), ("gy", \.gy, 15), ("iris", \.iris, 14),
        ("brow", \.brow, 9), ("tilt", \.tilt, 9), ("smile", \.smile, 9), ("mouth", \.mouth, 24), ("round", \.round, 9), ("wave", \.wave, 9), ("blush", \.blush, 9), ("tear", \.tear, 9),
        ("roll", \.roll, 6), ("yaw", \.yaw, 7), ("pitch", \.pitch, 7), ("lean", \.lean, 9), ("sink", \.sink, 6),
        ("arms", \.arms, 7), ("laptop", \.laptop, 8), ("card", \.card, 9),
        ("z", \.z, 9), ("dots", \.dots, 9), ("spin", \.spin, 9), ("sweat", \.sweat, 9), ("spark", \.spark, 9), ("anger", \.anger, 9), ("note", \.note, 9), ("bang", \.bang, 9),
        ("check", \.check, 9), ("cross", \.cross, 9), ("dim", \.dim, 3), ("gray", \.gray, 4), ("off", \.off, 9)
    ]
}

func clamp(_ value: Double, _ low: Double, _ high: Double) -> Double { min(high, max(low, value)) }

private func cycle(_ t: Double, _ period: Double) -> Double { t.truncatingRemainder(dividingBy: period) }

extension MascotPose {
    /// 情绪先铺底，活动盖住它用到的部件，作息最后压眼皮和姿势。
    static func compose(_ state: PersonalPresence, at t: Double) -> MascotPose {
        var pose = MascotPose()
        let act = state.act
        if act == .offline {
            pose.gray = 1; pose.off = 1; pose.open = 0.7; pose.gy = 0.2
            return pose
        }
        let feelingOpen = pose.feel(state.mood, t)
        if act != .idle { pose.gx = 0; pose.gy = 0; pose.yaw = 0; pose.pitch = 0; pose.roll = 0 }
        let looking = act == .work || act == .think || act == .listen || act == .wait
        // 笑眯眯的合眼留给闲着的时候，做事时要看得见眼睛
        if (looking || act == .speak) && pose.open < 0.3 { pose.open = 1 }
        let (tilt, smile, open) = (pose.tilt, pose.smile, pose.open)
        let doingOpen = pose.perform(act, t)
        if looking {
            if tilt != 0 { pose.tilt = tilt }
            if smile != 0 { pose.smile = smile }
        }
        if let doingOpen, feelingOpen, act != .done, act != .music { pose.open = min(doingOpen, max(0.5, open)) }
        pose.rest(state.vital, act, t)
        return pose
    }

    /// 返回这种情绪是否自己带眼睛开合。
    private mutating func feel(_ mood: PersonalPresence.Mood, _ t: Double) -> Bool {
        let glance = cycle(t, 5)
        switch mood {
        case .calm: return false
        case .content: smile = 0.55; blush = 0.2; return false
        case .happy: smile = 1; open = cycle(t + 2, 6) < 4.4 ? 0 : 1; arc = 1; blush = 0.55; brow = 0.1; roll = sin(t * 2) * 0.035
        case .excited: smile = 1; mouth = 0.7; open = 1.06; iris = 1.06; brow = 0.3; blush = 0.5; spark = 1; pitch = -abs(sin(t * 4)) * 0.35
        case .shy: smile = 0.3; open = 0.8; blush = 1; tilt = 0.35; roll = 0.07; gx = glance < 0.7 ? 0 : 0.6; gy = glance < 0.7 ? 0 : 0.6; wave = 0.3
        case .surprised: open = 1.14; iris = 0.74; brow = 1; mouth = 0.34; round = 1; bang = 1; pitch = -0.25
        case .nervous: tilt = 0.55; wave = 0.8; smile = -0.15; sweat = 1; gx = sin(floor(t * 1.7) * 12.9) * 0.6; open = 1.03
        case .annoyed: tilt = -1; smile = -0.7; open = 0.66; anger = 1; gx = glance < 1.4 ? 0.85 : 0; yaw = glance < 1.4 ? 0.35 : 0; roll = -0.03
        case .low: tilt = 0.7; smile = -0.55; open = 0.74; gx = -0.2; gy = 0.6; pitch = 0.3; roll = 0.04
        case .upset: tilt = 1; smile = -0.85; wave = 0.35; open = 0.82; gy = 0.45; tear = 1; pitch = 0.25; roll = 0.06 + sin(t * 2.4) * 0.01
        }
        return true
    }

    /// 返回这项活动自己定的眼睛开合。
    private mutating func perform(_ act: PersonalPresence.Activity, _ t: Double) -> Double? {
        switch act {
        case .idle, .offline: return nil
        case .listen: gx = 0.05; gy = 0.75; pitch = 0.3; roll = -0.075; lean = 1; brow = 0.35; return nil
        case .music:
            open = cycle(t, 11) < 8.5 ? 0 : 0.8; arc = -1; smile = 0.65; blush = 0.25; note = 1
            roll = sin(t * 2.5) * 0.085; yaw = sin(t * 1.25) * 0.12; pitch = 0.12 + max(0, sin(t * 5)) * 0.22
            return open
        case .think: gx = 0.6; gy = -0.85; roll = 0.07; yaw = 0.15; pitch = -0.2; dots = 1; brow = 0.3; mouth = 0; smile = -0.1 + sin(t) * 0.02; return nil
        case .speak:
            mouth = cycle(t, 3.4) < 2.7 ? max(0, sin(t * 13) * 0.45 + sin(t * 8.1) * 0.35) : 0
            roll = sin(t * 1.4) * 0.03
            return nil
        case .work:
            // 目光从左读到右，再快速折回
            let line = cycle(t * 0.75, 1)
            gx = line < 0.85 ? -0.5 + line / 0.85 : 0.5 - (line - 0.85) / 0.15
            gy = 0.85; pitch = 0.4 + sin(t * 5.5) * 0.04; open = 0.86; laptop = 1; tilt = -0.2
            return open
        case .wait: gx = 0; gy = 0; brow = 0.55; card = 1; roll = -0.06 + sin(t * 2.2) * 0.02; smile = 0.1; return nil
        case .done: check = 1; smile = 1; open = 0; arc = 1; blush = 0.4; brow = 0.1; return open
        case .fail: cross = 1; tilt = 0.85; smile = -0.5; gy = 0.3; sweat = 1; roll = 0.05; return nil
        }
    }

    private mutating func rest(_ vital: PersonalPresence.Vital, _ act: PersonalPresence.Activity, _ t: Double) {
        switch vital {
        case .awake: break
        case .tired:
            open = min(open, 0.6); roll += sin(t * 0.5) * 0.03; pitch += 0.12; smile *= 0.6
        case .sleepy:
            let phase = cycle(t, 9)
            let yawning = phase > 6.6 && phase < 8.6
            let nod = pow(max(0, sin(t * 0.8)), 8)
            open = yawning ? 0 : min(open, 0.34 - nod * 0.3)
            arc = -1; roll += 0.05 + sin(t * 0.45) * 0.04; pitch += 0.28 + nod * 0.7; smile *= 0.4; spark = 0
            if yawning && act != .speak { mouth = sin((phase - 6.6) / 2 * .pi); round = 1; tilt = 0.5; pitch -= 0.5 }
        case .sleeping:
            open = 0; arc = -1; gx = 0; gy = 0.3; yaw = 0; pitch = 0.1; roll = 0.15; lean = 0; sink = 1; arms = 1; laptop = 0
            dots = 0; spark = 0; note = 0; anger = 0; bang = 0; sweat = 0; tear = 0; wave = 0; dim = 1; brow = -0.2; round = 1
            mouth = 0.07 + sin(t * 1.4) * 0.05; smile = clamp(smile, -0.4, 0.5); tilt *= 0.4; blush = max(0.25, blush * 0.6)
            switch act {
            case .idle, .listen, .music: z = 1
            case .wait: z = 0.8
            case .done, .fail: z = 0.6
            case .think, .work: z = 0; spin = 1
            case .speak, .offline: z = 0
            }
            // 说梦话：右眼睁一条缝
            if act == .speak { mouth = 0.2 + max(0, sin(t * 5)) * 0.2; wink = -0.3 }
        }
    }
}

/// 临界阻尼弹簧的精确解：步长再大也不发散，不会来回弹。
struct MascotSprings {
    private(set) var value: MascotPose
    private var speed: [Double]

    init(_ initial: MascotPose) {
        value = initial
        speed = Array(repeating: 0, count: MascotPose.parameters.count)
    }

    mutating func step(to target: MascotPose, dt: Double) {
        for (index, parameter) in MascotPose.parameters.enumerated() {
            let goal = target[keyPath: parameter.path]
            let offset = value[keyPath: parameter.path] - goal
            let decay = exp(-parameter.rate * dt)
            let slope = speed[index] + parameter.rate * offset
            value[keyPath: parameter.path] = goal + (offset + slope * dt) * decay
            speed[index] = (speed[index] - parameter.rate * slope * dt) * decay
        }
    }
}
