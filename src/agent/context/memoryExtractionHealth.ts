/** 提取记忆的模型是否正常，规则参考 Alma 的 server-go/internal/memories/extracthealth.go。 */
import { APICallError } from "@ai-sdk/provider";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { globalAgentDir } from "../../config/paths.js";
import { ProviderAuthenticationError } from "../../llm/ProviderRuntime.js";
import { redactSecrets } from "../../utils/secrets.js";

export interface MemoryExtractionFailure {
  /** 出错的模型。 */
  model: string;
  error: string;
  at: string;
  /** 这个模型连续失败的次数。 */
  inARow: number;
  /** 代替它完成提取的对话模型；没有时这一轮没有提取。 */
  stoodIn?: string;
}

interface StoredFailure extends MemoryExtractionFailure {
  /** 当时设置选中的模型；换掉以后不再显示这次失败。 */
  chosen: string;
  told: boolean;
}

/** 可能自行恢复的失败（限流、超时、5xx）连续这么多次才提示；明确拒绝立即提示。 */
const tellAfter = 3;
const maxReasonChars = 200;

const healthPath = (agentDir: string): string => path.join(agentDir, "memory-extraction-health.json");

async function readStored(agentDir: string): Promise<StoredFailure | undefined> {
  try {
    const value = JSON.parse(await readFile(healthPath(agentDir), "utf8")) as Partial<StoredFailure> | null;
    return value && typeof value.model === "string" && typeof value.error === "string" && typeof value.at === "string"
      && typeof value.inARow === "number" && typeof value.chosen === "string" ? { ...value, told: value.told === true } as StoredFailure : undefined;
  } catch {
    return undefined;
  }
}

function visible({ model, error, at, inARow, stoodIn }: StoredFailure): MemoryExtractionFailure {
  return { model, error, at, inARow, ...(stoodIn === undefined ? {} : { stoodIn }) };
}

/** 记下一次失败；需要提示用户时返回要提示的内容，同一段连续失败只提示一次。 */
export async function noteMemoryExtractionFailure(
  failure: { chosen: string; model: string; error: unknown; stoodIn?: string },
  options: { agentDir?: string; now?: Date } = {}
): Promise<MemoryExtractionFailure | undefined> {
  const agentDir = options.agentDir ?? globalAgentDir();
  const previous = await readStored(agentDir);
  const same = previous?.model === failure.model ? previous : undefined;
  const inARow = (same?.inARow ?? 0) + 1;
  const tell = !same?.told && (extractionRefused(failure.error) || inARow >= tellAfter);
  const stored: StoredFailure = {
    model: failure.model, error: extractionFailureReason(failure.error), at: (options.now ?? new Date()).toISOString(), inARow,
    ...(failure.stoodIn === undefined ? {} : { stoodIn: failure.stoodIn }), chosen: failure.chosen, told: same?.told === true || tell
  };
  await mkdir(agentDir, { recursive: true, mode: 0o700 });
  const temporary = `${healthPath(agentDir)}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(stored), { mode: 0o600 });
  await rename(temporary, healthPath(agentDir));
  return tell ? visible(stored) : undefined;
}

export async function noteMemoryExtractionSuccess(agentDir = globalAgentDir()): Promise<void> {
  await rm(healthPath(agentDir), { force: true });
}

/** 设置里要显示的失败；最近一次成功，或已经换了模型时没有。 */
export async function memoryExtractionFailure(chosen: string, agentDir = globalAgentDir()): Promise<MemoryExtractionFailure | undefined> {
  const stored = await readStored(agentDir);
  return stored && stored.chosen === chosen ? visible(stored) : undefined;
}

/** 再试一次也不会好的失败。 */
function extractionRefused(error: unknown): boolean {
  if (error instanceof ProviderAuthenticationError) return true;
  return APICallError.isInstance(error) && error.statusCode !== undefined && error.statusCode >= 400 && !error.isRetryable;
}

function extractionFailureReason(error: unknown): string {
  let text = error instanceof Error ? error.message : String(error);
  const status = APICallError.isInstance(error) ? error.statusCode : undefined;
  if (status !== undefined && !text.includes(String(status))) text = `${String(status)} ${text}`;
  // 地址里的查询参数可能带着密钥。
  const line = redactSecrets(text.replace(/(https?:\/\/[^\s"'?]+)\?[^\s"']*/gu, "$1")).replace(/\s+/gu, " ").trim();
  const chars = [...line];
  return chars.length > maxReasonChars ? `${chars.slice(0, maxReasonChars).join("").trim()}…` : line;
}
