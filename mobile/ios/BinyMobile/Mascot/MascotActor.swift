import Foundation

/// 一个人物的表演：在姿势上加眨眼、走神、点一下的反应和醒来的哈欠，再交给弹簧。对应桌面端的 mascot/actor.ts。
struct MascotActor {
    struct Frame {
        let pose: MascotPose
        /// 发梢相对头部的惯性摆动。
        let sway: Double
        /// 呼吸起伏，0 到 1，睡着时更深。
        let breath: Double
        let time: Double
    }

    private enum Reaction { case smile, peek, wake
        var seconds: Double { switch self { case .smile: 1.3; case .peek: 2.2; case .wake: 2.6 } }
    }

    /// 减弱动态效果时停在这一刻的姿势上。
    private static let stillMoment = 3.0
    private let seed = Double.random(in: 0..<20)
    private var springs: MascotSprings?
    private var reaction: (kind: Reaction, at: Double)?
    private var lastVital: PersonalPresence.Vital?
    private var blinkAt = 0.0
    private var sway = 0.0, swaySpeed = 0.0, yaw = 0.0, roll = 0.0

    /// 点一下：醒着笑一下，睡着睁一只眼看看，都不改变状态。
    mutating func tap(_ vital: PersonalPresence.Vital, now: Double) {
        reaction = (vital == .sleeping ? .peek : .smile, now)
    }

    mutating func frame(_ state: PersonalPresence, now: Double, dt: Double, still: Bool) -> Frame {
        let time = still ? Self.stillMoment : now + seed
        let asleep = state.vital == .sleeping && state.act != .offline
        if lastVital == .sleeping && !asleep && state.act != .offline { reaction = (.wake, now) }
        lastVital = state.vital
        var target = MascotPose.compose(state, at: time)
        if still { reaction = nil } else {
            if !asleep && state.act != .offline { live(&target, state, time) }
            if state.act != .offline { react(&target, now) }
        }
        if springs == nil { springs = MascotSprings(target) }
        // 静止画面没有下一帧，一步走到位
        springs?.step(to: target, dt: still ? 5 : dt)
        let pose = springs?.value ?? target
        swing(pose, still ? 0 : dt)
        let breath = (sin(time * 2 * .pi / (asleep ? 5.6 : 3.9)) + 1) / 2 * (asleep ? 2.1 : 1)
        return Frame(pose: pose, sway: sway, breath: breath, time: time)
    }

    private mutating func live(_ pose: inout MascotPose, _ state: PersonalPresence, _ time: Double) {
        // 这些情绪自己带视线，不再随机走神；其余时候每 2.3 秒换一次，大约三分之一的时候看向别处
        if state.act == .idle, ![.annoyed, .shy, .low, .upset].contains(state.mood) {
            let slot = floor(time / 2.3)
            let noise = sin(slot * 78.23) * 43758.5
            let pick = noise - floor(noise)
            if pick > 0.62 { pose.gx += (pick - 0.81) * 4; pose.gy += sin(slot) * 0.25 }
        }
        if blinkAt == 0 { blinkAt = time + .random(in: 1.5..<4.5) }
        if time > blinkAt + 0.11 { blinkAt = time + .random(in: 2.2..<5.8) } else if time >= blinkAt { pose.open = 0 }
        pose.yaw += pose.gx * 0.55 + sin(time * 0.4) * 0.06
        pose.pitch += pose.gy * 0.4 + sin(time * 0.31) * 0.05
        pose.roll += sin(time * 0.23) * 0.012
    }

    private mutating func react(_ pose: inout MascotPose, _ now: Double) {
        guard let (kind, at) = reaction else { return }
        let age = now - at
        guard age <= kind.seconds else { reaction = nil; return }
        switch kind {
        case .smile:
            pose.smile = max(0.7, pose.smile); pose.blush = 0.8; pose.arc = 1; pose.mouth = 0
            if age < 0.9 { pose.open = 0 }
            pose.roll += sin(age * 11) * 0.07 * (1 - age / 1.3)
        case .peek:
            pose.wink = age > 0.15 && age < 1.6 ? -0.42 : 0; pose.z = 0; pose.tilt = -0.5; pose.smile = -0.35; pose.mouth = 0
        case .wake:
            let yawning = age < 1.7
            pose.open = yawning ? 0 : 0.5; pose.arc = -1; pose.mouth = yawning ? sin(age / 1.7 * .pi) : 0; pose.round = 1; pose.tilt = 0.5
            pose.pitch = yawning ? -0.6 : 0.1; pose.roll = yawning ? -0.05 : 0.04; pose.z = 0
        }
    }

    /// 头一转，发梢慢半拍再荡回来。
    private mutating func swing(_ pose: MascotPose, _ dt: Double) {
        let push = dt > 0 ? -(pose.yaw - yaw) / dt * 0.16 - (pose.roll - roll) / dt * 1.1 : 0
        yaw = pose.yaw
        roll = pose.roll
        guard dt > 0 else { sway = 0; swaySpeed = 0; return }
        let step = min(dt, 0.04)
        swaySpeed += (-46 * sway - 4.2 * swaySpeed + push * 34) * step
        sway = clamp(sway + swaySpeed * step, -1, 1)
    }
}
