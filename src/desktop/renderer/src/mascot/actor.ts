/**
 * 一个人物的表演：在姿势上加眨眼、走神、看指针、点一下的反应和醒来的哈欠，再交给弹簧。不碰画布，时间由外面给。
 */
import { clamp, composeMascotPose, MascotSprings, type MascotPose, type MascotState } from "./pose.js";

type Reaction = { kind: "smile" | "peek" | "wake"; at: number };
const gazeHoldSeconds = 3;
/** 减弱动态效果时停在这一刻的姿势上。 */
const stillMoment = 3;
/** 这些情绪自己带视线，不再随机走神。 */
const ownGaze = new Set<MascotState["mood"]>(["annoyed", "shy", "low", "upset"]);

export interface MascotFrame {
  pose: MascotPose;
  /** 发梢相对头部的惯性摆动。 */
  sway: number;
  /** 呼吸起伏，0 到 1，睡着时更深。 */
  breath: number;
  time: number;
}

export class MascotActor {
  private springs: MascotSprings | undefined;
  private reaction: Reaction | undefined;
  private look: { x: number; y: number; at: number } | undefined;
  private lastVital: MascotState["vital"] | undefined;
  private blinkAt = 0;
  private sway = 0;
  private swaySpeed = 0;
  private yaw = 0;
  private roll = 0;

  /** `seed` 让同屏的几个人物不同步。 */
  constructor(private readonly seed: number, private readonly random: () => number = Math.random) {}

  /** 点一下：醒着笑一下，睡着睁一只眼看看，都不改变状态。 */
  tap(vital: MascotState["vital"], now: number): void {
    this.reaction = { kind: vital === "sleeping" ? "peek" : "smile", at: now };
  }

  /** 看向指针，x/y 在单位圆内；离开后传 undefined。 */
  lookAt(direction: { x: number; y: number } | undefined, now: number): void {
    this.look = direction && { ...direction, at: now };
  }

  frame(state: MascotState, now: number, dt: number, still: boolean): MascotFrame {
    const time = still ? stillMoment : now + this.seed;
    const asleep = state.vital === "sleeping";
    if (this.lastVital === "sleeping" && !asleep) this.reaction = { kind: "wake", at: now };
    this.lastVital = state.vital;
    const target = composeMascotPose(state, time);
    if (!still && !asleep) this.live(target, state, now, time);
    if (still) this.reaction = undefined;
    else this.react(target, now);
    this.springs ??= new MascotSprings(target);
    // 静止画面没有下一帧，一步走到位
    const pose = this.springs.step(target, still ? 5 : dt);
    this.swing(pose, still ? 0 : dt);
    const breath = (Math.sin(time * 2 * Math.PI / (asleep ? 5.6 : 3.9)) + 1) / 2 * (asleep ? 2.1 : 1);
    return { pose, sway: this.sway, breath, time };
  }

  private live(pose: MascotPose, { act, mood }: MascotState, now: number, time: number): void {
    const look = this.look && now - this.look.at < gazeHoldSeconds ? this.look : undefined;
    if (look && (act === "idle" || act === "wait")) { pose.gx = look.x; pose.gy = look.y; }
    else if (act === "idle" && !ownGaze.has(mood)) {
      // 每 2.3 秒换一次，大约三分之一的时候看向别处
      const slot = Math.floor(time / 2.3);
      const noise = Math.sin(slot * 78.23) * 43758.5;
      const pick = noise - Math.floor(noise);
      if (pick > 0.62) { pose.gx += (pick - 0.81) * 4; pose.gy += Math.sin(slot) * 0.25; }
    }
    if (this.blinkAt === 0) this.blinkAt = time + 1.5 + this.random() * 3;
    if (time > this.blinkAt + 0.11) this.blinkAt = time + 2.2 + this.random() * 3.6;
    else if (time >= this.blinkAt) pose.open = 0;
    pose.yaw += pose.gx * 0.55 + Math.sin(time * 0.4) * 0.06;
    pose.pitch += pose.gy * 0.4 + Math.sin(time * 0.31) * 0.05;
    pose.roll += Math.sin(time * 0.23) * 0.012;
  }

  private react(pose: MascotPose, now: number): void {
    if (!this.reaction) return;
    const { kind, at } = this.reaction;
    const age = now - at;
    if (age > { smile: 1.3, peek: 2.2, wake: 2.6 }[kind]) { this.reaction = undefined; return; }
    if (kind === "smile") {
      Object.assign(pose, { smile: Math.max(0.7, pose.smile), blush: 0.8, open: age < 0.9 ? 0 : pose.open, arc: 1, mouth: 0, roll: pose.roll + Math.sin(age * 11) * 0.07 * (1 - age / 1.3) } satisfies Partial<MascotPose>);
    } else if (kind === "peek") {
      Object.assign(pose, { wink: age > 0.15 && age < 1.6 ? -0.42 : 0, z: 0, tilt: -0.5, smile: -0.35, mouth: 0 } satisfies Partial<MascotPose>);
    } else {
      const yawning = age < 1.7;
      Object.assign(pose, { open: yawning ? 0 : 0.5, arc: -1, mouth: yawning ? Math.sin(age / 1.7 * Math.PI) : 0, round: 1, tilt: 0.5, pitch: yawning ? -0.6 : 0.1, roll: yawning ? -0.05 : 0.04, z: 0 } satisfies Partial<MascotPose>);
    }
  }

  /** 头一转，发梢慢半拍再荡回来。 */
  private swing(pose: MascotPose, dt: number): void {
    const push = dt > 0 ? -(pose.yaw - this.yaw) / dt * 0.16 - (pose.roll - this.roll) / dt * 1.1 : 0;
    this.yaw = pose.yaw;
    this.roll = pose.roll;
    if (dt === 0) { this.sway = this.swaySpeed = 0; return; }
    const step = Math.min(dt, 0.04);
    this.swaySpeed += (-46 * this.sway - 4.2 * this.swaySpeed + push * 34) * step;
    this.sway = clamp(this.sway + this.swaySpeed * step, -1, 1);
  }
}
