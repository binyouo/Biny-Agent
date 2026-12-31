import { randomBytes } from "node:crypto";
import { constants, promises as fs, type BigIntStats, type Stats } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";
import { configSchema, defaultConfig, type AgentConfig } from "./schema.js";
import { assertTestStatePathIsolated, globalConfigDir } from "./paths.js";
import { loadProjectSettings, type ProjectSettings } from "./projectSettings.js";
import { trustedProjectSettings } from "./projectTrust.js";
import { isAlreadyExists, isNotFound, isSymbolicLinkError, moveIntoPlace, noFollowFlag } from "../utils/fs.js";

export const CONFIG_FILE = "config.json";
export const maxConfigFileBytes = 1024 * 1024;

interface ConfigLocation {
  root: string;
  filePath: string;
  device: number;
  inode: number;
}

export interface ConfigPathOptions {
  globalDir?: string;
}

let parsedDefaultConfigCache: AgentConfig | undefined;
function cloneDefaultConfig(): AgentConfig {
  parsedDefaultConfigCache ??= configSchema.parse(defaultConfig);
  return structuredClone(parsedDefaultConfigCache);
}

interface ParsedConfigCacheEntry {
  dev: bigint;
  ino: bigint;
  size: bigint;
  mtimeNs: bigint;
  ctimeNs: bigint;
  config: AgentConfig;
}

const parsedConfigCache = new Map<string, ParsedConfigCacheEntry>();
const maxParsedConfigCacheEntries = 32;

export async function loadConfig(workspaceRoot: string, options: ConfigPathOptions = {}): Promise<AgentConfig> {
  const [globalConfig, projectSettings] = await Promise.all([
    loadGlobalConfig(options),
    loadEffectiveProjectSettings(workspaceRoot, options)
  ]);
  if (Object.keys(projectSettings).length === 0) return globalConfig;
  return applyProjectSettings(globalConfig, projectSettings);
}

export async function loadEffectiveProjectSettings(workspaceRoot: string, options: ConfigPathOptions = {}): Promise<ProjectSettings> {
  const projectSettings = await loadProjectSettings(workspaceRoot);
  if (Object.keys(projectSettings).length === 0) return projectSettings;
  return (await trustedProjectSettings(workspaceRoot, projectSettings, options.globalDir ?? globalConfigDir())).settings;
}

export function applyProjectSettings(globalConfig: AgentConfig, projectSettings: ProjectSettings): AgentConfig {
  if (Object.keys(projectSettings).length === 0) return structuredClone(globalConfig);
  if (projectSettings.defaultModel && !globalConfig.models[projectSettings.defaultModel]) {
    throw new Error(
      `Project defaultModel "${projectSettings.defaultModel}" is not configured in global ${CONFIG_FILE}.`
    );
  }
  return configSchema.parse(deepMerge(globalConfig, projectSettings));
}

export async function loadGlobalConfig(options: ConfigPathOptions = {}): Promise<AgentConfig> {
  try {
    return await loadConfigFile(options.globalDir ?? globalConfigDir());
  } catch (error) {
    if (isNotFound(error)) return cloneDefaultConfig();
    throw error;
  }
}

export async function loadConfigFile(root: string): Promise<AgentConfig> {
  let location: ConfigLocation;
  try {
    location = await resolveConfigLocation(root);
  } catch (error) {
    if (isNotFound(error)) return cloneDefaultConfig();
    throw error;
  }
  let handle: FileHandle | undefined;
  try {
    const opened = await openExistingConfigWithStat(location);
    handle = opened.handle;
    let stat = opened.stat;
    if ((stat.mode & 0o777n) !== 0o600n) {
      await handle.chmod(0o600);
      stat = await handle.stat({ bigint: true });
    }
    const cached = parsedConfigCache.get(location.filePath);
    if (
      cached
      && cached.dev === stat.dev
      && cached.ino === stat.ino
      && cached.size === stat.size
      && cached.mtimeNs === stat.mtimeNs
      && cached.ctimeNs === stat.ctimeNs
    ) {
      return structuredClone(cached.config);
    }
    const raw = await readBoundedConfig(location, handle);
    const parsed = configSchema.parse(JSON.parse(raw));
    const afterStat = await handle.stat({ bigint: true });
    if (parsedConfigCache.size >= maxParsedConfigCacheEntries) parsedConfigCache.clear();
    parsedConfigCache.set(location.filePath, {
      dev: afterStat.dev,
      ino: afterStat.ino,
      size: afterStat.size,
      mtimeNs: afterStat.mtimeNs,
      ctimeNs: afterStat.ctimeNs,
      config: structuredClone(parsed)
    });
    return parsed;
  } catch (error) {
    if (isNotFound(error)) return cloneDefaultConfig();
    throw new Error(`Failed to load ${CONFIG_FILE}: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await handle?.close();
  }
}

export async function saveConfig(workspaceRoot: string, config: AgentConfig, options: ConfigPathOptions = {}): Promise<void> {
  const parsed = configSchema.parse(config);
  const projectSettings = await loadProjectSettings(workspaceRoot);
  const globalConfig = Object.keys(projectSettings).length
    ? await loadGlobalConfigOrDefault(options)
    : configSchema.parse(defaultConfig);
  const toPersist = preserveGlobalValuesForProjectOverrides(globalConfig, parsed, projectSettings);
  await saveConfigFile(options.globalDir ?? globalConfigDir(), toPersist);
}

export async function saveConfigFile(root: string, config: AgentConfig): Promise<void> {
  const parsed = configSchema.parse(config);
  await writeConfigDocumentFile(root, parsed);
}

async function writeConfigDocumentFile(root: string, settings: AgentConfig): Promise<void> {
  const serialized = serializeConfig(settings);
  if (Buffer.byteLength(serialized, "utf8") > maxConfigFileBytes) {
    throw new Error(`${CONFIG_FILE} exceeds the ${String(maxConfigFileBytes)}-byte size limit.`);
  }
  await ensureConfigDirectory(root);
  const location = await resolveConfigLocation(root);
  await validateOptionalExistingConfig(location, true);
  const temporaryPath = path.join(
    location.root,
    `${CONFIG_FILE}.${String(process.pid)}.${randomBytes(8).toString("hex")}.tmp`
  );
  let handle: FileHandle | undefined;
  let temporaryIdentity: Pick<Stats, "dev" | "ino"> | undefined;
  try {
    handle = await fs.open(temporaryPath, writeNewFlags(), 0o600);
    const temporaryStat = await assertTemporaryConfigBinding(location, temporaryPath, handle);
    temporaryIdentity = { dev: temporaryStat.dev, ino: temporaryStat.ino };
    await handle.writeFile(serialized, "utf8");
    await tightenConfigMode(handle);
    await handle.sync();
    await assertTemporaryConfigBinding(location, temporaryPath, handle);
    await assertConfigRoot(location);
    await validateOptionalExistingConfig(location, false);
    await moveIntoPlace(temporaryPath, location.filePath);
    parsedConfigCache.delete(location.filePath);
    await assertConfigBinding(location, handle);
    await tightenConfigMode(handle);
    await handle.sync();
  } finally {
    await handle?.close().catch(() => undefined);
    if (temporaryIdentity) await removeBoundTemporaryConfig(location, temporaryPath, temporaryIdentity);
  }
}

export async function ensureConfig(workspaceRoot: string, options: ConfigPathOptions = {}): Promise<void> {
  void workspaceRoot;
  const root = options.globalDir ?? globalConfigDir();
  assertTestStatePathIsolated(root);
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const location = await resolveConfigLocation(root);
  let existing: FileHandle | undefined;
  try {
    existing = await openExistingConfig(location);
    await tightenConfigMode(existing);
    return;
  } catch (error) {
    if (!isNotFound(error)) throw error;
  } finally {
    await existing?.close();
  }

  let created: FileHandle | undefined;
  try {
    await assertConfigRoot(location);
    created = await fs.open(location.filePath, writeNewFlags(), 0o600);
    await assertConfigBinding(location, created);
    await created.writeFile(serializeConfig(configSchema.parse(defaultConfig)), "utf8");
    await tightenConfigMode(created);
    await created.sync();
  } catch (error) {
    if (!isAlreadyExists(error)) throw error;
    const raced = await openExistingConfig(location);
    try {
      await tightenConfigMode(raced);
    } finally {
      await raced.close();
    }
  } finally {
    await created?.close();
  }
}

async function resolveConfigLocation(workspaceRoot: string): Promise<ConfigLocation> {
  assertTestStatePathIsolated(workspaceRoot);
  const root = await fs.realpath(path.resolve(workspaceRoot));
  const stat = await fs.lstat(root);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error("Configuration root must be a real directory.");
  }
  return { root, filePath: path.join(root, CONFIG_FILE), device: stat.dev, inode: stat.ino };
}

async function openExistingConfig(location: ConfigLocation): Promise<FileHandle> {
  return (await openExistingConfigWithStat(location)).handle;
}

async function openExistingConfigWithStat(location: ConfigLocation): Promise<{ handle: FileHandle; stat: BigIntStats }> {
  await assertConfigRoot(location);
  await assertSafeConfigLeaf(location.filePath);
  let handle: FileHandle;
  try {
    handle = await fs.open(location.filePath, constants.O_RDONLY | noFollowFlag());
  } catch (error) {
    if (isSymbolicLinkError(error)) throw unsafeConfigError();
    throw error;
  }
  try {
    await assertConfigBinding(location, handle);
    const stat = await handle.stat({ bigint: true });
    return { handle, stat };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

async function validateOptionalExistingConfig(location: ConfigLocation, tightenMode: boolean): Promise<void> {
  let handle: FileHandle | undefined;
  try {
    handle = await openExistingConfig(location);
    if (tightenMode) await tightenConfigMode(handle);
  } catch (error) {
    if (!isNotFound(error)) throw error;
  } finally {
    await handle?.close();
  }
}

async function assertConfigRoot(location: ConfigLocation): Promise<void> {
  const stat = await fs.lstat(location.root);
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.dev !== location.device || stat.ino !== location.inode) {
    throw new Error("Configuration root changed during access.");
  }
}

async function tightenConfigMode(handle: FileHandle): Promise<void> {
  if (((await handle.stat()).mode & 0o777) !== 0o600) await handle.chmod(0o600);
}

async function assertSafeConfigLeaf(filePath: string): Promise<void> {
  const stat = await fs.lstat(filePath);
  if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1) throw unsafeConfigError();
}

async function assertConfigBinding(location: ConfigLocation, handle: FileHandle): Promise<Stats> {
  const descriptorStat = await handle.stat();
  if (!descriptorStat.isFile() || descriptorStat.nlink !== 1) throw unsafeConfigError();
  await assertConfigRoot(location);
  const pathStat = await fs.lstat(location.filePath);
  if (
    pathStat.isSymbolicLink()
    || !pathStat.isFile()
    || pathStat.nlink !== 1
    || pathStat.dev !== descriptorStat.dev
    || pathStat.ino !== descriptorStat.ino
  ) {
    throw unsafeConfigError();
  }
  return descriptorStat;
}

async function readBoundedConfig(location: ConfigLocation, handle: FileHandle): Promise<string> {
  const initial = await assertConfigBinding(location, handle);
  if (initial.size > maxConfigFileBytes) throw configSizeError(initial.size);

  const chunks: Buffer[] = [];
  const readLimit = maxConfigFileBytes + 1;
  let bytesRead = 0;
  while (bytesRead < readLimit) {
    const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, readLimit - bytesRead));
    const result = await handle.read(chunk, 0, chunk.length, bytesRead);
    if (result.bytesRead === 0) break;
    chunks.push(chunk.subarray(0, result.bytesRead));
    bytesRead += result.bytesRead;
  }

  const current = await assertConfigBinding(location, handle);
  if (!sameConfigSnapshot(initial, current)) {
    throw new Error(`${CONFIG_FILE} changed while it was being read.`);
  }
  if (bytesRead > maxConfigFileBytes || current.size > maxConfigFileBytes) {
    throw configSizeError(Math.max(bytesRead, current.size));
  }
  return Buffer.concat(chunks, bytesRead).toString("utf8");
}

function sameConfigSnapshot(left: Stats, right: Stats): boolean {
  return left.dev === right.dev
    && left.ino === right.ino
    && left.size === right.size
    && left.mode === right.mode
    && left.nlink === right.nlink
    && left.mtimeMs === right.mtimeMs
    && left.ctimeMs === right.ctimeMs;
}

function configSizeError(actualBytes: number): Error {
  return new Error(`${CONFIG_FILE} is ${String(actualBytes)} bytes, exceeding the ${String(maxConfigFileBytes)}-byte size limit.`);
}

async function assertTemporaryConfigBinding(
  location: ConfigLocation,
  temporaryPath: string,
  handle: FileHandle
): Promise<Stats> {
  const descriptorStat = await handle.stat();
  if (!descriptorStat.isFile() || descriptorStat.nlink !== 1) throw unsafeConfigError();
  await assertConfigRoot(location);
  const pathStat = await fs.lstat(temporaryPath);
  if (
    pathStat.isSymbolicLink()
    || !pathStat.isFile()
    || pathStat.nlink !== 1
    || pathStat.dev !== descriptorStat.dev
    || pathStat.ino !== descriptorStat.ino
  ) {
    throw unsafeConfigError();
  }
  return descriptorStat;
}

async function removeBoundTemporaryConfig(
  location: ConfigLocation,
  temporaryPath: string,
  identity: Pick<Stats, "dev" | "ino">
): Promise<void> {
  try {
    await assertConfigRoot(location);
    const stat = await fs.lstat(temporaryPath);
    if (!stat.isSymbolicLink() && stat.isFile() && stat.nlink === 1 && stat.dev === identity.dev && stat.ino === identity.ino) {
      await fs.unlink(temporaryPath);
    }
  } catch {}
}

function writeNewFlags(): number {
  return constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | noFollowFlag();
}
function unsafeConfigError(): Error {
  return new Error(`${CONFIG_FILE} must be a single-link regular file, not a symbolic link or hardlink.`);
}
async function ensureConfigDirectory(root: string): Promise<void> {
  assertTestStatePathIsolated(root);
  try {
    const stat = await fs.lstat(root);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error("Configuration root must be a real directory.");
  } catch (error) {
    if (!isNotFound(error)) throw error;
    await fs.mkdir(root, { recursive: true, mode: 0o700 });
    const stat = await fs.lstat(root);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error("Configuration root must be a real directory.");
  }
  await fs.chmod(root, 0o700);
}

async function loadGlobalConfigOrDefault(options: ConfigPathOptions): Promise<AgentConfig> {
  return await loadGlobalConfig(options);
}

function deepMerge<T extends Record<string, unknown>>(base: T, overlay: Record<string, unknown>): T {
  const result: Record<string, unknown> = structuredClone(base);
  for (const [key, value] of Object.entries(overlay)) {
    if (isRecord(value) && isRecord(result[key])) {
      result[key] = deepMerge(result[key], value);
    } else {
      result[key] = structuredClone(value);
    }
  }
  return result as T;
}

function preserveGlobalValuesForProjectOverrides(
  globalConfig: AgentConfig,
  submitted: AgentConfig,
  projectSettings: ProjectSettings
): AgentConfig {
  const currentEffective = deepMerge(globalConfig, projectSettings);
  if (projectSettings.diagnostics?.commands) {
    currentEffective.diagnostics = configSchema.parse({
      ...globalConfig, diagnostics: currentEffective.diagnostics
    }).diagnostics;
  }
  const next = structuredClone(submitted);
  preserveOverrideLeaves(next as unknown as Record<string, unknown>, globalConfig as unknown as Record<string, unknown>, currentEffective as unknown as Record<string, unknown>, projectSettings as unknown as Record<string, unknown>);
  return configSchema.parse(next);
}

function preserveOverrideLeaves(
  submitted: Record<string, unknown>,
  globalConfig: Record<string, unknown>,
  effective: Record<string, unknown>,
  overrides: Record<string, unknown>
): void {
  for (const [key, override] of Object.entries(overrides)) {
    if (isRecord(override)) {
      const submittedChild = isRecord(submitted[key]) ? submitted[key] : {};
      const globalChild = isRecord(globalConfig[key]) ? globalConfig[key] : {};
      const effectiveChild = isRecord(effective[key]) ? effective[key] : {};
      preserveOverrideLeaves(submittedChild, globalChild, effectiveChild, override);
      submitted[key] = submittedChild;
    } else if (deepEqual(submitted[key], effective[key])) {
      submitted[key] = structuredClone(globalConfig[key]);
    }
  }
}

function serializeConfig(config: AgentConfig): string {
  const safe = structuredClone(config);
  for (const provider of Object.values(safe.providers)) {
    provider.apiKey = undefined;
    if (provider.oauth) provider.oauth.refreshToken = undefined;
  }
  for (const server of Object.values(safe.extensions.mcp)) {
    for (const key of Object.keys(server.credentialRefs?.env ?? {})) delete server.env?.[key];
    for (const key of Object.keys(server.credentialRefs?.headers ?? {})) delete server.headers?.[key];
  }
  const { goBackend, ...others } = safe;
  // 全局配置由多个版本共用，旧版本遇到不认识的顶层键会拒绝整个文件，因此没有打开或设置过时不写入。
  const unused = !goBackend.enabled && goBackend.binaryPath === undefined && !Object.values(goBackend.modules).includes(true);
  return `${JSON.stringify(unused ? others : safe, null, 2)}\n`;
}

function deepEqual(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
