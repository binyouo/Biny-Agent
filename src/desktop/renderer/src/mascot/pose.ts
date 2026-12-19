/**
 * Biny 人物的姿势：把作息、活动、情绪三个值合成一组参数，只有数字，不碰画布。
 *
 * 情绪先铺底，活动盖住它用到的部件（做事时情绪只留在眉、嘴和脸颊），作息最后压眼皮和姿势。坐标和幅度都以原稿（1254 像素）为准。
 * iOS 的 MascotPose.swift 是同一套公式，两边用 tests/fixtures/mascot-pose.json 对齐；改这里要一起改那边并更新样例。
 */
import type { PersonalActivity, PersonalMood, PersonalVital } from "../../../../runtime/personalPresence.js";

export interface MascotState {
  vital: PersonalVital;
  act: PersonalActivity | "listen";
  mood: PersonalMood;
}

const base = {
  // 眼睛：open 张开程度，arc 合眼弧线朝上（1）或朝下（-1），gx/gy 视线，iris 虹膜大小，wink 只影响右眼
  open: 1, wink: 0, arc: -1, gx: 0, gy: 0, iris: 1,
  // 眉、嘴、脸颊
  brow: 0, tilt: 0, smile: 0, mouth: 0, round: 0, wave: 0, blush: 0, tear: 0,
  // 头和身体：roll 歪头，yaw/pitch 转头，lean 前倾，sink 趴下
  roll: 0, yaw: 0, pitch: 0, lean: 0, sink: 0,
  // 道具：枕着的胳膊、电脑、举的牌子
  arms: 0, laptop: 0, card: 0,
  // 头旁的符号
  z: 0, dots: 0, spin: 0, sweat: 0, spark: 0, anger: 0, note: 0, bang: 0, check: 0, cross: 0,
  /** 睡着时整体压暗。 */
  dim: 0
};
export type MascotPose = typeof base;
export type MascotPoseKey = keyof MascotPose;
export const mascotPoseKeys = Object.keys(base) as MascotPoseKey[];

const { sin, max, min, abs, floor, PI } = Math;
export const clamp = (value: number, low: number, high: number): number => min(high, max(low, value));

const moods: Record<PersonalMood, (t: number) => Partial<MascotPose>> = {
  calm: () => ({}),
  content: () => ({ smile: 0.55, blush: 0.2 }),
  happy: t => ({ smile: 1, open: (t + 2) % 6 < 4.4 ? 0 : 1, arc: 1, blush: 0.55, brow: 0.1, roll: sin(t * 2) * 0.035 }),
  excited: t => ({ smile: 1, mouth: 0.7, open: 1.06, iris: 1.06, brow: 0.3, blush: 0.5, spark: 1, pitch: -abs(sin(t * 4)) * 0.35 }),
  shy: t => ({ smile: 0.3, open: 0.8, blush: 1, tilt: 0.35, roll: 0.07, gx: t % 5 < 0.7 ? 0 : 0.6, gy: t % 5 < 0.7 ? 0 : 0.6, wave: 0.3 }),
  surprised: () => ({ open: 1.14, iris: 0.74, brow: 1, mouth: 0.34, round: 1, bang: 1, pitch: -0.25 }),
  nervous: t => ({ tilt: 0.55, wave: 0.8, smile: -0.15, sweat: 1, gx: sin(floor(t * 1.7) * 12.9) * 0.6, open: 1.03 }),
  annoyed: t => ({ tilt: -1, smile: -0.7, open: 0.66, anger: 1, gx: t % 5 < 1.4 ? 0.85 : 0, yaw: t % 5 < 1.4 ? 0.35 : 0, roll: -0.03 }),
  low: () => ({ tilt: 0.7, smile: -0.55, open: 0.74, gx: -0.2, gy: 0.6, pitch: 0.3, roll: 0.04 }),
  upset: t => ({ tilt: 1, smile: -0.85, wave: 0.35, open: 0.82, gy: 0.45, tear: 1, pitch: 0.25, roll: 0.06 + sin(t * 2.4) * 0.01 })
};

const acts: Record<MascotState["act"], (t: number) => Partial<MascotPose>> = {
  idle: () => ({}),
  listen: () => ({ gx: 0.05, gy: 0.75, pitch: 0.3, roll: -0.075, lean: 1, brow: 0.35 }),
  music: t => ({ open: t % 11 < 8.5 ? 0 : 0.8, arc: -1, smile: 0.65, blush: 0.25, note: 1, roll: sin(t * 2.5) * 0.085, yaw: sin(t * 1.25) * 0.12, pitch: 0.12 + max(0, sin(t * 5)) * 0.22 }),
  think: t => ({ gx: 0.6, gy: -0.85, roll: 0.07, yaw: 0.15, pitch: -0.2, dots: 1, brow: 0.3, mouth: 0, smile: -0.1 + sin(t) * 0.02 }),
  speak: t => ({ mouth: max(0, sin(t * 13) * 0.45 + sin(t * 8.1) * 0.35) * (t % 3.4 < 2.7 ? 1 : 0), roll: sin(t * 1.4) * 0.03 }),
  // 目光从左读到右，再快速折回
  work: t => {
    const line = (t * 0.75) % 1;
    return { gx: line < 0.85 ? -0.5 + line / 0.85 : 0.5 - (line - 0.85) / 0.15, gy: 0.85, pitch: 0.4 + sin(t * 5.5) * 0.04, open: 0.86, laptop: 1, tilt: -0.2 };
  },
  wait: t => ({ gx: 0, gy: 0, brow: 0.55, card: 1, roll: -0.06 + sin(t * 2.2) * 0.02, smile: 0.1 }),
  done: () => ({ check: 1, smile: 1, open: 0, arc: 1, blush: 0.4, brow: 0.1 }),
  fail: () => ({ cross: 1, tilt: 0.85, smile: -0.5, gy: 0.3, sweat: 1, roll: 0.05 })
};

const looking = new Set<MascotState["act"]>(["work", "think", "listen", "wait"]);

export function composeMascotPose({ vital, act, mood }: MascotState, t: number): MascotPose {
  const feeling = moods[mood](t);
  const doing = acts[act](t);
  const pose: MascotPose = { ...base, ...feeling };
  if (act !== "idle") pose.gx = pose.gy = pose.yaw = pose.pitch = pose.roll = 0;
  // 笑眯眯的合眼留给闲着的时候，做事时要看得见眼睛
  if ((looking.has(act) || act === "speak") && pose.open < 0.3) pose.open = 1;
  const { tilt, smile, open } = pose;
  Object.assign(pose, doing);
  if (looking.has(act)) { pose.tilt = tilt || pose.tilt; pose.smile = smile || pose.smile; }
  if (doing.open !== undefined && feeling.open !== undefined && act !== "done" && act !== "music") pose.open = min(doing.open, max(0.5, open));
  if (vital === "tired") {
    pose.open = min(pose.open, 0.6);
    pose.roll += sin(t * 0.5) * 0.03;
    pose.pitch += 0.12;
    pose.smile *= 0.6;
  } else if (vital === "sleepy") {
    const cycle = t % 9;
    const yawning = cycle > 6.6 && cycle < 8.6;
    const nod = max(0, sin(t * 0.8)) ** 8;
    pose.open = yawning ? 0 : min(pose.open, 0.34 - nod * 0.3);
    pose.arc = -1;
    pose.roll += 0.05 + sin(t * 0.45) * 0.04;
    pose.pitch += 0.28 + nod * 0.7;
    pose.smile *= 0.4;
    pose.spark = 0;
    if (yawning && act !== "speak") { pose.mouth = sin((cycle - 6.6) / 2 * PI); pose.round = 1; pose.tilt = 0.5; pose.pitch -= 0.5; }
  } else if (vital === "sleeping") {
    Object.assign(pose, {
      open: 0, arc: -1, gx: 0, gy: 0.3, yaw: 0, pitch: 0.1, roll: 0.15, lean: 0, sink: 1, arms: 1, laptop: 0,
      dots: 0, spark: 0, note: 0, anger: 0, bang: 0, sweat: 0, tear: 0, wave: 0, dim: 1, brow: -0.2, round: 1,
      mouth: 0.07 + sin(t * 1.4) * 0.05, smile: clamp(pose.smile, -0.4, 0.5), tilt: pose.tilt * 0.4, blush: max(0.25, pose.blush * 0.6),
      z: act === "idle" || act === "listen" || act === "music" ? 1 : act === "wait" ? 0.8 : act === "done" || act === "fail" ? 0.6 : 0,
      spin: act === "work" || act === "think" ? 1 : 0
    } satisfies Partial<MascotPose>);
    // 说梦话：右眼睁一条缝
    if (act === "speak") { pose.mouth = 0.2 + max(0, sin(t * 5)) * 0.2; pose.wink = -0.3; }
  }
  return pose;
}

/** 每个参数的跟随速度；没列出的用 9。 */
const rates: Partial<Record<MascotPoseKey, number>> = { open: 26, wink: 22, mouth: 24, gx: 15, gy: 15, iris: 14, sink: 6, arms: 7, laptop: 8, card: 9, dim: 3, roll: 6, yaw: 7, pitch: 7 };

/** 临界阻尼弹簧的精确解：步长再大也不发散，不会来回弹。 */
export class MascotSprings {
  private readonly value: MascotPose;
  private readonly speed: MascotPose;
  constructor(initial: MascotPose) {
    this.value = { ...initial };
    this.speed = Object.fromEntries(mascotPoseKeys.map(key => [key, 0])) as MascotPose;
  }
  step(target: MascotPose, dt: number): MascotPose {
    for (const key of mascotPoseKeys) {
      const rate = rates[key] ?? 9;
      const offset = this.value[key] - target[key];
      const decay = Math.exp(-rate * dt);
      const slope = this.speed[key] + rate * offset;
      this.value[key] = target[key] + (offset + slope * dt) * decay;
      this.speed[key] = (this.speed[key] - rate * slope * dt) * decay;
    }
    return this.value;
  }
}
