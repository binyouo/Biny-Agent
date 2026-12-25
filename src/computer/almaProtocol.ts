/**
 * Biny 与 computer-use 守护进程之间的协议换算。守护进程用的是 Alma 的引擎（native/computer-use/alma），
 * 命令名、参数和回包都按它的约定；Biny 其余代码沿用自己的字段，两边只在这里对应。
 */
export interface NativeRequest { cmd: string; args: Record<string, unknown> }
export interface ScreenshotMapping { x: number; y: number; w: number; h: number; width: number; height: number }

const compact = (value: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined && item !== null));
const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const records = (value: unknown): Record<string, unknown>[] => Array.isArray(value) ? value.map(record) : [];
const finite = (value: unknown): number | undefined => typeof value === "number" && Number.isFinite(value) ? value : undefined;

/** 这些错误在投递前就返回，可以确定没有任何输入发出。其余错误按结果未知处理。 */
const notDispatched = new Set(["invalid_arg", "ax_not_granted", "sc_not_granted", "app_not_found", "element_not_found", "ref_stale", "action_unsupported", "forbidden_target", "window_unavailable", "ref_target_mismatch"]);

export function nativeFailure(error: { code?: string; message?: string; hint?: string | null } | undefined): { message: string; inputNotDispatched?: boolean } {
  const code = error?.code, text = error?.message;
  if (!code && !text) return { message: "native_action_failed" };
  // 守护进程自己核对过：目标没有键盘焦点，文字被系统丢弃。
  const discarded = code === "internal" && text?.startsWith("type_text delivered no text") === true;
  return {
    message: [!code || code === "internal" || !text ? text ?? code : `${code}: ${text}`, error?.hint].filter(Boolean).join(" "),
    inputNotDispatched: discarded || (code !== undefined && notDispatched.has(code)) || undefined
  };
}

const keyAliases: Record<string, string> = {
  control_l: "ctrl", control_r: "ctrl", alt_l: "opt", alt_r: "opt", option_l: "opt", option_r: "opt",
  meta_l: "cmd", meta_r: "cmd", super_l: "cmd", super_r: "cmd", command_l: "cmd", command_r: "cmd", cmd_l: "cmd", cmd_r: "cmd",
  shift_l: "shift", shift_r: "shift", prior: "pageup", next: "pagedown", plus: "shift+=", minus: "-"
};
/** 左右修饰键等 X keysym 写法换成引擎认识的名称，其余原样交给引擎校验。 */
export function normalizeKeyChord(key: string): string {
  return key.split("+").map(part => part.trim()).filter(Boolean).map(part => keyAliases[part.toLowerCase()] ?? part).join("+");
}

const intents: Record<string, { bundle: string; intent: string; parameter?: string }> = {
  play_song: { bundle: "com.netease.163music", intent: "play_song", parameter: "song_id" },
  play_playlist: { bundle: "com.netease.163music", intent: "open_playlist", parameter: "playlist_id" },
  netease_route: { bundle: "com.netease.163music", intent: "open_route", parameter: "route" },
  play_daily_recommendation: { bundle: "com.netease.163music", intent: "play_daily_recommendation" },
  open_history_recommend: { bundle: "com.netease.163music", intent: "open_history_recommend" },
  open_music_url: { bundle: "com.apple.Music", intent: "open_url", parameter: "url" },
  play_spotify_uri: { bundle: "com.spotify.client", intent: "play_uri", parameter: "uri" },
  compose_mail: { bundle: "com.apple.mail", intent: "compose" }
};

function intentRequest(args: Record<string, unknown>): NativeRequest {
  const name = typeof args.intent === "string" ? args.intent : "open_url", params = record(args.args);
  if (name === "open_url") return { cmd: "open_url", args: compact({ url: args.url ?? params.id ?? params.url, bundle: args.bundle }) };
  const known = intents[name];
  if (!known) return { cmd: "intent", args: compact({ bundle: args.bundle, intent: name, params }) };
  const value = args.url ?? params.id ?? params.url;
  const mapped = known.parameter && value !== undefined ? { [known.parameter]: value } : params;
  return { cmd: "intent", args: { bundle: args.bundle ?? known.bundle, intent: known.intent, params: mapped } };
}

/** 单条请求的换算。需要多条原生请求才能完成的命令由 NativeProcessDriver 组合。 */
export function encodeRequest(cmd: string, args: Record<string, unknown>): NativeRequest {
  const target = { pid: args.pid, bundle: args.bundle, window_id: args.window_id, show_cursor: args.show_cursor };
  const point = { x: args.x, y: args.y, coord_space: args.coord_space };
  switch (cmd) {
    case "get_app_state": {
      const image = args.max_depth === 0;
      return { cmd, args: compact({
        pid: args.pid, bundle: args.bundle, window_id: args.window_id, depth: args.max_depth, interactive_only: args.interactive_only,
        include_screenshot: args.no_shot === true ? false : true, screenshot_max_width: args.max_width ?? 1280, screenshot_path: args.out,
        auto_launch: args.auto_launch, wakeup_seconds: image ? 0 : undefined,
        // 引用集合、差异提示都在 TypeScript 这边处理，每次都要完整控件树。
        disable_diff: true
      }) };
    }
    case "click": return { cmd, args: compact({ ...target, ...(args.ref === undefined ? point : { ref: args.ref }), button: args.button, click_count: args.clicks, strategy: args.strategy }) };
    case "type_text": return { cmd, args: compact({ ...target, text: args.text, ref: args.ref, input_method: args.input_method }) };
    case "press_key": return { cmd, args: compact({ ...target, key: normalizeKeyChord(String(args.key ?? "")) }) };
    case "scroll": {
      const pages = Math.max(1, Math.round(finite(args.pages) ?? 1));
      return args.ref === undefined
        ? { cmd: "scroll_at", args: compact({ ...target, x: args.x, y: args.y, direction: args.direction, pages }) }
        : { cmd, args: compact({ ...target, ref: args.ref, direction: args.direction, pages }) };
    }
    case "drag": return { cmd, args: compact({ ...target, start_x: args.x1, start_y: args.y1, end_x: args.x2, end_y: args.y2, button: args.button, coord_space: args.coord_space }) };
    case "perform_secondary_action":
      if (args.ref !== undefined && args.secondary_action !== undefined && args.secondary_action !== "AXShowMenu") return { cmd: "ax_action", args: compact({ ...target, ref: args.ref, action: args.secondary_action }) };
      return { cmd, args: compact({ ...target, ...(args.ref === undefined ? point : { ref: args.ref }) }) };
    case "set_value": return { cmd, args: compact({ ...target, ref: args.ref, value: args.value }) };
    case "select_text":
      if (args.match_text !== undefined) return { cmd, args: compact({ ...target, ref: args.ref, text: args.match_text, prefix: args.prefix, suffix: args.suffix, selection_type: args.selection_type }) };
      if (args.text !== undefined) return { cmd: "insert_text", args: compact({ ...target, ref: args.ref, text: args.text }) };
      return { cmd: "select_range", args: compact({ ...target, ref: args.ref, location: args.location, length: args.length }) };
    case "type":
      if (args.mode === "insert") return { cmd: "insert_text", args: compact({ ...target, ref: args.ref, text: args.text }) };
      return { cmd, args: compact({ ...target, ref: args.ref, text: args.text, replace: args.mode !== "append" }) };
    case "press": return { cmd, args: compact({ ...target, ref: args.ref, key: args.key }) };
    case "list_apps":
      if (args.include_installed === true) return { cmd, args };
      return args.recent_days === 0 ? { cmd: "apps", args: {} } : { cmd, args: compact({ days: args.recent_days }) };
    case "intent": return intentRequest(args);
    case "lens": return { cmd, args: args.mode === "on" || args.mode === "true" || args.mode === "1" ? { enabled: true } : args.mode === "off" || args.mode === "false" || args.mode === "0" ? { enabled: false } : {} };
    default: return { cmd, args: compact(args) };
  }
}

const observationWarnings: Record<string, string> = {
  empty_after_wakeup: "empty_after_wakeup: 应用没有提供可用的控件树；请按截图坐标操作，或使用 v 开头的文字识别引用点击。",
  other_space: "accessibility_window_unavailable: 窗口在另一个桌面空间，macOS 不提供它的控件树。"
};

export const screenPoint = (mapping: ScreenshotMapping, x: number, y: number): { x: number; y: number } =>
  ({ x: mapping.x + x * mapping.w / mapping.width, y: mapping.y + y * mapping.h / mapping.height });

/** 引擎按屏幕位置返回控件，文字识别却按截图像素返回，这里统一成屏幕坐标。 */
function screenFrame(bounds: Record<string, unknown>, mapping: ScreenshotMapping): Record<string, number> {
  return {
    ...screenPoint(mapping, finite(bounds.x) ?? 0, finite(bounds.y) ?? 0),
    w: (finite(bounds.w) ?? 0) * mapping.w / mapping.width, h: (finite(bounds.h) ?? 0) * mapping.h / mapping.height
  };
}

export function screenshotMapping(data: Record<string, unknown>): ScreenshotMapping | undefined {
  const bounds = record(record(data.window).bounds), shot = record(data.screenshot);
  const [x, y, w, h, width, height] = [bounds.x, bounds.y, bounds.w, bounds.h, shot.width, shot.height].map(finite);
  if (x === undefined || y === undefined || !w || !h || !width || !height) return undefined;
  return { x, y, w, h, width, height };
}

function decodeObservation(data: Record<string, unknown>, args: Record<string, unknown>): Record<string, unknown> {
  const app = record(data.app), window = record(data.window), shot = record(data.screenshot), mapping = screenshotMapping(data);
  const image = args.max_depth === 0;
  const limit = finite(args.max_elements) ?? 300;
  const controls = image ? [] : records(data.elements).map(({ bounds, ...element }) => ({ ...element, frame: bounds }));
  const texts = image || !mapping ? [] : records(data.visual_refs).map(item => ({
    ref: item.ref, role: "VisualText", title: item.text, frame: screenFrame(record(item.bounds), mapping), enabled: true, focused: false, actions: []
  }));
  const elements = [...controls, ...texts];
  const status = typeof data.ax_status === "string" ? data.ax_status : undefined;
  return compact({
    pid: app.pid, bundleId: app.bundle, appName: app.name, windowId: window.id, windowTitle: window.title,
    elements: elements.slice(0, limit), omittedElements: elements.length > limit ? elements.length - limit : undefined,
    screenshot: shot.path, screenshotWidth: shot.width ?? 0, screenshotHeight: shot.height ?? 0,
    screenshot_error: args.no_shot === true ? undefined : data.screenshot_error ?? (shot.path === undefined ? "capture_window_not_found: 没有可截取的窗口" : undefined),
    windowFrame: window.bounds, screenFrame: window.bounds, onCurrentSpace: window.on_current_space, minimized: window.minimized === true ? true : undefined,
    menuShortcuts: image ? undefined : data.menu_shortcuts, axStatus: image ? undefined : status, interactiveOnly: args.interactive_only ?? true,
    warning: image || !status ? undefined : observationWarnings[status]
  });
}

function decodeApp(app: Record<string, unknown>): Record<string, unknown> {
  const { bundle, use_count: useCount, last_used_at: lastUsed, intents: available, ...rest } = app;
  return compact({
    ...rest, bundleId: rest.bundleId ?? bundle, name: rest.name || bundle || "Application",
    running: rest.running ?? rest.pid !== undefined, useCount, lastUsed,
    intents: Array.isArray(available) && available.length > 0 ? available : undefined
  });
}

export function decodeWindow(window: Record<string, unknown>): Record<string, unknown> {
  const { id, bounds, ...rest } = window;
  return compact({ ...rest, window_id: id, frame: bounds });
}

export function decodeReply(cmd: string, args: Record<string, unknown>, data: Record<string, unknown>): Record<string, unknown> {
  switch (cmd) {
    case "get_app_state": return decodeObservation(data, args);
    case "list_apps": return { apps: records(data.apps).map(decodeApp) };
    case "launch_app": {
      const app = record(data.app);
      return compact({ pid: app.pid, bundleId: app.bundle, name: app.name, activated: data.activates });
    }
    case "grant": return { ...data, accessibility: data.accessibility === true ? "granted" : "denied" };
    default: return data;
  }
}
