import { test as nativeTest } from "node:test";
import { spawnSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
import { NativeProcessDriver } from "../src/computer/nativeDriver.js";

const test = (name: string, run: () => void | Promise<void>) => nativeTest(name, { skip: process.env.BINY_TEST_COMPUTER_UI !== "1" }, run);

test("native daemon feeds the settings surface with live diagnostics", async () => {
  const driver = new NativeProcessDriver(() => {}, {
    binaryPath: new URL("../out/native/computer-use", import.meta.url).pathname
  });
  try {
    const reply = await driver.diagnostics();
    const data = reply.data as { accessibility?: string; screenRecording?: string; version?: string; uptime?: number };
    assert.equal(typeof data.version, "string", "doctor must report a version for the helper row");
    assert.equal(typeof data.uptime, "number", "doctor must report uptime for the helper row");
    assert.ok(["granted", "denied"].includes(data.accessibility ?? ""), "accessibility state drives the permission grid");
    assert.ok(["granted", "denied"].includes(data.screenRecording ?? ""), "screen recording state drives the permission grid");

    const list = await driver.list("settings-e2e", undefined);
    const apps = (list.data as { apps?: { name: string; running: boolean }[] }).apps ?? [];
    assert.ok(apps.length > 0, "settings app list must render at least one running app");
    assert.ok(apps.every(app => typeof app.name === "string" && app.name.length > 0), "every app row needs a label");
  } finally {
    await driver.dispose();
  }
});

test("observe returns a decodable frame so the preview pump has something to paint", async () => {
  const driver = new NativeProcessDriver(() => {}, {
    binaryPath: new URL("../out/native/computer-use", import.meta.url).pathname
  });
  try {
    const listed = await driver.list("pip-e2e", undefined);
    const apps = (listed.data as { apps?: { name: string; pid: number }[] }).apps ?? [];
    assert.ok(apps.length > 0, "need at least one running app to observe");
    const reply = await driver.observe("pip-e2e", { pid: apps[0].pid } as never);
    const images = reply.images ?? [];
    assert.equal(images.length, 1, "observe must hand back exactly one frame for the preview window");
    const frame = images[0] as { mimeType: string; dataBase64: string };
    assert.equal(frame.mimeType, "image/jpeg");
    assert.ok(frame.dataBase64.startsWith("/9j/"), "frame must be a real jpeg, not a placeholder");
  } finally {
    await driver.dispose();
  }
});

function ensureScratchDocument(): string {
  const path = `/tmp/biny-cu-fixture-${process.pid}-${Date.now()}.txt`;
  writeFileSync(path, "fixture");
  spawnSync("open", ["-a", "TextEdit", path]);
  spawnSync("sleep", ["1.8"]);
  return path.split("/").pop()!;
}

function closeScratchDocument(name: string): void {
  spawnSync("osascript", ["-e",
    `tell application "System Events" to tell process "TextEdit" to perform action "AXPress" of (first button of window "${name}")`]);
  rmSync(`/tmp/${name}`, { force: true });
}

test("set_value writes through the accessibility API and reads back", async () => {
  const driver = new NativeProcessDriver(() => {}, {
    binaryPath: new URL("../out/native/computer-use", import.meta.url).pathname
  });
  const scratchName = ensureScratchDocument();
  try {
    const listed = await driver.list("value-e2e", undefined);
    const apps = (listed.data as { apps?: { name: string; pid: number }[] }).apps ?? [];
    const target = apps.find(app => /TextEdit|文本编辑/i.test(app.name));
    if (!target) return;
    const snapshot = await driver.observe("value-e2e", { pid: target.pid } as never);
    const elements = (snapshot.data as { elements?: { element_token?: string; role?: string; value?: string }[] }).elements ?? [];
    const area = elements.find(element => element.role === "AXTextArea");
    assert.ok(area?.element_token, "需要一个可编辑文本区");

    const marker = `ax-write-${Date.now()}`;
    const written = await driver.actRaw("set_value", { ref: area.element_token, value: marker });
    assert.ok(!written.errorCode, `set_value 不应报错：${written.errorCode ?? ""}`);

    const after = await driver.observe("value-e2e", { pid: target.pid } as never);
    const reread = ((after.data as { elements?: { role?: string; value?: string }[] }).elements ?? [])
      .find(element => element.role === "AXTextArea")?.value;
    assert.equal(reread, marker, "写进去的值必须能从 AX 树读回来");
  } finally {
    await driver.dispose();
    closeScratchDocument(scratchName);
  }
});

test("the in-product act path reaches the verbs beyond the original four", async () => {
  const driver = new NativeProcessDriver(() => {}, {
    binaryPath: new URL("../out/native/computer-use", import.meta.url).pathname
  });
  const scratchName = ensureScratchDocument();
  try {
    const listed = await driver.list("act-e2e", undefined);
    const apps = (listed.data as { apps?: { name: string; pid: number }[] }).apps ?? [];
    const target = apps.find(app => /TextEdit|文本编辑/i.test(app.name));
    if (!target) return;

    const snapshot = await driver.observe("act-e2e", { pid: target.pid } as never);
    const elements = (snapshot.data as { elements?: { element_token?: string; role?: string; value?: string }[] }).elements ?? [];
    const area = elements.find(element => element.role === "AXTextArea");
    assert.ok(area?.element_token, "需要一个可编辑文本区");

    const marker = `act-set-${Date.now()}`;
    const written = await driver.act("act-e2e", { action: "set_value", elementToken: area.element_token, value: marker } as never);
    assert.ok(!written.errorCode, `act(set_value) 不应报错：${written.errorCode ?? ""}`);

    const after = await driver.observe("act-e2e", { pid: target.pid } as never);
    const reread = ((after.data as { elements?: { role?: string; value?: string }[] }).elements ?? [])
      .find(element => element.role === "AXTextArea")?.value;
    assert.equal(reread, marker, "产品内动作写进去的值必须能从 AX 树读回来");
  } finally {
    await driver.dispose();
    closeScratchDocument(scratchName);
  }
});

test("every daemon command answers in the shape its caller parses", async () => {
  const driver = new NativeProcessDriver(() => {}, {
    binaryPath: new URL("../out/native/computer-use", import.meta.url).pathname
  });
  try {
    const doctor = (await driver.diagnostics()).data as Record<string, unknown>;
    for (const key of ["accessibility", "screenRecording", "version", "uptime", "focusGuard"]) {
      assert.ok(key in doctor, `doctor 必须给出 ${key}`);
    }

    const apps = ((await driver.list("contract", undefined)).data.apps ?? []) as { pid?: unknown; name?: unknown; running?: unknown; bundleId?: unknown; lastUsed?: unknown }[];
    assert.ok(apps.some(app => app.running === true), "至少要有一个运行中的应用");
    for (const app of apps) {
      assert.equal(typeof app.name, "string");
      assert.equal(typeof app.running, "boolean");
      if ("bundleId" in app) assert.ok(typeof app.bundleId === "string" && app.bundleId.length > 0, "bundleId 要么缺席，要么非空——空串会让整份列表解析失败");
      if (app.running === true) assert.equal(typeof app.pid, "number", "运行中的必须有 pid");
      else assert.equal(app.pid, undefined, "没在运行的不该有 pid");
    }

    const target = apps.find(app => /TextEdit|文本编辑/i.test(String(app.name)));
    if (!target) return;

    const observation = await driver.observe("contract", { pid: target.pid as number } as never);
    const capture = observation.data as Record<string, unknown>;
    for (const key of ["pid", "window_id", "capture_id", "screenshot_width", "screenshot_height", "screenshot_frame_valid", "elements"]) {
      assert.ok(key in capture, `observe 必须给出 ${key}`);
    }
    assert.equal(capture.screenshot_frame_valid, true);

    const element = ((capture.elements ?? []) as { element_token?: string; role?: string }[])[0];
    assert.ok(element?.element_token, "元素必须带可引用的 token");

    const editable = ((capture.elements ?? []) as { element_token?: string; role?: string }[])
      .find(entry => entry.role === "AXTextArea" || entry.role === "AXTextField");

    const acts: [string, Record<string, unknown>][] = [
      ["click", { elementToken: element.element_token }],
      ["press_key", { key: "Return" }],
      ["drag", { x1: 200, y1: 300, x2: 220, y2: 300 }],
      ["perform_secondary_action", { elementToken: element.element_token }]
    ];
    if (editable?.element_token) {
      acts.push(
        ["type_text", { elementToken: editable.element_token, text: "c" }],
        ["scroll", { elementToken: editable.element_token, direction: "down", amount: 1 }],
        ["set_value", { elementToken: editable.element_token, value: "contract" }],
        ["select_text", { elementToken: editable.element_token, location: 0, length: 0 }]
      );
    }
    for (const [action, extra] of acts) {
      const reply = await driver.act("contract", { action, ...extra } as never);
      assert.ok(!reply.errorCode, `${action} 不应报错：${reply.errorCode ?? ""}`);
      assert.ok(Object.keys(reply.data).length > 0, `${action} 必须回一个确认体`);
    }

    const grant = (await driver.grantAccessibility()).data as Record<string, unknown>;
    assert.ok(["granted", "denied"].includes(grant.accessibility as string), "grant 必须回报辅助功能状态");
    assert.equal(typeof grant.prompted, "boolean");

    const launched = await driver.launchApp("com.apple.TextEdit");
    assert.equal(typeof (launched.data as { pid?: unknown }).pid, "number");
    assert.equal(((await driver.captureScreen()).images ?? []).length, 1);
  } finally {
    await driver.dispose();
  }
});

test("type_text says so when the keystrokes were probably dropped", async () => {
  const driver = new NativeProcessDriver(() => {}, {
    binaryPath: new URL("../out/native/computer-use", import.meta.url).pathname
  });
  try {
    const listed = await driver.list("warn-e2e", undefined);
    const apps = (listed.data as { apps?: { name: string; pid: number; running?: boolean }[] }).apps ?? [];
    let warned: string | undefined;
    for (const app of apps.slice(0, 8)) {
      const observed = await driver.observe("warn-e2e", { pid: app.pid } as never).catch(() => undefined);
      if (!observed) continue;
      const reply = await driver.actRaw("type_text", { text: "x", pid: app.pid });
      const data = reply.data as { typed?: number; warning?: string };
      if (data.warning) { warned = data.warning; break; }
    }
    if (!warned) return;
    assert.match(warned, /keystrokes_may_be_dropped/, "警告要带可判别的错误码");
    assert.match(warned, /重新观察|别把它当成写进去了/, "警告要给出下一步，而不只是说坏了");
  } finally {
    await driver.dispose();
  }
});

test("the daemon matches the reference on screenshot width, focus reporting and click actions", async () => {
  const driver = new NativeProcessDriver(() => {}, {
    binaryPath: new URL("../out/native/computer-use", import.meta.url).pathname
  });
  try {
    const listed = await driver.list("align-e2e", undefined);
    const apps = (listed.data as { apps?: { name: string; pid: number }[] }).apps ?? [];
    const target = apps.find(app => /TextEdit|文本编辑/i.test(app.name)) ?? apps[0];
    const observed = await driver.observe("align-e2e", { pid: target.pid } as never);
    const data = observed.data as { screenshot_width?: number; elements?: { element_token?: string; role?: string; focused?: boolean }[] };

    assert.equal(data.screenshot_width, 1280, "截图宽度应与参照一致");

    const elements = data.elements ?? [];
    assert.ok(elements.every(entry => entry.focused === undefined || entry.focused === true), "focused 只在该元素确实聚焦时出现");

    const area = elements.find(entry => entry.role === "AXTextArea" || entry.role === "AXButton");
    if (area?.element_token) {
      const clicked = await driver.act("align-e2e", { action: "click", elementToken: area.element_token } as never);
      assert.ok(!clicked.errorCode, `点击不应报错：${clicked.errorCode ?? ""}`);
    }
  } finally {
    await driver.dispose();
  }
});

test("the daemon socket is keyed by the binary, not the working directory", () => {
  const binary = new URL("../out/native/computer-use", import.meta.url).pathname;
  const socketOf = () => (new NativeProcessDriver(() => {}, { binaryPath: binary }) as unknown as { socketPath: string }).socketPath;

  const original = process.cwd();
  const first = socketOf();
  try {
    process.chdir("/tmp");
    assert.equal(socketOf(), first, "换目录不该换 socket —— 否则会起第二个 daemon");
  } finally {
    process.chdir(original);
  }

  assert.match(first, /Application Support\/biny\/biny-computer-use-[0-9a-f]{8}\.sock$/);
  const other = new NativeProcessDriver(() => {}, { binaryPath: "/bin/echo" }) as unknown as { socketPath: string };
  assert.notEqual(other.socketPath, first);
});

test("list_apps offers apps that are not running, because those are the ones to launch", async () => {
  const driver = new NativeProcessDriver(() => {}, {
    binaryPath: new URL("../out/native/computer-use", import.meta.url).pathname
  });
  try {
    const reply = await driver.list("apps-e2e", undefined);
    const apps = (reply.data as { apps: { name: string; bundleId?: string; pid?: number; running?: boolean; lastUsed?: string }[] }).apps;

    assert.ok(apps.length > 0);
    for (const app of apps) assert.ok(app.bundleId, `${app.name} 缺 bundleId，launch_app 用不了`);
    assert.equal(new Set(apps.map(app => app.bundleId)).size, apps.length, "bundleId 不能重复");

    for (const app of apps.filter(entry => entry.running)) assert.equal(typeof app.pid, "number");
    for (const app of apps.filter(entry => !entry.running)) {
      assert.equal(app.pid, undefined, "没在运行的不该有 pid");
      assert.match(app.lastUsed ?? "", /^\d{4}-\d{2}-\d{2}T/, "没在运行的要带最后使用时间");
    }
  } finally {
    await driver.dispose();
  }
});

test("a window id can be discovered, requested, and comes back as the window captured", async () => {
  const driver = new NativeProcessDriver(() => {}, {
    binaryPath: new URL("../out/native/computer-use", import.meta.url).pathname
  });
  try {
    const listed = await driver.list("win-e2e", undefined);
    const apps = (listed.data as { apps: { name: string; pid?: number }[] }).apps;
    const target = apps.find(app => typeof app.pid === "number");
    assert.ok(target?.pid, "至少要有一个运行中的应用");

    const scoped = await driver.list("win-e2e", target.pid);
    const windows = (scoped.data as { apps: { windows?: { window_id: number; frame: { w: number } }[] }[] }).apps[0]?.windows ?? [];
    for (const window of windows) assert.ok(Number.isInteger(window.window_id) && window.window_id > 0, "窗口号必须是真编号");

    if (windows.length === 0) return;

    for (const window of windows) {
      const observed = await driver.observe("win-e2e", { pid: target.pid!, windowId: String(window.window_id) } as never);
      const data = observed.data as { window_id?: number };
      assert.equal(data.window_id, window.window_id, `指定的窗口没有被真正使用（请求 ${window.window_id}，回报 ${data.window_id}）`);
    }

    const fallback = await driver.observe("win-e2e", { pid: target.pid! } as never);
    const fallbackId = (fallback.data as { window_id?: number }).window_id;
    assert.ok(Number.isInteger(fallbackId) && fallbackId! > 0);
    assert.notEqual(fallbackId, target.pid, "windowId 不能是 pid 冒充的");
  } finally {
    await driver.dispose();
  }
});

test("the daemon answers status, and raise reports honestly when it cannot come forward", async () => {
  const driver = new NativeProcessDriver(() => {}, {
    binaryPath: new URL("../out/native/computer-use", import.meta.url).pathname
  });
  const call = (cmd: string, args: Record<string, unknown> = {}) =>
    (driver as unknown as { call: (c: string, a: unknown) => Promise<{ data: Record<string, unknown> }> }).call(cmd, args);
  try {
    const status = (await call("status")).data;
    assert.equal(typeof status.helperPresent, "boolean");
    assert.equal(typeof status.uptimeSeconds, "number");
    assert.ok(Number(status.idleSeconds) > 0, "要能看出还剩多久自退");
    assert.ok(String(status.socket).endsWith(".sock"));

    const listed = await driver.list("raise-e2e", undefined);
    const target = (listed.data as { apps: { pid?: number }[] }).apps.find(app => typeof app.pid === "number");
    if (target?.pid) {
      const raised = (await call("raise", { pid: target.pid, window_id: 99999999 })).data;
      assert.equal(raised.raised, target.pid);
      assert.match(String(raised.warning ?? ""), /window_not_found/, "没找到窗口就要说，别让调用方以为提上来了");
    }
  } finally {
    await driver.dispose();
  }
});

test("a second driver shares the running daemon, so refs outlive the call that made them", async () => {
  const binaryPath = new URL("../out/native/computer-use", import.meta.url).pathname;
  const first = new NativeProcessDriver(() => {}, { binaryPath });
  const second = new NativeProcessDriver(() => {}, { binaryPath });
  try {
    const listed = await first.list("share-a", undefined);
    const target = (listed.data as { apps: { pid?: number; windowId?: number }[] }).apps.find(app => typeof app.pid === "number");
    assert.ok(target?.pid, "至少要有一个运行中的应用");

    const observed = await first.daemonCommand("get_app_state", { pid: target.pid, max_elements: 0 });
    const elements = (observed.data as { elements?: { element_token?: string }[] }).elements ?? [];
    const ref = elements.find(element => element.element_token)?.element_token;
    if (!ref) return;

    await assert.rejects(
      () => second.daemonCommand("press", { pid: target.pid, ref, key: "NoSuchKey" }),
      error => /unknown_press_key/.test(String(error)) && !/element_ref_not_observed/.test(String(error))
    );
  } finally {
    await first.dispose().catch(() => undefined);
    await second.dispose().catch(() => undefined);
  }
});

test("a pixel click reports the button and the number of clicks it dispatched", async () => {
  const driver = new NativeProcessDriver(() => {}, {
    binaryPath: new URL("../out/native/computer-use", import.meta.url).pathname
  });
  try {
    const listed = await driver.list("click-e2e", undefined);
    const apps = (listed.data as { apps: { pid?: number }[] }).apps;
    const target = apps.find(app => typeof app.pid === "number");
    if (!target?.pid) return;
    const observed = await driver.observe("click-e2e", { pid: target.pid } as never);
    const frame = (observed.data as { elements?: { role?: string; frame?: { x: number; y: number } }[] }).elements?.find(e => e.frame)?.frame;
    if (!frame) return;
    const x = frame.x + 5, y = frame.y + 5;
    const single = await driver.actRaw("click", { pid: target.pid, x, y, coord_space: "screen", clicks: 1 });
    assert.equal((single.data as { clicks?: number }).clicks, 1);
    const double = await driver.actRaw("click", { pid: target.pid, x, y, coord_space: "screen", clicks: 2, button: "left" });
    assert.equal((double.data as { clicks?: number }).clicks, 2, "双击要如实回报 2 —— 它靠 clickState 序列实现，不是发两次单击");
  } finally {
    await driver.dispose();
  }
});

test("no_shot skips the capture and still returns the tree", async () => {
  const driver = new NativeProcessDriver(() => {}, {
    binaryPath: new URL("../out/native/computer-use", import.meta.url).pathname
  });
  try {
    const listed = await driver.list("noshot-e2e", undefined);
    const apps = (listed.data as { apps: { pid?: number }[] }).apps;
    let target: { pid?: number } | undefined;
    for (const app of apps) {
      if (typeof app.pid !== "number") continue;
      const scoped = await driver.list("noshot-e2e", app.pid);
      const windows = (scoped.data as { apps: { windows?: unknown[] }[] }).apps[0]?.windows ?? [];
      if (windows.length) { target = app; break; }
    }
    if (!target?.pid) return;

    const full = await driver.daemonCommand("get_app_state", { pid: target.pid, max_elements: 40 });
    const lean = await driver.daemonCommand("get_app_state", { pid: target.pid, max_elements: 40, no_shot: true });
    const fullData = full.data as { elements?: unknown[] };
    const leanData = lean.data as { elements?: unknown[] };

    assert.ok(full.images.length > 0, "默认要截图");
    assert.equal(lean.images.length, 0, "no_shot 不该有截图");
    assert.ok((leanData.elements?.length ?? 0) > 0, "树照常要回来");
    assert.equal(leanData.elements?.length, fullData.elements?.length, "跳截图不该改变读到的结构");
  } finally {
    await driver.dispose();
  }
});

test("click honours the strategy it was given, and refuses the impossible combinations", async () => {
  const driver = new NativeProcessDriver(() => {}, {
    binaryPath: new URL("../out/native/computer-use", import.meta.url).pathname
  });
  try {
    const listed = await driver.list("strategy-e2e", undefined);
    const apps = (listed.data as { apps: { pid?: number }[] }).apps;
    const target = apps.find(app => typeof app.pid === "number");
    if (!target?.pid) return;
    const observed = await driver.observe("strategy-e2e", { pid: target.pid } as never);
    const elements = (observed.data as { elements?: { element_token?: string; role?: string; frame?: unknown }[] }).elements ?? [];
    const ref = elements.find(element => element.element_token && element.frame)?.element_token;
    if (!ref) return;

    await assert.rejects(
      () => driver.actRaw("click", { pid: target.pid, x: 10, y: 10, strategy: "ax" }),
      /strategy_ax_needs_ref/
    );

    await assert.rejects(
      () => driver.actRaw("click", { pid: target.pid, ref, strategy: "ax", clicks: 2 }),
      /ax_cannot_express_this_click/
    );

    const physical = await driver.actRaw("click", { pid: target.pid, ref, strategy: "physical" });
    assert.equal((physical.data as { route?: string }).route, "physical");

    const auto = await driver.actRaw("click", { pid: target.pid, ref, clicks: 2 });
    assert.equal((auto.data as { route?: string }).route, "physical", "双击 AX 表达不了，auto 应当退到物理并如实回报");
  } finally {
    await driver.dispose();
  }
});

test("lens reports its state and toggles", async () => {
  const driver = new NativeProcessDriver(() => {}, {
    binaryPath: new URL("../out/native/computer-use", import.meta.url).pathname
  });
  try {
    const on = (await driver.daemonCommand("lens", { mode: "on" })).data as { enabled?: boolean };
    assert.equal(on.enabled, true);
    const off = (await driver.daemonCommand("lens", { mode: "off" })).data as { enabled?: boolean };
    assert.equal(off.enabled, false);
    const toggled = (await driver.daemonCommand("lens", { mode: "toggle" })).data as { enabled?: boolean };
    assert.equal(toggled.enabled, true, "从关到开");
    const back = (await driver.daemonCommand("lens", { mode: "toggle" })).data as { enabled?: boolean };
    assert.equal(back.enabled, false, "再 toggle 应翻回");
    await driver.daemonCommand("lens", { mode: "on" });
  } finally {
    await driver.dispose();
  }
});

test("a page is the real viewport/content ratio, and scrolling one page moves that far", async () => {
  const driver = new NativeProcessDriver(() => {}, {
    binaryPath: new URL("../out/native/computer-use", import.meta.url).pathname
  });
  const position = async (pid: number): Promise<number> =>
    ((await driver.daemonCommand("scroll", { pid, direction: "down", pages: 0 })).data as { from?: number }).from ?? -1;
  try {
    const listed = await driver.list("page-e2e", undefined);
    const apps = (listed.data as { apps: { pid?: number }[] }).apps;
    for (const app of apps) {
      if (typeof app.pid !== "number") continue;
      const warm = await driver.daemonCommand("scroll", { pid: app.pid, direction: "down", pages: 1 });
      const data = warm.data as { route?: string; unit?: string; fraction?: number };
      if (data.route !== "ax" || data.unit !== "pages") continue;

      const fraction = data.fraction ?? 0;
      assert.ok(fraction > 0 && fraction < 0.5, `一页应当是范围的一小部分，实测 ${fraction}`);
      const before = await position(app.pid);
      await driver.daemonCommand("scroll", { pid: app.pid, direction: "down", pages: 1 });
      const after = await position(app.pid);
      if (after <= before) return;
      assert.ok(Math.abs((after - before) - fraction) < fraction * 0.25,
        `滚一页应移动一个 fraction：回执 ${fraction.toFixed(4)}，实测 ${(after - before).toFixed(4)}`);
      return;
    }
  } finally {
    await driver.dispose();
  }
});

test("doctor distinguishes a per-pid event tap from a session one", async () => {
  const driver = new NativeProcessDriver(() => {}, {
    binaryPath: new URL("../out/native/computer-use", import.meta.url).pathname
  });
  try {
    const doc = (await driver.daemonCommand("doctor")).data as { accessibility?: string; focusTap?: string };
    assert.equal(doc.accessibility, "granted", "本用例需要辅助功能权限");
    assert.match(doc.focusTap ?? "", /^(per-pid|session-only|intermittent\(per-pid \d\/3\)|none)$/, `focusTap 取值应可判别：${doc.focusTap ?? "缺失"}`);
  } finally {
    await driver.dispose();
  }
});

test("intent refuses unknown names and URLs with no handler", async () => {
  const driver = new NativeProcessDriver(() => {}, {
    binaryPath: new URL("../out/native/computer-use", import.meta.url).pathname
  });
  try {
    await assert.rejects(
      () => driver.daemonCommand("intent", { intent: "no_such_intent" }),
      error => /unknown_intent/.test(String(error)) && /play_song/.test(String(error)),
      "未知意图应当把可用项列出来"
    );
    await assert.rejects(
      () => driver.daemonCommand("intent", { intent: "open_url", url: "binycu-nonexistent-scheme://x" }),
      /intent_no_handler/
    );
  } finally {
    await driver.dispose();
  }
});

test("observing an unknown bundle fails as not-installed rather than not-found", async () => {
  const driver = new NativeProcessDriver(() => {}, {
    binaryPath: new URL("../out/native/computer-use", import.meta.url).pathname
  });
  try {
    await assert.rejects(
      () => driver.daemonCommand("get_app_state", { bundle: "com.biny.definitely-not-installed", max_elements: 5 }),
      /app_not_installed/
    );
  } finally {
    await driver.dispose();
  }
});

test("appshot reports the frontmost app and refuses a malformed hotkey", async () => {
  const driver = new NativeProcessDriver(() => {}, {
    binaryPath: new URL("../out/native/computer-use", import.meta.url).pathname
  });
  try {
    const front = (await driver.daemonCommand("appshot_frontmost")).data as { pid?: number; bundleId?: string };
    assert.ok(Number.isInteger(front.pid) && front.pid! > 0, "应当报出前台应用的 pid");
    assert.notEqual(front.bundleId, "com.biny.computer-use", "不该把自己当前台");

    await assert.rejects(
      () => driver.daemonCommand("appshot_monitor_start", { hotkey: "Ctrl+NotAKey" }),
      /invalid_hotkey/
    );

    const status = (await driver.daemonCommand("appshot_status")).data as { armed?: boolean; live?: boolean; eventsSeen?: number };
    assert.equal(typeof status.armed, "boolean");
    assert.equal(typeof status.eventsSeen, "number", "要把收到的事件数暴露出来，否则『装了没反应』无从判断");
  } finally {
    await driver.dispose();
  }
});

test("an armed appshot hotkey fires when its chord is dispatched", async () => {
  const driver = new NativeProcessDriver(() => {}, {
    binaryPath: new URL("../out/native/computer-use", import.meta.url).pathname
  });
  try {
    const armed = (await driver.daemonCommand("appshot_monitor_start", { hotkey: "Ctrl+Alt+Cmd+Shift+M" })).data as { armed?: boolean };
    assert.equal(armed.armed, true, "会话 tap 建不起来时这里会失败 —— 那是环境问题，不是逻辑问题");

    const before = (await driver.daemonCommand("appshot_status")).data as { eventsSeen?: number };
    await driver.daemonCommand("press_key", { pid: process.pid, key: "ctrl+alt+cmd+shift+m", global: true });

    let sawEvent = false, capturePath = "";
    const deadline = Date.now() + 12_000;
    while (Date.now() < deadline) {
      const now = (await driver.daemonCommand("appshot_status")).data as { eventsSeen?: number; lastCapture?: string };
      sawEvent = sawEvent || (now.eventsSeen ?? 0) > (before.eventsSeen ?? 0);
      capturePath = now.lastCapture ?? "";
      if (sawEvent && capturePath.endsWith(".jpg")) break;
      await new Promise(resolve => setTimeout(resolve, 400));
    }
    assert.ok(sawEvent, "tap 应当收到那次按键");
    assert.ok(capturePath.endsWith(".jpg"), `热键应当触发一次抓取并留下文件（实际 lastCapture=${JSON.stringify(capturePath)}）`);
  } finally {
    await driver.daemonCommand("appshot_monitor_stop").catch(() => undefined);
    await driver.dispose();
  }
});

test("the daemon answers version and prints usage for an unknown subcommand", () => {
  const binary = new URL("../out/native/computer-use", import.meta.url).pathname;
  const version = spawnSync(binary, ["version"], { encoding: "utf8" });
  assert.equal(version.status, 0);
  assert.match(version.stdout.trim(), /^native-\d+$/);

  const bogus = spawnSync(binary, ["definitely-not-a-subcommand"], { encoding: "utf8" });
  assert.notEqual(bogus.status, 0, "未知子命令应当非零退出");
  assert.match(bogus.stderr, /unknown subcommand/);
  assert.match(bogus.stdout, /用法:/, "要告诉用户正确的用法，而不是什么都不说");
});

test("an empty accessibility tree is retried, and says so when it stays empty", async () => {
  const driver = new NativeProcessDriver(() => {}, {
    binaryPath: new URL("../out/native/computer-use", import.meta.url).pathname
  });
  try {
    const listed = await driver.list("wake-e2e", undefined);
    const apps = (listed.data as { apps: { pid?: number; name?: string }[] }).apps;
    for (const app of apps) {
      if (typeof app.pid !== "number") continue;
      const data = (await driver.daemonCommand("get_app_state", {
        pid: app.pid, no_shot: true, max_elements: 40, interactive_only: false
      })).data as { elements?: { role?: string }[]; wakeupAttempts?: number; warning?: string };
      const meaningful = (data.elements ?? []).filter(element => element.role !== "AXWindow");
      if (meaningful.length > 0) continue;
      assert.ok((data.wakeupAttempts ?? 0) > 0, `${app.name} 的树是空的，应当尝试唤醒`);
      assert.match(data.warning ?? "", /empty_after_wakeup/, "重试后仍为空要说清楚，别让调用方以为该再试");
      return;
    }
  } finally {
    await driver.dispose();
  }
});

test("daemon fields survive the screenshot path, which rebuilds the reply", async () => {
  const driver = new NativeProcessDriver(() => {}, {
    binaryPath: new URL("../out/native/computer-use", import.meta.url).pathname
  });
  try {
    const listed = await driver.list("shape-e2e", undefined);
    const apps = (listed.data as { apps: { pid?: number }[] }).apps;
    const target = apps.find(app => typeof app.pid === "number");
    if (!target?.pid) return;

    const withShot = (await driver.daemonCommand("get_app_state", { pid: target.pid, max_elements: 30 })).data as Record<string, unknown>;
    const noShot = (await driver.daemonCommand("get_app_state", { pid: target.pid, no_shot: true, max_elements: 30 })).data as Record<string, unknown>;

    assert.ok(withShot.screenshot_width !== undefined, "带截图时应当带上截图尺寸");
    assert.equal("screenshot" in withShot, false, "daemon 的临时截图路径不该泄漏出去");
    const tokenOf = (data: Record<string, unknown>) =>
      (data.elements as { element_token?: string; ref?: string }[] | undefined)?.map(element => element.element_token ?? element.ref);
    assert.deepEqual(tokenOf(withShot), tokenOf(noShot), "带不带截图，元素引用都该在、且对得上");
    assert.ok((tokenOf(noShot)?.length ?? 0) > 0, "no_shot 也必须给引用 —— 否则行集没有 ref，点了没用");
  } finally {
    await driver.dispose();
  }
});

test("type can insert at the cursor instead of replacing the whole value", async () => {
  const scratch = `/tmp/biny-cu-insert-test-${process.pid}-${Date.now()}.txt`;
  const scratchName = scratch.split("/").pop()!;
  writeFileSync(scratch, "AAAABBBB");
  spawnSync("open", ["-a", "TextEdit", scratch]);
  await new Promise(resolve => setTimeout(resolve, 2000));

  const driver = new NativeProcessDriver(() => {}, {
    binaryPath: new URL("../out/native/computer-use", import.meta.url).pathname
  });
  const pid = Number(spawnSync("pgrep", ["-f", "TextEdit$"], { encoding: "utf8" }).stdout.trim().split("\n")[0]);
  try {
    assert.ok(pid > 0, "TextEdit 应当起来了");
    type El = { element_token?: string; ref?: string; role?: string; value?: unknown };
    let ref = "", areaValue = "";
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const observed = await driver.daemonCommand("get_app_state", { pid, no_shot: true, max_elements: 40 });
      const elements = (observed.data as { elements?: El[] }).elements ?? [];
      const area = elements.find(element => element.role === "AXTextArea" && String(element.value ?? "") === "AAAABBBB");
      ref = area?.element_token ?? area?.ref ?? "";
      areaValue = String(area?.value ?? "");
      if (ref) break;
      await new Promise(resolve => setTimeout(resolve, 400));
    }
    assert.ok(ref, "应当找得到那个一次性文档的文本域");
    assert.equal(areaValue, "AAAABBBB", `一次性文档的内容应当是我们刚写进去的（实际 ${JSON.stringify(areaValue)}）`);

    await driver.daemonCommand("select_text", { pid, ref, location: 4, length: 0 });
    const inserted = (await driver.daemonCommand("type", { pid, ref, text: "XX", mode: "insert" })).data as { mode?: string };
    assert.equal(inserted.mode, "insert");

    const after = await driver.daemonCommand("get_app_state", { pid, no_shot: true, max_elements: 40 });
    const value = String(((after.data as { elements?: El[] }).elements ?? []).find(element => element.role === "AXTextArea")?.value ?? "");
    assert.equal(value, "AAAAXXBBBB", `应当插在光标处而不是替换整段（实际 ${JSON.stringify(value)}）`);
  } finally {
    await driver.dispose();
    spawnSync("osascript", ["-e",
      `tell application "System Events" to tell process "TextEdit" to perform action "AXPress" of (first button of window "${scratchName}")`]);
    rmSync(scratch, { force: true });
  }
});

test("a missing argument and an expired ref are reported differently", async () => {
  const driver = new NativeProcessDriver(() => {}, {
    binaryPath: new URL("../out/native/computer-use", import.meta.url).pathname
  });
  try {
    const listed = await driver.list("err-e2e", undefined);
    const apps = (listed.data as { apps: { pid?: number }[] }).apps;
    const pid = apps.find(app => typeof app.pid === "number")?.pid;
    assert.ok(pid, "至少要有一个运行中的应用");
    const expired = "e999999";

    for (const [tool, missing, stale] of [
      ["click", { pid }, { pid, ref: expired }],
      ["perform_secondary_action", { pid }, { pid, ref: expired }],
      ["set_value", { pid, value: "x" }, { pid, ref: expired, value: "x" }],
      ["select_text", { pid }, { pid, ref: expired }]
    ] as const) {
      await assert.rejects(
        () => driver.daemonCommand(tool, missing),
        error => /needs_ref_or_pixel|missing_argument/.test(String(error)),
        `${tool} 没传目标时应当说"缺参数"`
      );
      await assert.rejects(
        () => driver.daemonCommand(tool, stale),
        error => /element_ref_not_observed/.test(String(error)),
        `${tool} 传了过期 ref 时应当说"ref 不在最近一次观察里"，而不是"缺参数"`
      );
    }
  } finally {
    await driver.dispose();
  }
});

test("intent layer dispatches generic routes and builds mailto URLs", async () => {
  const driver = new NativeProcessDriver(() => {}, {
    binaryPath: new URL("../out/native/computer-use", import.meta.url).pathname
  });
  try {
    const play = async (intent: string, args?: Record<string, unknown>) =>
      (await driver.daemonCommand("intent", args ? { intent, args } : { intent })).data as { url?: string; handler?: string };

    assert.equal((await play("netease_route", { id: "ranking" })).url, "orpheus://route/ranking");
    assert.equal((await play("netease_route", { id: "no_such_route" })).url, "orpheus://route/no_such_route",
      "未知路由名也要放行 —— 参照写着 Other values may also work");
    assert.equal((await play("play_daily_recommendation")).url, "orpheus://route/dailyRecommend");

    assert.equal((await play("compose_mail", { to: "a@b.c", subject: "hi" })).url, "mailto:a@b.c?subject=hi");
    assert.equal((await play("compose_mail", {})).url, "mailto:");
    assert.equal((await play("open_music_url", { url: "https://music.apple.com/album/1" })).url,
      "https://music.apple.com/album/1");
    const spotify = await play("play_spotify_uri", { id: "spotify:track:x" })
      .then(result => result.url ?? "")
      .catch(error => String(error));
    assert.match(String(spotify), /spotify:track:x|intent_handler_not_installed/);

    await assert.rejects(() => play("no_such_intent"), /unknown_intent/);
    await assert.rejects(() => play("open_music_url"), /intent_missing_url/);
    await assert.rejects(() => play("open_url"), /intent_missing_url/);
  } finally {
    await driver.dispose();
  }
});

test("an action can suppress the indicator for one action only", async () => {
  const driver = new NativeProcessDriver(() => {}, {
    binaryPath: new URL("../out/native/computer-use", import.meta.url).pathname
  });
  const readIndicator = async () =>
    ((await driver.daemonCommand("lens", { mode: "status" })).data as { lastIndicator?: string }).lastIndicator;
  try {
    const listed = await driver.list("cursor-e2e", undefined);
    const apps = (listed.data as { apps: { pid?: number }[] }).apps;
    const pid = apps.find(app => typeof app.pid === "number")?.pid;
    assert.ok(pid, "至少要有一个运行中的应用");

    await driver.daemonCommand("lens", { mode: "on" });
    const first = await driver.daemonCommand("lens", { mode: "status" });
    const second = await driver.daemonCommand("lens", { mode: "status" });
    assert.deepEqual((first.data as { enabled?: boolean }).enabled, (second.data as { enabled?: boolean }).enabled,
      "连查两次状态，开关不该被自己翻掉");

    await driver.daemonCommand("scroll", { pid, direction: "down", pages: 1 });
    assert.equal(await readIndicator(), "shown", "普通动作应当亮起指示器");
    await driver.daemonCommand("scroll", { pid, direction: "down", pages: 1, show_cursor: false });
    assert.equal(await readIndicator(), "suppressed", "带 show_cursor=false 的这一次应当不亮");
    await driver.daemonCommand("scroll", { pid, direction: "down", pages: 1 });
    assert.equal(await readIndicator(), "shown", "抑制作用只限这一次，下一次照旧");

    await driver.actRaw("scroll", { direction: "down", pages: 1, show_cursor: false }, pid);
    assert.equal(await readIndicator(), "suppressed", "actRaw（MCP/CLI 的路）也要能抑制指示器");

    await driver.daemonCommand("lens", { mode: "off" });
    await driver.daemonCommand("scroll", { pid, direction: "down", pages: 1 });
    assert.equal(await readIndicator(), "disabled", "指示器整体关掉时，结局应当能区分于 suppressed");
    await driver.daemonCommand("lens", { mode: "on" });
  } finally {
    await driver.dispose();
  }
});

test("scroll accepts a ref alone, and finds the scroll area above a content element", async () => {
  const driver = new NativeProcessDriver(() => {}, {
    binaryPath: new URL("../out/native/computer-use", import.meta.url).pathname
  });
  try {
    const listed = await driver.list("scroll-ref-e2e", undefined);
    const apps = (listed.data as { apps: { pid?: number }[] }).apps;
    const pid = apps.find(app => typeof app.pid === "number")?.pid;
    assert.ok(pid, "至少要有一个运行中的应用");

    const observed = await driver.daemonCommand("get_app_state", { pid, no_shot: true, max_elements: 60 });
    type El = { element_token?: string; ref?: string; role?: string };
    const elements = (observed.data as { elements?: El[] }).elements ?? [];
    const target = elements.find(el => el.role === "AXOutline" || el.role === "AXScrollArea");
    if (!target) { return; }
    const ref = (target.element_token ?? target.ref)!;

    const withPid = (await driver.daemonCommand("scroll", { pid, ref, direction: "down", pages: 1 })).data as { unit?: string };
    assert.ok(withPid.unit, "带 pid 的 ref 滚动应当成功并说明单位");

    const alone = (await driver.daemonCommand("scroll", { ref, direction: "down", pages: 1 })).data as { unit?: string };
    assert.ok(alone.unit, "只给 ref（参照的用法）也应当能定位到 pid 并滚动");

    await assert.rejects(
      () => driver.daemonCommand("scroll", { ref: "e999999", direction: "down", pages: 1 }),
      error => /element_ref_not_observed|app_not_found/.test(String(error)),
      "不存在的 ref 应当说清是 ref 的问题"
    );
  } finally {
    await driver.dispose();
  }
});

test("auto_launch=false refuses to launch instead of launching anyway", async () => {
  const driver = new NativeProcessDriver(() => {}, {
    binaryPath: new URL("../out/native/computer-use", import.meta.url).pathname
  });
  const isRunning = () =>
    spawnSync("bash", ["-lc", 'pgrep -f "Calculator.app/Contents/MacOS/Calculator$" | head -1'], { encoding: "utf8" }).stdout.trim();
  try {
    if (isRunning()) return;
    await assert.rejects(
      () => driver.daemonCommand("get_app_state", { bundle: "com.apple.calculator", no_shot: true, auto_launch: false }),
      error => /app_not_running/.test(String(error)),
      "关掉自启时要明说「它没在运行」，而不是静默照旧启动"
    );
    await new Promise(resolve => setTimeout(resolve, 1200));
    assert.equal(isRunning(), "", "auto_launch=false 之后它仍然不该被启动");
  } finally {
    await driver.dispose();
  }
});

test("type_text offers all four input methods, and refuses characters no layout can express", async () => {
  const driver = new NativeProcessDriver(() => {}, {
    binaryPath: new URL("../out/native/computer-use", import.meta.url).pathname
  });
  try {
    const pid = process.pid;

    for (const method of [undefined, "auto", "unicode"] as const) {
      const reply = (await driver.daemonCommand("type_text", {
        pid, text: "x", ...(method ? { input_method: method } : {})
      })).data as { inputMethod?: string };
      assert.equal(reply.inputMethod, method ?? "auto", "回执要说明用了哪条路径");
    }

    await assert.rejects(
      () => driver.daemonCommand("type_text", { pid, text: "x", input_method: "ax" }),
      error => /input_method_requires_ref/.test(String(error)),
      "input_method=ax 没有 ref 时要报缺 ref"
    );

    await assert.rejects(
      () => driver.daemonCommand("type_text", { pid, text: "🦊", input_method: "physical" }),
      error => /input_method_(unmappable_character|layout_required|layout_unavailable)/.test(String(error)),
      "物理输入不应降级为其他路径"
    );

    await assert.rejects(
      () => driver.daemonCommand("type_text", { pid, text: "x", input_method: "telepathy" }),
      error => /unknown_input_method/.test(String(error)) && /auto/.test(String(error)),
      "不认识的输入方式要列出可用的"
    );

    const uncertain = (await driver.daemonCommand("type_text", { pid, text: "x" })).data as { verification_note?: string };
    assert.equal(uncertain.verification_note, "sent, but could not confirm it landed",
      "没法确认落地时要给出可读的字段，而不是只给一句警告");
  } finally {
    await driver.dispose();
  }
});

test("pixel click tells apart the four ways it can be incomplete", async () => {
  const driver = new NativeProcessDriver(() => {}, {
    binaryPath: new URL("../out/native/computer-use", import.meta.url).pathname
  });
  try {
    const cases: [string, Record<string, unknown>, RegExp][] = [
      ["只给 x", { x: 10 }, /click_pixel_needs_both_xy/],
      ["只给 y", { y: 10 }, /click_pixel_needs_both_xy/],
      ["坐标齐但没目标", { x: 10, y: 10 }, /click_pixel_needs_target/],
      ["什么都没给", {}, /click_needs_ref_or_pixel/],
      ["给了 ref 但定位不到", { ref: "e999" }, /element_ref_not_located/],
    ];
    for (const [label, args, pattern] of cases) {
      await assert.rejects(
        () => driver.daemonCommand("click", args),
        error => pattern.test(String(error)),
        `${label} 应当报 ${String(pattern)}`
      );
    }
    await assert.rejects(
      () => driver.daemonCommand("click", { x: 10, y: 10 }),
      error => /光标/.test(String(error)),
      "要说明为什么必须要目标（没有目标就得全局投递、移动真实光标）"
    );
  } finally {
    await driver.dispose();
  }
});

test("failures that used to share one message now name their own cause", async () => {
  const driver = new NativeProcessDriver(() => {}, {
    binaryPath: new URL("../out/native/computer-use", import.meta.url).pathname
  });
  try {
    await assert.rejects(
      () => driver.daemonCommand("appshot_monitor_start", {}),
      error => /hotkey_missing/.test(String(error)),
      "没给 hotkey 时要说「需要这个参数」，而不是说它格式不对"
    );
    await assert.rejects(
      () => driver.daemonCommand("appshot_monitor_start", { hotkey: "not a hotkey" }),
      error => /invalid_hotkey/.test(String(error)),
      "给了但解析不了时要说格式"
    );

    await assert.rejects(
      () => driver.daemonCommand("drag", { x1: 1, y1: 2, x2: 3 }),
      error => /drag_missing_coordinate/.test(String(error)) && /y2/.test(String(error)),
      "要指出缺的是 y2"
    );
    await assert.rejects(
      () => driver.daemonCommand("drag", { x1: 1 }),
      error => /y1/.test(String(error)) && /x2/.test(String(error)) && /y2/.test(String(error)),
      "缺多个时要全列出来"
    );

    const frontmost = await driver.daemonCommand("appshot_frontmost")
      .then(reply => reply.data as Record<string, unknown>)
      .catch(error => ({ error: String(error) }));
    const discriminable =
      (frontmost as { path?: string }).path !== undefined ||
      (frontmost as { error?: string }).error === undefined ||
      /appshot_frontmost_(unavailable|is_self)/.test(String((frontmost as { error?: string }).error));
    assert.ok(discriminable, `两种坏法要能分开；实际 ${JSON.stringify(frontmost).slice(0, 90)}`);
  } finally {
    await driver.dispose();
  }
});

test("windows lists AX windows even when CGWindowList shows none for that app", async () => {
  const driver = new NativeProcessDriver(() => {}, {
    binaryPath: new URL("../out/native/computer-use", import.meta.url).pathname
  });
  try {
    const listed = await driver.list("win-e2e", undefined);
    type A = { pid?: number; name?: string };
    const apps = ((listed.data as { apps?: A[] }).apps ?? []).filter(a => typeof a.pid === "number");
    assert.ok(apps.length > 0, "至少要有一个运行中的应用");

    let checked = 0;
    for (const app of apps.slice(0, 6)) {
      const snapshot = await driver.daemonCommand("get_app_state", { pid: app.pid, no_shot: true, max_elements: 30 });
      const hasWindow = ((snapshot.data as { elements?: { role?: string }[] }).elements ?? [])
        .some(element => element.role === "AXWindow");
      if (!hasWindow) continue;
      const reply = (await driver.daemonCommand("list_apps", { pid: app.pid })).data as { apps?: { windows?: unknown[] }[] };
      const windows = reply.apps?.[0]?.windows ?? [];
      assert.ok(windows.length > 0,
        `${app.name} 的 AX 树里有窗口，windows 就不该返回空（这就是只用 CGWindowList 时的症状）`);
      checked += 1;
      if (checked >= 2) break;
    }
    assert.ok(checked > 0, "至少验到一个有 AX 窗口的应用");
  } finally {
    await driver.dispose();
  }
});

test("the product-internal observe path carries its parameters all the way to the daemon", async () => {
  const driver = new NativeProcessDriver(() => {}, {
    binaryPath: new URL("../out/native/computer-use", import.meta.url).pathname
  });
  try {
    const listed = await driver.list("params-e2e", undefined);
    const apps = (listed.data as { apps?: { pid?: number }[] }).apps ?? [];
    const pid = apps.find(app => typeof app.pid === "number")?.pid;
    assert.ok(pid, "至少要有一个运行中的应用");

    const base = (await driver.observe("params", { pid, windowId: "" } as never)).data as
      { elements?: unknown[]; screenshot_width?: number };
    const many = (await driver.observe("params", { pid, windowId: "", interactiveOnly: false } as never)).data as
      { elements?: unknown[] };
    assert.ok((many.elements ?? []).length >= (base.elements ?? []).length,
      "interactiveOnly=false 不该返回更少的元素（它应当是「不过滤」）");

    const small = (await driver.observe("params", { pid, windowId: "", screenshotMaxWidth: 320 } as never)).data as
      { screenshot_width?: number };
    assert.equal(small.screenshot_width, 320, "screenshotMaxWidth 必须真的到守护进程");

    const typed = (await driver.actRaw("scroll", { direction: "down", pages: 1, showCursor: false } as never, pid)).data as
      Record<string, unknown>;
    assert.ok(typed.unit, "动作参数也要能走通");
  } finally {
    await driver.dispose();
  }
});

test("observation reports whether the element tree changed since last time", async () => {
  const driver = new NativeProcessDriver(() => {}, {
    binaryPath: new URL("../out/native/computer-use", import.meta.url).pathname
  });
  try {
    const listed = await driver.list("diff-e2e", undefined);
    const apps = (listed.data as { apps?: { pid?: number }[] }).apps ?? [];
    const pid = apps.find(app => typeof app.pid === "number")?.pid;
    assert.ok(pid, "至少要有一个运行中的应用");

    type Reply = { elements_are_diff?: boolean; unchanged_element_count?: number; elements?: unknown[] };
    const look = async (): Promise<Reply | undefined> => {
      try {
        return (await driver.daemonCommand("get_app_state", { pid, no_shot: true, max_elements: 200 })).data as Reply;
      } catch { return undefined; }
    };

    const first = await look();
    if (!first) { return; }
    assert.equal(typeof first.elements_are_diff, "boolean", "这个字段必须始终给");
    assert.ok((first.unchanged_element_count ?? -1) >= 0, "未变数不能是负数");

    const second = await look();
    for (const reply of [second, await look()]) {
      if (!reply) { return; }
      assert.equal(typeof reply.elements_are_diff, "boolean", "两次观察后仍是布尔");
      const total = reply.elements?.length ?? 0;
      assert.ok((reply.unchanged_element_count ?? -1) <= total, "未变数不该超过元素总数");
      if (reply.elements_are_diff === false) {
        assert.equal(reply.unchanged_element_count, total,
          "报「没变」时，未变数必须等于总数 —— 否则这两个字段自相矛盾");
      }
    }
  } finally {
    await driver.dispose();
  }
});

test("observation says why a screenshot is missing, and always reports the permission", async () => {
  const driver = new NativeProcessDriver(() => {}, {
    binaryPath: new URL("../out/native/computer-use", import.meta.url).pathname
  });
  try {
    const listed = await driver.list("shot-err-e2e", undefined);
    const pid = ((listed.data as { apps?: { pid?: number }[] }).apps ?? []).find(app => typeof app.pid === "number")?.pid;
    assert.ok(pid, "至少要有一个运行中的应用");

    const withShot = (await driver.daemonCommand("get_app_state", { pid, max_elements: 10 })).data as Record<string, unknown>;
    assert.ok(["granted", "not_granted"].includes(String(withShot.screen_recording)),
      `screen_recording 必须是 granted / not_granted，实际 ${JSON.stringify(withShot.screen_recording)}`);
    if (withShot.screenshot_width === 0) {
      assert.ok(typeof withShot.screenshot_error === "string" && withShot.screenshot_error.length > 0,
        "截图没成功就必须给出原因，不能只留一个 0");
    }

    const noShot = (await driver.daemonCommand("get_app_state", { pid, no_shot: true, max_elements: 10 })).data as Record<string, unknown>;
    assert.equal(noShot.screenshot_error, undefined, "调用方明确不要截图时不该报错");
    assert.ok(["granted", "not_granted"].includes(String(noShot.screen_recording)), "不要截图时权限状态照样要报");

  } finally {
    await driver.dispose();
  }
});
