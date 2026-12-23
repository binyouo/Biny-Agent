import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { z } from "zod";
import type { ActivityPermissionStatus } from "../../activity/httpServer.js";
import type { ActivityRecorderServiceOptions } from "../electron/main/ActivityRecorderService.js";
import { nativeHelperPath } from "../electron/main/nativeHelper.js";

// shared 是 Electron 的启动目录，两个模式的原生组件实际都位于 runtime/out/native。
const nativePaths = { appPath: fileURLToPath(new URL("../../../", import.meta.url)), packaged: false, resourcesPath: "" };
export const inputMonitorPath = nativeHelperPath("activity-input-monitor", nativePaths);
export const focusedWindowProbePath = nativeHelperPath("focused-window-probe", nativePaths);

const permissionSchema = z.object({ screenRecordingGranted: z.boolean(), accessibilityGranted: z.boolean() });

export async function getActivityPermissions(): Promise<ActivityPermissionStatus> {
  if (!inputMonitorPath) return { platform: process.platform, screenRecording: "unknown", accessibility: false, openSettingsCapable: false };
  const { stdout } = await promisify(execFile)(inputMonitorPath, ["--permissions"], { timeout: 5_000, maxBuffer: 4096 });
  const status = permissionSchema.parse(JSON.parse(stdout));
  return {
    platform: process.platform, screenRecording: status.screenRecordingGranted ? "granted" : "denied",
    accessibility: status.accessibilityGranted, openSettingsCapable: true
  };
}

// 隔离档案由 Node 运行，Swift 已经输出 JPEG，只需计算画面比较用的小图及归档压缩。
export const isolatedCapture: Pick<ActivityRecorderServiceOptions, "encodeFrame" | "recompressSnapshot"> = {
  async encodeFrame(jpeg) {
    const { default: sharp } = await import("sharp");
    const image = sharp(jpeg);
    const { width, height } = await image.metadata();
    const pixels = await image.resize(160, 90, { fit: "fill" }).toColourspace("srgb").ensureAlpha().raw().toBuffer();
    return { jpeg, width, height, pixels };
  },
  async recompressSnapshot(file, target) {
    const { default: sharp } = await import("sharp");
    const { data, info } = await sharp(file).resize(target.width, target.height, { fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: target.quality }).toBuffer({ resolveWithObject: true });
    return { data, width: info.width, height: info.height };
  }
};
