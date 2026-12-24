import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { AgentConfig, McpServerConfig } from "./schema.js";
import { configDocumentRevision } from "./versioned.js";
import { isTestProcess } from "./paths.js";
import { isNotFound, moveIntoPlace } from "../utils/fs.js";

export const BINY_KEYCHAIN_SERVICE = "com.biny.agent";

/**
 * Keychain 账号只含 provider 别名，并排安装的构建会互相覆盖同名凭据。
 * 独立构建用环境变量换服务名，Host 与 Memory Owner 随进程环境继承同一命名空间。
 */
export function keychainService(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.BINY_KEYCHAIN_SERVICE?.trim();
  if (!configured) return BINY_KEYCHAIN_SERVICE;
  if (!/^com\.biny\.[a-z0-9][a-z0-9.-]{0,63}$/u.test(configured)) throw new Error("BINY_KEYCHAIN_SERVICE 必须是 com.biny. 开头的服务名。");
  return configured;
}
export const CREDENTIAL_TRANSACTION_JOURNAL = ".credentials.transaction.json";

export type ProviderCredentialKind = "apiKey" | "refreshToken";

export interface CredentialStore {
  readonly persistent: boolean;
  get(account: string): Promise<string | undefined>;
  set(account: string, value: string): Promise<void>;
  delete(account: string): Promise<void>;
  observeCredentialRevisions?(revisions: Readonly<Record<string, string>> | undefined): void;
}

type CredentialTransactionStage =
  | "prepared"
  | "credentials_applied"
  | "config_applied"
  | "rolling_back"
  | "rolled_back"
  | "finalizing";

interface CredentialTransactionMutation {
  account: string;
  beforeAccount: string;
  beforePresent: boolean;
  targetAccount: string;
  targetPresent: boolean;
}

interface CredentialTransactionJournal {
  version: 1;
  id: string;
  deferredFor?: string;
  stage: CredentialTransactionStage;
  beforeRevision: string;
  targetRevision: string;
  mutations: CredentialTransactionMutation[];
}

export type DeferredCredentialTransactionStatus = "missing" | "before" | "target";

export interface CredentialTransactionOptions {
  deferredFor?: string;
}

export class CredentialRecoveryRequiredError extends Error {
  readonly name = "CredentialRecoveryRequiredError";

  constructor(message: string, readonly cause?: unknown) {
    super(message);
  }
}

export interface KeychainCommandResult {
  stdout: string;
  stderr?: string;
}

export type KeychainCommand = (command: string, args: string[], input?: string) => Promise<KeychainCommandResult>;

export class MacKeychainCredentialStore implements CredentialStore {
  readonly persistent = true;
  private readonly cache = new Map<string, string | undefined>();
  private readonly cacheReadGenerations = new Map<string, symbol>();
  private observedCredentialRevisions = new Map<string, string>();

  constructor(
    private readonly run: KeychainCommand = async (command, args, input) => {
      return await runKeychainCommand(command, args, input);
    }
  ) {}

  observeCredentialRevisions(revisions: Readonly<Record<string, string>> | undefined): void {
    const next = new Map(Object.entries(revisions ?? {}));
    for (const account of new Set([...this.observedCredentialRevisions.keys(), ...next.keys()])) {
      if (this.observedCredentialRevisions.get(account) !== next.get(account)) this.invalidateCache(account);
    }
    this.observedCredentialRevisions = next;
  }

  private invalidateCache(account: string): void {
    this.cache.delete(account);
    this.cacheReadGenerations.delete(account);
  }

  async get(account: string): Promise<string | undefined> {
    if (this.cache.has(account)) return this.cache.get(account);
    const generation = Symbol();
    this.cacheReadGenerations.set(account, generation);
    try {
      const result = await this.run("security", ["find-generic-password", "-s", keychainService(), "-a", account, "-w"]);
      const value = result.stdout.trim();
      const resolved = value || undefined;
      if (this.cacheReadGenerations.get(account) === generation) this.cache.set(account, resolved);
      return resolved;
    } catch (error) {
      if (isKeychainItemMissing(error)) {
        if (this.cacheReadGenerations.get(account) === generation) this.cache.set(account, undefined);
        return undefined;
      }
      throw keychainError("读取", account, error);
    } finally {
      if (this.cacheReadGenerations.get(account) === generation) this.cacheReadGenerations.delete(account);
    }
  }

  async set(account: string, value: string): Promise<void> {
    try {
      await this.run("security", ["add-generic-password", "-U", "-s", keychainService(), "-a", account, "-w"], `${value}\n`);
      this.invalidateCache(account);
      this.cache.set(account, value);
    } catch (error) {
      throw keychainError("保存", account, error);
    }
  }

  async delete(account: string): Promise<void> {
    try {
      await this.run("security", ["delete-generic-password", "-s", keychainService(), "-a", account]);
      this.invalidateCache(account);
    } catch (error) {
      if (isKeychainItemMissing(error)) {
        this.invalidateCache(account);
        return;
      }
      throw keychainError("删除", account, error);
    }
  }
}

export class EnvironmentCredentialStore implements CredentialStore {
  readonly persistent = false;

  async get(_account: string): Promise<string | undefined> {
    return undefined;
  }

  async set(_account: string, _value: string): Promise<void> {
    throw new Error("当前平台不支持持久化模型凭据，请改用 providers.<alias>.apiKeyEnv 环境变量。");
  }

  async delete(_account: string): Promise<void> {}
}

export function createCredentialStore(platform = process.platform): CredentialStore {
  return platform === "darwin" && !isTestProcess() ? new MacKeychainCredentialStore() : new EnvironmentCredentialStore();
}

export function providerCredentialAccount(providerAlias: string, kind: ProviderCredentialKind): string {
  return `provider:${providerAlias}:${kind}`;
}

export function applyStoredCredentials(config: AgentConfig, store: CredentialStore): Promise<AgentConfig> {
  return loadStoredCredentials(config, store);
}

export async function loadStoredCredentials(config: AgentConfig, store: CredentialStore): Promise<AgentConfig> {
  store.observeCredentialRevisions?.(config.credentialRevisions);
  const next = structuredClone(config);
  const providers = Object.entries(next.providers);
  const mcpServers = Object.values(next.extensions.mcp);
  const [providerCredentials, mcpEnvValues, mcpHeaderValues] = await Promise.all([
    Promise.all(providers.map(async ([alias]) => ({
      apiKey: await store.get(providerCredentialAccount(alias, "apiKey")),
      refreshToken: await store.get(providerCredentialAccount(alias, "refreshToken"))
    }))),
    Promise.all(mcpServers.map(async (server) => await readReferencedCredentials(store, server.credentialRefs?.env))),
    Promise.all(mcpServers.map(async (server) => await readReferencedCredentials(store, server.credentialRefs?.headers)))
  ]);
  providers.forEach(([, provider], index) => {
    const { apiKey, refreshToken } = providerCredentials[index]!;
    if (apiKey) provider.apiKey = apiKey;
    if (provider.oauth && refreshToken) provider.oauth.refreshToken = refreshToken;
  });
  mcpServers.forEach((server, index) => {
    applyReferencedCredentials(server, "env", mcpEnvValues[index]!);
    applyReferencedCredentials(server, "headers", mcpHeaderValues[index]!);
  });
  return next;
}

async function readReferencedCredentials(
  store: CredentialStore,
  refs: Record<string, string> | undefined
): Promise<Array<{ key: string; value: string | undefined }>> {
  return await Promise.all(Object.entries(refs ?? {}).map(async ([key, account]) => ({
    key,
    value: await store.get(account)
  })));
}

function applyReferencedCredentials(
  server: McpServerConfig,
  location: "env" | "headers",
  values: Array<{ key: string; value: string | undefined }>
): void {
  for (const { key, value } of values) {
    if (value === undefined) continue;
    server[location] ??= {};
    server[location][key] = value;
  }
}

export async function saveConfigAndStoredCredentials(
  config: AgentConfig,
  previous: AgentConfig,
  store: CredentialStore,
  journalPath: string,
  persistConfig: () => Promise<void>,
  loadConfigDocument: () => Promise<AgentConfig>,
  options: CredentialTransactionOptions = {}
): Promise<void> {
  await recoverStoredCredentialTransaction(store, journalPath, loadConfigDocument);
  if (await readCredentialJournal(journalPath)) {
    throw new CredentialRecoveryRequiredError("已有延迟清理的 Keychain 事务，不能开始新的配置保存。");
  }
  synchronizeCredentialRevisions(config, previous);
  const journal = await prepareCredentialTransaction(
    config,
    previous,
    store,
    journalPath,
    options.deferredFor
  );
  if (!journal.mutations.length && journal.deferredFor === undefined) {
    await persistConfig();
    return;
  }
  try {
    if (journal.mutations.length) await applyCredentialMutationSide(journal, store, "target");
    journal.stage = "credentials_applied";
    await writeCredentialJournal(journalPath, journal);
    await persistConfig();
    journal.stage = "config_applied";
    await writeCredentialJournal(journalPath, journal);
    if (journal.deferredFor === undefined) {
      journal.stage = "finalizing";
      await writeCredentialJournal(journalPath, journal);
      await cleanupCredentialTransaction(journal, store, journalPath);
    }
  } catch (error) {
    try {
      await recoverStoredCredentialTransaction(store, journalPath, loadConfigDocument);
    } catch (recoveryError) {
      throw new CredentialRecoveryRequiredError(
        `配置保存失败，且 Keychain 补偿尚未完成：${safeCredentialError(recoveryError)}`,
        error
      );
    }
    throw error;
  }
}

export function synchronizeCredentialRevisions(config: AgentConfig, previous: AgentConfig): void {
  const targetValues = storedCredentialValues(config, previous);
  const previousValues = storedCredentialValues(previous, previous);
  const revisions = { ...(previous.credentialRevisions ?? {}), ...(config.credentialRevisions ?? {}) };
  for (const [account, target] of targetValues) {
    const candidateRevision = config.credentialRevisions?.[account];
    const previousRevision = previous.credentialRevisions?.[account];
    if (target === previousValues.get(account)) {
      revisions[account] = candidateRevision ?? previousRevision ?? randomUUID();
    } else if (candidateRevision !== undefined && candidateRevision !== previousRevision) {
      revisions[account] = candidateRevision;
    } else {
      revisions[account] = randomUUID();
    }
  }
  config.credentialRevisions = revisions;
}

export async function recoverStoredCredentialTransaction(
  store: CredentialStore,
  journalPath: string,
  loadConfigDocument: () => Promise<AgentConfig>
): Promise<void> {
  const journal = await readCredentialJournal(journalPath);
  if (!journal) return;
  if (journal.stage === "finalizing" || journal.stage === "rolled_back") {
    await cleanupCredentialTransaction(journal, store, journalPath);
    return;
  }
  const currentRevision = configDocumentRevision(await loadConfigDocument());
  const side = credentialTransactionSide(journal, currentRevision);
  await applyCredentialMutationSide(journal, store, side);
  if (journal.deferredFor === undefined) {
    journal.stage = side === "target" ? "finalizing" : "rolled_back";
    await writeCredentialJournal(journalPath, journal);
    await cleanupCredentialTransaction(journal, store, journalPath);
  }
}

export async function deferredCredentialTransactionStatus(
  store: CredentialStore,
  journalPath: string,
  loadConfigDocument: () => Promise<AgentConfig>,
  deferredFor: string
): Promise<DeferredCredentialTransactionStatus> {
  await recoverStoredCredentialTransaction(store, journalPath, loadConfigDocument);
  const journal = await readCredentialJournal(journalPath);
  if (!journal) return "missing";
  assertDeferredTransaction(journal, deferredFor);
  return credentialTransactionSide(journal, configDocumentRevision(await loadConfigDocument()));
}

export async function finalizeDeferredCredentialTransaction(
  store: CredentialStore,
  journalPath: string,
  loadConfigDocument: () => Promise<AgentConfig>,
  deferredFor: string
): Promise<void> {
  await recoverStoredCredentialTransaction(store, journalPath, loadConfigDocument);
  const journal = await readCredentialJournal(journalPath);
  if (!journal) return;
  assertDeferredTransaction(journal, deferredFor);
  const side = credentialTransactionSide(journal, configDocumentRevision(await loadConfigDocument()));
  if (side !== "target") {
    throw new CredentialRecoveryRequiredError("Keychain 延迟事务尚未到达 target，不能 finalize。");
  }
  journal.stage = "finalizing";
  await writeCredentialJournal(journalPath, journal);
  await cleanupCredentialTransaction(journal, store, journalPath);
}

export async function rollbackDeferredCredentialTransaction(
  store: CredentialStore,
  journalPath: string,
  loadConfigDocument: () => Promise<AgentConfig>,
  deferredFor: string,
  persistRollback?: () => Promise<void>
): Promise<DeferredCredentialTransactionStatus> {
  const journal = await readCredentialJournal(journalPath);
  if (!journal) {
    await persistRollback?.();
    return "missing";
  }
  assertDeferredTransaction(journal, deferredFor);
  if (journal.stage === "finalizing") {
    throw new CredentialRecoveryRequiredError("Keychain 延迟事务已经进入 finalize，不能再切换到 rollback。");
  }
  if (journal.stage === "rolled_back") {
    await persistRollback?.();
    await cleanupCredentialTransaction(journal, store, journalPath);
    return "before";
  }
  const side = credentialTransactionSide(journal, configDocumentRevision(await loadConfigDocument()));
  journal.stage = "rolling_back";
  await writeCredentialJournal(journalPath, journal);
  await applyCredentialMutationSide(journal, store, "before");
  await persistRollback?.();
  journal.stage = "rolled_back";
  await writeCredentialJournal(journalPath, journal);
  await cleanupCredentialTransaction(journal, store, journalPath);
  return side;
}

async function prepareCredentialTransaction(
  config: AgentConfig,
  previous: AgentConfig,
  store: CredentialStore,
  journalPath: string,
  deferredFor?: string
): Promise<CredentialTransactionJournal> {
  const id = randomUUID();
  const targets = storedCredentialValues(config, previous);
  const mutations: CredentialTransactionMutation[] = [];
  const stagedAccounts: string[] = [];
  try {
    for (const [account, target] of targets) {
      const before = await store.get(account);
      if (before === target) continue;
      const accountHash = createHash("sha256").update(account).digest("hex").slice(0, 20);
      const beforeAccount = `settings-tx:${id}:${accountHash}:before`;
      const targetAccount = `settings-tx:${id}:${accountHash}:target`;
      if (before !== undefined) {
        await store.set(beforeAccount, before);
        stagedAccounts.push(beforeAccount);
      }
      if (target !== undefined) {
        await store.set(targetAccount, target);
        stagedAccounts.push(targetAccount);
      }
      mutations.push({
        account,
        beforeAccount,
        beforePresent: before !== undefined,
        targetAccount,
        targetPresent: target !== undefined
      });
    }
    const journal: CredentialTransactionJournal = {
      version: 1,
      id,
      deferredFor,
      stage: "prepared",
      beforeRevision: configDocumentRevision(previous),
      targetRevision: configDocumentRevision(config),
      mutations
    };
    if (mutations.length || deferredFor !== undefined) await writeCredentialJournal(journalPath, journal);
    return journal;
  } catch (error) {
    await Promise.allSettled(stagedAccounts.map(async (account) => await store.delete(account)));
    throw error;
  }
}

function storedCredentialValues(config: AgentConfig, previous: AgentConfig): Map<string, string | undefined> {
  const values = new Map<string, string | undefined>();
  const aliases = new Set([...Object.keys(previous.providers), ...Object.keys(config.providers)]);
  for (const alias of aliases) {
    const provider = config.providers[alias];
    values.set(providerCredentialAccount(alias, "apiKey"), provider?.apiKey);
    values.set(providerCredentialAccount(alias, "refreshToken"), provider?.oauth?.refreshToken);
  }
  for (const { account, value } of mcpCredentialValues(config)) values.set(account, value);
  for (const account of mcpCredentialAccounts(previous)) {
    if (!values.has(account)) values.set(account, undefined);
  }
  return values;
}

function mcpCredentialValues(config: AgentConfig): Array<{ account: string; value: string | undefined }> {
  const values: Array<{ account: string; value: string | undefined }> = [];
  for (const current of Object.values(config.extensions.mcp)) {
    for (const location of ["env", "headers"] as const) {
      for (const [key, account] of Object.entries(current.credentialRefs?.[location] ?? {})) {
        values.push({ account, value: current[location]?.[key] });
      }
    }
  }
  return values;
}

function mcpCredentialAccounts(config: AgentConfig): string[] {
  return Object.values(config.extensions.mcp).flatMap((server) => [
    ...Object.values(server.credentialRefs?.env ?? {}),
    ...Object.values(server.credentialRefs?.headers ?? {})
  ]);
}

async function applyCredentialMutationSide(
  journal: CredentialTransactionJournal,
  store: CredentialStore,
  side: "before" | "target"
): Promise<void> {
  for (const mutation of journal.mutations) {
    const present = side === "before" ? mutation.beforePresent : mutation.targetPresent;
    const stagedAccount = side === "before" ? mutation.beforeAccount : mutation.targetAccount;
    if (!present) {
      await store.delete(mutation.account);
      continue;
    }
    const value = await store.get(stagedAccount);
    if (value === undefined) throw new CredentialRecoveryRequiredError(`Keychain 临时备份缺失：${stagedAccount}`);
    await store.set(mutation.account, value);
  }
}

async function cleanupCredentialTransaction(
  journal: CredentialTransactionJournal,
  store: CredentialStore,
  journalPath: string
): Promise<void> {
  for (const mutation of journal.mutations) {
    await store.delete(mutation.beforeAccount);
    await store.delete(mutation.targetAccount);
  }
  await fs.unlink(journalPath).catch((error: unknown) => {
    if (!isNotFound(error)) throw error;
  });
}

async function writeCredentialJournal(journalPath: string, journal: CredentialTransactionJournal): Promise<void> {
  const temporary = `${journalPath}.tmp`;
  await fs.mkdir(path.dirname(journalPath), { recursive: true, mode: 0o700 });
  await fs.writeFile(temporary, `${JSON.stringify(journal, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  await fs.chmod(temporary, 0o600);
  await moveIntoPlace(temporary, journalPath);
}

const KEYCHAIN_COMMAND_TIMEOUT_MS = 30_000;

function runKeychainCommand(command: string, args: string[], input?: string): Promise<KeychainCommandResult> {
  if (isTestProcess()) throw new Error("Test processes must inject a credential store or Keychain command instead of accessing the user Keychain.");
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let stdinError: Error | undefined;
    let settled = false;
    const settle = (action: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      action();
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      settle(() => reject(new Error(`Keychain command timed out after ${String(KEYCHAIN_COMMAND_TIMEOUT_MS)}ms.`)));
    }, KEYCHAIN_COMMAND_TIMEOUT_MS);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => { stdout += chunk; });
    child.stderr.on("data", (chunk: string) => { stderr += chunk; });
    child.once("error", (error) => settle(() => reject(error)));
    child.once("close", (code, signal) => {
      if (code === 0 && stdinError) {
        settle(() => reject(stdinError));
        return;
      }
      if (code === 0) {
        settle(() => resolve({ stdout, stderr }));
        return;
      }
      const error = new Error(`Keychain command exited with ${code === null ? signal ?? "unknown status" : `code ${String(code)}`}.`);
      Object.assign(error, { code: code ?? signal, stderr, stdout });
      settle(() => reject(error));
    });
    child.stdin.once("error", (error: Error) => { stdinError = error; });
    child.stdin.end(input);
  });
}

async function readCredentialJournal(journalPath: string): Promise<CredentialTransactionJournal | undefined> {
  let raw: unknown;
  try {
    raw = JSON.parse(await fs.readFile(journalPath, "utf8"));
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw new CredentialRecoveryRequiredError(`Keychain 事务 journal 无法读取：${safeCredentialError(error)}`);
  }
  if (!isCredentialTransactionJournal(raw)) {
    throw new CredentialRecoveryRequiredError("Keychain 事务 journal 格式无效。");
  }
  return raw;
}

function isCredentialTransactionJournal(value: unknown): value is CredentialTransactionJournal {
  if (typeof value !== "object" || value === null) return false;
  const journal = value as Partial<CredentialTransactionJournal>;
  return journal.version === 1
    && typeof journal.id === "string"
    && (journal.deferredFor === undefined || typeof journal.deferredFor === "string")
    && (journal.stage === "prepared"
      || journal.stage === "credentials_applied"
      || journal.stage === "config_applied"
      || journal.stage === "rolling_back"
      || journal.stage === "rolled_back"
      || journal.stage === "finalizing")
    && typeof journal.beforeRevision === "string"
    && typeof journal.targetRevision === "string"
    && Array.isArray(journal.mutations)
    && journal.mutations.every((mutation) => typeof mutation.account === "string"
      && typeof mutation.beforeAccount === "string"
      && typeof mutation.beforePresent === "boolean"
      && typeof mutation.targetAccount === "string"
      && typeof mutation.targetPresent === "boolean");
}

function credentialTransactionSide(
  journal: CredentialTransactionJournal,
  currentRevision: string
): "before" | "target" {
  const revisionIsBefore = currentRevision === journal.beforeRevision;
  const revisionIsTarget = currentRevision === journal.targetRevision;
  if (!revisionIsBefore && !revisionIsTarget) {
    throw new CredentialRecoveryRequiredError("配置 revision 已离开凭据事务的 before/target 状态，无法安全自动恢复。");
  }
  if (journal.stage === "rolling_back" || journal.stage === "rolled_back") return "before";
  return revisionIsTarget
    && (journal.targetRevision !== journal.beforeRevision || journal.stage === "config_applied" || journal.stage === "finalizing")
    ? "target"
    : "before";
}

function assertDeferredTransaction(journal: CredentialTransactionJournal, deferredFor: string): void {
  if (journal.deferredFor !== deferredFor) {
    throw new CredentialRecoveryRequiredError(
      `Keychain 延迟事务不属于当前设置事务：expected ${deferredFor}, actual ${journal.deferredFor ?? "none"}。`
    );
  }
}

function safeCredentialError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isKeychainItemMissing(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = "code" in error ? error.code : undefined;
  const stderr = "stderr" in error && typeof error.stderr === "string" ? error.stderr : "";
  return code === 44 || /could not be found|SecKeychainSearchCopyNext|The specified item could not be found/i.test(stderr);
}
function keychainError(action: string, account: string, error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  return new Error(`无法${action} macOS Keychain 凭据 ${account}：${message}`);
}
