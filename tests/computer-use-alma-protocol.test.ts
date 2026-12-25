import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeReply, encodeRequest, nativeFailure, normalizeKeyChord } from "../src/computer/almaProtocol.js";
import type { ComputerImage } from "../src/computer/protocol.js";
import { WindowMirrors } from "../src/computer/windowMirrors.js";

test("commands reach the engine under its own names and parameters", () => {
  const cases: [string, Record<string, unknown>, string, Record<string, unknown>][] = [
    ["click", { pid: 42, ref: "e1", x: 1, y: 2, button: "right", clicks: 2, strategy: "ax" }, "click", { pid: 42, ref: "e1", button: "right", click_count: 2, strategy: "ax" }],
    ["drag", { pid: 42, x1: 1, y1: 2, x2: 3, y2: 4 }, "drag", { pid: 42, start_x: 1, start_y: 2, end_x: 3, end_y: 4 }],
    ["scroll", { ref: "e1", direction: "down", pages: 1.6 }, "scroll", { ref: "e1", direction: "down", pages: 2 }],
    ["scroll", { pid: 42, x: 5, y: 6, direction: "up", pages: 0.2 }, "scroll_at", { pid: 42, x: 5, y: 6, direction: "up", pages: 1 }],
    ["perform_secondary_action", { ref: "e1" }, "perform_secondary_action", { ref: "e1" }],
    ["perform_secondary_action", { ref: "e1", secondary_action: "AXPress" }, "ax_action", { ref: "e1", action: "AXPress" }],
    ["select_text", { ref: "e1", match_text: "目标", prefix: "前" }, "select_text", { ref: "e1", text: "目标", prefix: "前" }],
    ["select_text", { ref: "e1", text: "替换" }, "insert_text", { ref: "e1", text: "替换" }],
    ["select_text", { ref: "e1", location: 0, length: 2 }, "select_range", { ref: "e1", location: 0, length: 2 }],
    ["set_value", { ref: "e1", value: false }, "set_value", { ref: "e1", value: false }],
    ["type", { ref: "e1", text: "a", mode: "append" }, "type", { ref: "e1", text: "a", replace: false }],
    ["type", { ref: "e1", text: "a", mode: "insert" }, "insert_text", { ref: "e1", text: "a" }],
    ["list_apps", { recent_days: 0 }, "apps", {}],
    ["list_apps", { recent_days: 7 }, "list_apps", { days: 7 }],
    ["list_apps", { include_installed: true, bundle_ids: ["a"] }, "list_apps", { include_installed: true, bundle_ids: ["a"] }],
    ["intent", { intent: "play_song", args: { id: "12" } }, "intent", { bundle: "com.netease.163music", intent: "play_song", params: { song_id: "12" } }],
    ["intent", { intent: "compose_mail", args: { to: "a@b.c" } }, "intent", { bundle: "com.apple.mail", intent: "compose", params: { to: "a@b.c" } }],
    ["intent", { url: "https://example.com" }, "open_url", { url: "https://example.com" }],
    ["lens", { mode: "status" }, "lens", {}],
    ["lens", { mode: "off" }, "lens", { enabled: false }]
  ];
  for (const [command, args, native, expected] of cases) assert.deepEqual(encodeRequest(command, args), { cmd: native, args: expected }, `${command} ${JSON.stringify(args)}`);
});

test("observation requests always ask for the complete tree and an image-only read skips the wake-up wait", () => {
  assert.deepEqual(encodeRequest("get_app_state", { pid: 42, window_id: 9, max_depth: 0, out: "/tmp/a.jpg" }).args,
    { pid: 42, window_id: 9, depth: 0, include_screenshot: true, screenshot_max_width: 1280, screenshot_path: "/tmp/a.jpg", wakeup_seconds: 0, disable_diff: true });
  assert.equal(encodeRequest("get_app_state", { pid: 42, no_shot: true }).args.include_screenshot, false);
});

test("X keysym chords use the names the engine parses", () => {
  assert.equal(normalizeKeyChord("Control_L+Shift_R+t"), "ctrl+shift+t");
  assert.equal(normalizeKeyChord("super_r+Prior"), "cmd+pageup");
  assert.equal(normalizeKeyChord("cmd+s"), "cmd+s");
});

const observation = {
  app: { pid: 42, bundle: "test.fixture", name: "Fixture" }, window: { id: 9, title: "窗口", bounds: { x: 100, y: 200, w: 640, h: 400 }, on_current_space: true },
  screenshot: { path: "/tmp/a.jpg", width: 1280, height: 800 }, ax_status: "empty_after_wakeup",
  elements: [{ ref: "e1", role: "AXWindow", bounds: { x: 100, y: 200, w: 640, h: 400 } }],
  visual_refs: [{ ref: "v1", text: "播放", bounds: { x: 200, y: 100, w: 40, h: 20 }, confidence: 1 }]
};

test("recognized text joins the control list in the same screen coordinates", () => {
  const data = decodeReply("get_app_state", {}, observation);
  assert.equal(data.pid, 42); assert.equal(data.windowId, 9); assert.equal(data.bundleId, "test.fixture");
  assert.deepEqual((data.elements as Record<string, unknown>[]).map(({ ref, title, frame }) => ({ ref, title, frame })), [
    { ref: "e1", title: undefined, frame: { x: 100, y: 200, w: 640, h: 400 } },
    { ref: "v1", title: "播放", frame: { x: 200, y: 250, w: 20, h: 10 } }
  ]);
  assert.match(String(data.warning), /^empty_after_wakeup: /u);
});

test("element limits report what was left out, and an image-only read returns no controls", () => {
  const limited = decodeReply("get_app_state", { max_elements: 1 }, observation);
  assert.equal((limited.elements as unknown[]).length, 1); assert.equal(limited.omittedElements, 1);
  const image = decodeReply("get_app_state", { max_depth: 0 }, observation);
  assert.deepEqual(image.elements, []); assert.equal(image.warning, undefined); assert.equal(image.screenshot, "/tmp/a.jpg");
});

test("a minimized window is reported as such instead of as a missing window", () => {
  const data = decodeReply("get_app_state", {}, { ...observation, window: { ...observation.window, minimized: true }, screenshot: undefined, screenshot_error: "window_minimized: left as it is" });
  assert.equal(data.minimized, true); assert.equal(data.screenshot_error, "window_minimized: left as it is");
  assert.equal(decodeReply("get_app_state", {}, observation).minimized, undefined);
});

test("only errors raised before delivery count as not dispatched", () => {
  assert.deepEqual(nativeFailure({ code: "ref_stale", message: "gone" }), { message: "ref_stale: gone", inputNotDispatched: true });
  assert.equal(nativeFailure({ code: "ax_failure", message: "timeout" }).inputNotDispatched, undefined);
  assert.equal(nativeFailure({ code: "input_cancelled", message: "partial" }).inputNotDispatched, undefined);
  assert.equal(nativeFailure({ code: "internal", message: "type_text delivered no text: no key window" }).inputNotDispatched, true);
  for (const code of ["window_unavailable", "ref_target_mismatch"]) assert.equal(nativeFailure({ code, message: "refused" }).inputNotDispatched, true, code);
  assert.equal(nativeFailure({ code: "internal", message: "unexpected" }).inputNotDispatched, undefined);
});

function mirrorFixture() {
  const windows = [{ id: 9, title: "窗口", bounds: { x: 0, y: 0, w: 10, h: 10 }, minimized: false }];
  const sent: { cmd: string; args: Record<string, unknown> }[] = [];
  const image: ComputerImage = { mimeType: "image/jpeg", dataBase64: "/9j/" };
  let captures = 0, captureError: Error | undefined;
  const mirrors = new WindowMirrors(async (cmd, args) => {
    sent.push({ cmd, args });
    if (cmd === "windows") return { windows };
    if (cmd === "pip_status") return { sessions: [], armed: [] };
    return cmd === "pip_close" ? { closed: true } : cmd === "pip_disarm" ? { disarmed: false } : { opened: true };
  }, async () => { if (captureError) throw captureError; captures++; return { image }; });
  return { mirrors, windows, sent, image, captures: () => captures, failCapture: (error: Error) => { captureError = error; } };
}

test("a Desktop mirror keeps the last frame while its window is minimized and belongs to one owner", async () => {
  const f = mirrorFixture(), open = { pid: 42, window_id: 9, external: true, request_id: "a" };
  assert.equal((await f.mirrors.open(open)).state, "open");
  assert.deepEqual((await f.mirrors.frame({ window_id: 9, request_id: "a" })).image, f.image);
  f.windows[0]!.minimized = true;
  assert.deepEqual((await f.mirrors.frame({ window_id: 9, request_id: "a" })).image, f.image);
  assert.equal(f.captures(), 1);
  await assert.rejects(f.mirrors.open({ ...open, request_id: "b" }), /pip_owner_conflict/);
  await assert.rejects(f.mirrors.frame({ window_id: 9, request_id: "b" }), /pip_owner_conflict/);
  await assert.rejects(f.mirrors.open({ ...open, pid: 43 }), /pip_window_identity_changed/);
  assert.equal((await f.mirrors.close({ window_id: 9, request_id: "b" })).closed, 0);
  assert.equal((await f.mirrors.close({ window_id: 9, request_id: "a" })).closed, 1);
  assert.equal(f.sent.some(entry => entry.cmd === "pip_open"), false);
});

test("a mirror armed for minimize shows nothing until the user minimizes the window", async () => {
  const f = mirrorFixture();
  assert.equal((await f.mirrors.open({ pid: 42, window_id: 9, external: true, request_id: "a", on_minimize: true })).state, "armed");
  const waiting = await f.mirrors.frame({ window_id: 9, request_id: "a" });
  assert.equal(waiting.state, "armed"); assert.equal(waiting.image, undefined);
  f.windows[0]!.minimized = true;
  const shown = await f.mirrors.frame({ window_id: 9, request_id: "a" });
  assert.equal(shown.state, "open"); assert.deepEqual(shown.image, f.image);
});

test("a window missing from the application is mirrored only when the engine can still capture it", async () => {
  const f = mirrorFixture(), other = { pid: 42, window_id: 10, external: true, request_id: "a" };
  assert.equal((await f.mirrors.open(other)).state, "open");
  f.failCapture(new Error("capture_window_not_found"));
  await assert.rejects(f.mirrors.open({ ...other, window_id: 11 }), /pip_window_not_found/);
});

test("without Desktop the engine's own floating window is used, and only its owner closes it", async () => {
  const f = mirrorFixture();
  await f.mirrors.open({ pid: 42, window_id: 9, request_id: "a", close_on_disconnect: true });
  assert.deepEqual(f.sent.at(-1), { cmd: "pip_open", args: { pid: 42, window_id: 9, close_on_disconnect: true } });
  await assert.rejects(f.mirrors.open({ pid: 42, window_id: 9, request_id: "b" }), /pip_owner_conflict/);
  assert.equal((await f.mirrors.close({ all: true, request_id: "b" })).closed, 0);
  assert.equal((await f.mirrors.close({ all: true, request_id: "a" })).closed, 1);
});
