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

test("the daemon answers status, and raise brings an app forward", async () => {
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
      const raised = (await call("raise", { pid: target.pid })).data;
      assert.equal(raised.raised, true);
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
      () => driver.daemonCommand("appshot_monitor_start", { hotkey: "Ctrl+NotAKey", emit_events: true }),
      /invalid_hotkey/
    );

    const status = (await driver.daemonCommand("appshot_status")).data as { armed?: boolean; live?: boolean; eventsSeen?: number };
    assert.equal(typeof status.armed, "boolean");
    assert.equal(typeof status.eventsSeen, "number", "要把收到的事件数暴露出来，否则『装了没反应』无从判断");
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
    assert.equal(typed.scrolled, "down", "动作参数也要能走通");
  } finally {
    await driver.dispose();
  }
});

