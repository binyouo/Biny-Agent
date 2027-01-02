import type { Stats } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { AGENT_DATABASE_FILE } from "../config/paths.js";
import { ActivityStore } from "./store.js";

/**
 * 多个会话和多个回合共用的活动库连接。首次使用时打开，之后只在存储目录变了或数据库文件被换掉时重开。
 * 同一时刻的调用者拿到同一个连接，不要自己关闭它。
 */
export class SharedActivityStore {
  private current: { key: string; store: ActivityStore } | undefined;
  private opening: Promise<unknown> = Promise.resolve();
  private closed = false;

  /** 数据库还不存在时返回 undefined，不会为了读取去新建。 */
  async acquire(directory: string, agentDir: string): Promise<ActivityStore | undefined> {
    const next = this.opening.then(async () => await this.open(directory, agentDir));
    this.opening = next.catch(() => undefined);
    return await next;
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.opening;
    await this.release();
  }

  private async open(directory: string, agentDir: string): Promise<ActivityStore | undefined> {
    if (this.closed) return undefined;
    let file: Stats;
    try {
      file = await stat(path.join(agentDir, AGENT_DATABASE_FILE));
    } catch {
      await this.release();
      return undefined;
    }
    const key = JSON.stringify([directory, path.resolve(agentDir), file.dev, file.ino]);
    if (this.current?.key === key) return this.current.store;
    await this.release();
    const store = new ActivityStore();
    await store.open(directory, agentDir);
    this.current = { key, store };
    return store;
  }

  private async release(): Promise<void> {
    const previous = this.current;
    this.current = undefined;
    await previous?.store.close();
  }
}
