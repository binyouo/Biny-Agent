/** 测试用的假守护进程以 Biny 的字段描述场景；这里换成引擎真实的收发格式，驱动看到的就是线上协议。 */
const defined = value => Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined));

/** 引擎请求 → 场景字段。 */
export const readRequest = ({ id, cmd, args = {} }) => {
  switch (cmd) {
    case "get_app_state": {
      const { depth, screenshot_max_width, include_screenshot, screenshot_path: _path, disable_diff: _diff, wakeup_seconds: _wakeup, ...rest } = args;
      return { id, cmd, wire: cmd, args: defined({ ...rest, max_depth: depth, max_width: screenshot_max_width, no_shot: include_screenshot === false ? true : undefined }) };
    }
    case "scroll_at": return { id, cmd: "scroll", wire: cmd, args };
    case "shot": return { id, cmd: "shot_display", wire: cmd, args };
    case "ax_action": {
      const { action, ...rest } = args;
      return { id, cmd: "perform_secondary_action", wire: cmd, args: { ...rest, secondary_action: action } };
    }
    case "drag": {
      const { start_x, start_y, end_x, end_y, ...rest } = args;
      return { id, cmd, wire: cmd, args: { ...rest, x1: start_x, y1: start_y, x2: end_x, y2: end_y } };
    }
    case "select_range": case "insert_text": return { id, cmd: "select_text", wire: cmd, args };
    case "click": {
      const { click_count, ...rest } = args;
      return { id, cmd, wire: cmd, args: defined({ ...rest, clicks: click_count }) };
    }
    case "select_text": {
      const { text, ...rest } = args;
      return { id, cmd, wire: cmd, args: { ...rest, match_text: text } };
    }
    default: return { id, cmd, wire: cmd, args };
  }
};

const app = ({ bundleId, useCount, lastUsed, ...rest }) => defined({ ...rest, bundle: bundleId, use_count: useCount, last_used_at: lastUsed });

/** "错误码: 说明" → 引擎的错误对象。 */
export const wireError = text => {
  const [, code, message] = /^([a-z_]+)(?:: (.*))?$/su.exec(text) ?? [undefined, "internal", text];
  return { code, message: message ?? code, hint: null };
};

/** 场景字段 → 引擎回包。 */
export const writeReply = (wire, data) => {
  switch (wire) {
    case "get_app_state": {
      const { pid, bundleId, windowId, windowTitle, elements = [], screenshot, screenshotWidth, screenshotHeight, warning, windowFrame, ...rest } = data;
      return defined({
        ...rest, app: { pid, bundle: bundleId, name: "Fixture" }, window: { id: windowId, title: windowTitle ?? "Fixture", bounds: windowFrame ?? { x: 0, y: 0, w: screenshotWidth || 100, h: screenshotHeight || 80 } },
        elements: elements.map(({ frame, ...element }) => defined({ ...element, bounds: frame })),
        screenshot: screenshot === undefined ? undefined : { path: screenshot, width: screenshotWidth, height: screenshotHeight },
        ax_status: warning?.startsWith("empty_after_wakeup") ? "empty_after_wakeup" : warning?.startsWith("accessibility_window_unavailable") ? "other_space" : "populated"
      });
    }
    case "list_apps": case "apps": return { apps: data.apps.map(app) };
    case "launch_app": return { launched: true, activates: data.activated === true, app: app(data) };
    case "windows": return { windows: data.windows.map(({ window_id, frame, ...window }) => ({ ...window, id: window_id, bounds: frame ?? { x: 0, y: 0, w: 100, h: 80 } })) };
    default: return data;
  }
};
