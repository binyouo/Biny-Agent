import { mkdir } from "node:fs/promises";

/**
 * 让之后启动的 Electron 进程使用独立的用户目录，不碰真实的登录钥匙串和 Application Support。
 * HOME 下没有登录钥匙串时，Desktop 入口会启用 Chromium 的模拟钥匙串；系统框架不看 HOME，只认 CFFIXED_USER_HOME，两者须一起设置。
 */
export async function isolateMacHome(home: string): Promise<void> {
  if (process.platform !== "darwin") return;
  await mkdir(home, { recursive: true });
  process.env.HOME = home;
  process.env.CFFIXED_USER_HOME = home;
}
