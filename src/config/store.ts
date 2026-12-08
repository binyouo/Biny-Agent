import { promises as fs } from "node:fs";
import path from "node:path";
import { CONFIG_FILE, applyProjectSettings, loadConfig, loadEffectiveProjectSettings, saveConfig, type ConfigPathOptions } from "./loader.js";
import {
  applyStoredCredentials,
  CREDENTIAL_TRANSACTION_JOURNAL,
  createCredentialStore,
  deferredCredentialTransactionStatus,
  finalizeDeferredCredentialTransaction,
  recoverStoredCredentialTransaction,
  rollbackDeferredCredentialTransaction,
  saveConfigAndStoredCredentials,
  type DeferredCredentialTransactionStatus,
  type CredentialStore
} from "./credentials.js";
import type { AgentConfig } from "./schema.js";
import {
  assertConfigRevision,
  ConfigRevisionConflictError,
  configDocumentRevision,
  withGlobalConfigWriteLock,
  type VersionedConfigSnapshot
} from "./versioned.js";
import { globalConfigDir } from "./paths.js";

const configUpdateMaxAttempts = 3;

export interface AgentConfigStore {
  configPath?(): string;
  load(workspaceRoot?: string): Promise<AgentConfig>;
  save(config: AgentConfig, workspaceRoot?: string): Promise<void>;
  supportsDetachedRuntimeHost?: boolean;
  revision?(): number;
  loadVersioned?(workspaceRoot?: string): Promise<VersionedConfigSnapshot>;
  saveVersioned?(config: AgentConfig, expectedRevision: string, workspaceRoot?: string): Promise<VersionedConfigSnapshot>;
  saveVersionedDeferred?(
    config: AgentConfig,
    expectedRevision: string,
    deferredFor: string,
    workspaceRoot?: string
  ): Promise<VersionedConfigSnapshot>;
  deferredCredentialStatus?(
    deferredFor: string,
    workspaceRoot?: string
  ): Promise<DeferredCredentialTransactionStatus>;
  finalizeDeferredCredentials?(deferredFor: string, workspaceRoot?: string): Promise<void>;
  rollbackVersionedDeferred?(
    before: AgentConfig,
    targetRevision: string,
    deferredFor: string,
    workspaceRoot?: string
  ): Promise<"not_needed" | "completed" | "failed">;
  rollbackDeferredCredentials?(
    deferredFor: string,
    workspaceRoot?: string
  ): Promise<"not_needed" | "completed" | "failed">;
}

export interface FileConfigStoreOptions {
  credentialStore?: CredentialStore;
  globalDir?: string;
}

export async function updateConfig(
  store: AgentConfigStore,
  workspaceRoot: string | undefined,
  update: (config: AgentConfig) => AgentConfig
): Promise<AgentConfig> {
  const loadVersioned = store.loadVersioned?.bind(store);
  const saveVersioned = store.saveVersioned?.bind(store);
  if (loadVersioned === undefined || saveVersioned === undefined) {
    throw new Error("Configuration updates require a versioned config store.");
  }

  for (let attempt = 0; attempt < configUpdateMaxAttempts; attempt += 1) {
    const current = await loadVersioned(workspaceRoot);
    const next = update(current.config);
    try {
      return (await saveVersioned(next, current.revision, workspaceRoot)).config;
    } catch (error) {
      if (!(error instanceof ConfigRevisionConflictError) || attempt === configUpdateMaxAttempts - 1) throw error;
    }
  }

  throw new Error("Configuration update retry limit was reached.");
}

export function createFileConfigStore(workspaceRoot: string, options: FileConfigStoreOptions = {}): AgentConfigStore {
  return new FileConfigStore(workspaceRoot, options);
}

export class FileConfigStore implements AgentConfigStore {
  readonly supportsDetachedRuntimeHost: boolean;
  private currentRevision = 0;
  private writeTail = Promise.resolve();
  private readonly credentials: CredentialStore;
  private readonly configRoot: string;
  private readonly pathOptions: ConfigPathOptions;
  private readonly journalPath: string;

  constructor(private readonly workspaceRoot: string, options: FileConfigStoreOptions = {}) {
    this.credentials = options.credentialStore ?? createCredentialStore();
    this.configRoot = options.globalDir ?? globalConfigDir();
    this.pathOptions = { globalDir: path.resolve(this.configRoot) === path.resolve(globalConfigDir()) ? undefined : this.configRoot };
    this.journalPath = path.join(this.configRoot, CREDENTIAL_TRANSACTION_JOURNAL);
    this.supportsDetachedRuntimeHost = options.credentialStore === undefined;
  }

  configPath = (): string => path.join(this.configRoot, CONFIG_FILE);
  revision = (): number => this.currentRevision;

  private transaction<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.writeTail.then(() => withGlobalConfigWriteLock(this.configRoot, operation));
    this.writeTail = run.then(() => undefined, () => undefined);
    return run;
  }

  private async loadUnlocked(workspaceRoot: string): Promise<AgentConfig> {
    const loadDocument = () => loadConfig(workspaceRoot, this.pathOptions);
    await recoverStoredCredentialTransaction(this.credentials, this.journalPath, loadDocument);
    let document = await loadDocument();
    if (Object.values(document.providers).some(provider => Boolean(provider.apiKey || provider.oauth?.refreshToken))) {
      if (!this.credentials.persistent) {
        throw new Error("配置文件包含明文凭据，但当前平台没有持久凭据存储；请改用 providers.<alias>.apiKeyEnv。");
      }
      const target = structuredClone(document);
      await saveConfigAndStoredCredentials(
        target, document, this.credentials, this.journalPath,
        () => saveConfig(workspaceRoot, target, this.pathOptions), loadDocument
      );
      document = await loadDocument();
      this.currentRevision += 1;
    }
    return await applyStoredCredentials(document, this.credentials);
  }

  private async saveUnlocked(config: AgentConfig, workspaceRoot: string, deferredFor?: string): Promise<void> {
    const previous = await this.loadUnlocked(workspaceRoot);
    if (deferredFor !== undefined) {
      const effective = applyProjectSettings(config, await loadEffectiveProjectSettings(workspaceRoot, this.pathOptions));
      if (configDocumentRevision(effective) !== configDocumentRevision(config)) {
        throw new Error("延迟配置事务不能修改被项目设置覆盖的字段；请使用全局配置视图修改。");
      }
    }
    await saveConfigAndStoredCredentials(
      config, previous, this.credentials, this.journalPath,
      () => saveConfig(workspaceRoot, config, this.pathOptions),
      () => loadConfig(workspaceRoot, this.pathOptions), { deferredFor }
    );
    this.currentRevision += 1;
  }

  private async hasPendingCredentialJournal(): Promise<boolean> {
    try {
      await fs.lstat(this.journalPath);
      return true;
    } catch (error) {
      return !(typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT");
    }
  }

  load = async (workspaceRoot = this.workspaceRoot): Promise<AgentConfig> => {
    // 常规只读跳过全局文件写锁；存在未恢复 journal 或明文凭据迁移需求时自动升级回锁内事务。
    await this.writeTail;
    if (await this.hasPendingCredentialJournal()) {
      return await this.transaction(() => this.loadUnlocked(workspaceRoot));
    }
    // 首次运行时目录可能还不存在；加锁的事务会先建好目录，按原路径读取。
    const document = await loadConfig(workspaceRoot, this.pathOptions).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    });
    if (!document || Object.values(document.providers).some(provider => Boolean(provider.apiKey || provider.oauth?.refreshToken))) {
      return await this.transaction(() => this.loadUnlocked(workspaceRoot));
    }
    const revision = configDocumentRevision(document);
    const config = await applyStoredCredentials(document, this.credentials);
    // 无锁读取期间若有写入开始或已完成，文档与凭据可能来自不同版本；回到锁内重读，避免旧端点配新凭据。
    const current = await loadConfig(workspaceRoot, this.pathOptions).catch(() => undefined);
    if (await this.hasPendingCredentialJournal() || current === undefined || configDocumentRevision(current) !== revision) {
      return await this.transaction(() => this.loadUnlocked(workspaceRoot));
    }
    return config;
  }

  save = (config: AgentConfig, workspaceRoot = this.workspaceRoot): Promise<void> => {
    return this.transaction(() => this.saveUnlocked(config, workspaceRoot));
  }

  // 版本化快照用于读改写，和写入串行，读到的版本即调用开始时已提交的版本。
  loadVersioned = (workspaceRoot = this.workspaceRoot): Promise<VersionedConfigSnapshot> => {
    return this.transaction(async () => {
      const config = await this.loadUnlocked(workspaceRoot);
      return { config, revision: configDocumentRevision(config) };
    });
  }

  saveVersioned = (config: AgentConfig, expectedRevision: string, workspaceRoot = this.workspaceRoot): Promise<VersionedConfigSnapshot> => {
    return this.saveVersionedTransaction(config, expectedRevision, workspaceRoot);
  }

  saveVersionedDeferred = (config: AgentConfig, expectedRevision: string, deferredFor: string, workspaceRoot = this.workspaceRoot): Promise<VersionedConfigSnapshot> => {
    return this.saveVersionedTransaction(config, expectedRevision, workspaceRoot, deferredFor);
  }

  private saveVersionedTransaction(config: AgentConfig, expectedRevision: string, workspaceRoot: string, deferredFor?: string): Promise<VersionedConfigSnapshot> {
    return this.transaction(async () => {
      assertConfigRevision(expectedRevision, await this.loadUnlocked(workspaceRoot));
      await this.saveUnlocked(config, workspaceRoot, deferredFor);
      const saved = await this.loadUnlocked(workspaceRoot);
      return { config: saved, revision: configDocumentRevision(saved) };
    });
  }

  deferredCredentialStatus = (deferredFor: string, workspaceRoot = this.workspaceRoot): Promise<DeferredCredentialTransactionStatus> => {
    return this.transaction(() => deferredCredentialTransactionStatus(
      this.credentials, this.journalPath, () => loadConfig(workspaceRoot, this.pathOptions), deferredFor
    ));
  }

  finalizeDeferredCredentials = (deferredFor: string, workspaceRoot = this.workspaceRoot): Promise<void> => {
    return this.transaction(() => finalizeDeferredCredentialTransaction(
      this.credentials, this.journalPath, () => loadConfig(workspaceRoot, this.pathOptions), deferredFor
    ));
  }

  rollbackVersionedDeferred = async (before: AgentConfig, targetRevision: string, deferredFor: string, workspaceRoot = this.workspaceRoot): Promise<"not_needed" | "completed" | "failed"> => {
    try {
      return await this.transaction(async () => {
        const loadDocument = () => loadConfig(workspaceRoot, this.pathOptions);
        await recoverStoredCredentialTransaction(this.credentials, this.journalPath, loadDocument);
        const currentRevision = configDocumentRevision(await loadDocument());
        const beforeRevision = configDocumentRevision(before);
        const configNeedsRollback = currentRevision === targetRevision && targetRevision !== beforeRevision;
        if (!configNeedsRollback && currentRevision !== beforeRevision) return "failed";
        const credentialSide = await rollbackDeferredCredentialTransaction(
          this.credentials, this.journalPath, loadDocument, deferredFor,
          configNeedsRollback ? async () => {
            await saveConfig(workspaceRoot, before, this.pathOptions);
            assertConfigRevision(beforeRevision, await loadDocument());
          } : undefined
        );
        if (configNeedsRollback) this.currentRevision += 1;
        return configNeedsRollback || credentialSide === "target" ? "completed" : "not_needed";
      });
    } catch { return "failed"; }
  }

  rollbackDeferredCredentials = async (deferredFor: string, workspaceRoot = this.workspaceRoot): Promise<"not_needed" | "completed" | "failed"> => {
    try {
      return await this.transaction(async () => {
        const side = await rollbackDeferredCredentialTransaction(
          this.credentials, this.journalPath, () => loadConfig(workspaceRoot, this.pathOptions), deferredFor
        );
        return side === "target" ? "completed" : "not_needed";
      });
    } catch { return "failed"; }
  }
}
