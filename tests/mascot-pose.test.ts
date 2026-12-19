/**
 * 人物姿势的样例：桌面端（mascot/pose.ts）和 iOS（MascotPose.swift）各有一份实现，两边都对照 tests/fixtures/mascot-pose.json。
 * 有意改动公式时用 `UPDATE_MASCOT_POSE=1 node scripts/run-tests.mjs mascot-pose.test.ts` 重新生成，再同步改 iOS 一侧。
 */
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { test } from "node:test";
import { MascotActor } from "../src/desktop/renderer/src/mascot/actor.js";
import { composeMascotPose, mascotPoseKeys, MascotSprings, type MascotPose, type MascotState } from "../src/desktop/renderer/src/mascot/pose.js";

const vitals = ["awake", "tired", "sleepy", "sleeping"] as const;
const acts = ["idle", "listen", "music", "think", "speak", "work", "wait", "done", "fail"] as const;
const moods = ["calm", "content", "happy", "excited", "shy", "surprised", "nervous", "annoyed", "low", "upset"] as const;

const round = (pose: MascotPose): Record<string, number> => Object.fromEntries(mascotPoseKeys.map((key) => [key, Math.round(pose[key] * 1e5) / 1e5 || 0]));

test("姿势与样例一致", async () => {
  const states: MascotState[] = [
    ...vitals.flatMap((vital) => acts.map((act) => ({ vital, act, mood: "calm" as const }))),
    ...moods.flatMap((mood) => [{ vital: "awake" as const, act: "idle" as const, mood }, { vital: "sleeping" as const, act: "idle" as const, mood }, { vital: "tired" as const, act: "work" as const, mood }])
  ];
  const cases = states.flatMap((state) => [0.4, 7.5].map((time) => ({ ...state, time, pose: round(composeMascotPose(state, time)) })));
  const springs = new MascotSprings(composeMascotPose({ vital: "awake", act: "idle", mood: "calm" }, 0));
  const target = composeMascotPose({ vital: "sleeping", act: "idle", mood: "calm" }, 0);
  springs.step(target, 0.03);
  const expected = { cases, spring: round(springs.step(target, 0.1)) };
  const file = new URL("fixtures/mascot-pose.json", import.meta.url);
  if (process.env.UPDATE_MASCOT_POSE === "1") await writeFile(file, `{"spring":${JSON.stringify(expected.spring)},"cases":[\n${cases.map((item) => JSON.stringify(item)).join(",\n")}\n]}\n`);
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), expected);
});

test("点一下只做反应，不改变状态；睡醒打个哈欠；减弱动态效果时画面不动", () => {
  const actor = new MascotActor(0, () => 0.5);
  const run = (state: MascotState, from: number, seconds: number): MascotPose => {
    let pose: MascotPose | undefined;
    for (let now = from; now < from + seconds; now += 0.03) pose = { ...actor.frame(state, now, 0.03, false).pose };
    return pose!;
  };
  const awake: MascotState = { vital: "awake", act: "idle", mood: "calm" };
  const asleep: MascotState = { ...awake, vital: "sleeping" };
  run(awake, 0, 1);
  actor.tap("awake", 1);
  assert.ok(run(awake, 1, 0.6).smile > 0.5, "醒着点一下会笑");
  assert.ok(run(awake, 1.6, 2.4).smile < 0.1, "笑完恢复");
  run(asleep, 4, 2);
  actor.tap("sleeping", 6);
  assert.ok(run(asleep, 6, 1).wink < -0.3, "睡着点一下睁一只眼");
  assert.ok(Math.abs(run(asleep, 7, 3).wink) < 0.01, "看完接着睡");
  assert.ok(run(awake, 10, 0.9).mouth > 0.7, "醒来先打哈欠");
  const still = new MascotActor(3);
  assert.deepEqual({ ...still.frame(awake, 10, 0.03, true).pose }, { ...still.frame(awake, 25, 0.03, true).pose });
});
