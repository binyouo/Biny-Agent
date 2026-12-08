import type { AgentModel } from "../agent/core/types.js";

const firstDelayMs = 15 * 60_000;
const maxDelayMs = 4 * 60 * 60_000;

/**
 * Activity 后台模型调用（会话分析与日报）共享的失败退避：15 分钟起翻倍，最长 4 小时。
 * 成功或换用其他模型时立即解除，旧模型的失败不拖累新配置。
 */
export class ActivityModelBackoff {
  private model: string | undefined;
  private failures = 0;
  private retryAt = 0;

  constructor(private readonly now: () => number = Date.now) {}

  /** 当前模型仍在冷却期时跳过本轮。 */
  blocked(model: AgentModel): boolean {
    this.select(model);
    return this.now() < this.retryAt;
  }

  recordFailure(model: AgentModel): void {
    this.select(model);
    this.failures += 1;
    this.retryAt = this.now() + Math.min(firstDelayMs * 2 ** (this.failures - 1), maxDelayMs);
  }

  recordSuccess(model: AgentModel): void {
    this.select(model);
    this.failures = 0;
    this.retryAt = 0;
  }

  private select(model: AgentModel): void {
    const key = JSON.stringify([model.providerAlias ?? model.provider, model.modelId]);
    if (key === this.model) return;
    this.model = key;
    this.failures = 0;
    this.retryAt = 0;
  }
}
