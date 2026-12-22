import { z } from "zod";

/** 截图参数的校验，Electron 主进程和 MyGo 适配器共用，不进入网页和 preload。 */
export const windowCaptureOptionsSchema = z.object({
  scope: z.enum(["window", "content"]).default("window"), privacy: z.boolean().default(true),
  rect: z.object({ x: z.number().finite(), y: z.number().finite(), width: z.number().positive().finite(), height: z.number().positive().finite() }).strict().optional()
}).strict();
