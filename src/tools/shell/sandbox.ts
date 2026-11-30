import { realpathSync } from "node:fs";
import path from "node:path";
import { compileDeniedPaths } from "../../permission/pathPolicy.js";

export type SandboxMode = "off" | "workspace-write";

export interface SandboxOptions {
  mode: SandboxMode;
  allowNetwork: boolean;
  denyPaths?: readonly string[];
  allowDesktopControl?: boolean;
}

export interface SandboxedCommand {
  command: string;
  applied: boolean;
  reason?: string;
}

function writableRoots(workspaceRoot: string, homeDirectory: string, temporaryDirectory: string): string[] {
  return [
    workspaceRoot,
    temporaryDirectory,
    "/private/tmp",
    "/private/var/tmp",
    "/dev",
    path.join(homeDirectory, ".npm"),
    path.join(homeDirectory, ".cache"),
    path.join(homeDirectory, "Library", "Caches"),
    path.join(homeDirectory, ".pnpm-store")
  ];
}

export function buildSeatbeltProfile(workspaceRoot: string, options: SandboxOptions, environment: {
  home: string;
  temporaryDirectory: string;
}): string {
  const roots = writableRoots(path.resolve(workspaceRoot), environment.home, environment.temporaryDirectory);
  const writable = [...new Set(roots.flatMap((entry) => [entry, realPath(entry)]))]
    .map((entry) => `  (subpath ${quoteScheme(entry)})`)
    .join("\n");
  const denied = compileDeniedPaths(options.denyPaths ?? [], workspaceRoot);
  return [
    "(version 1)",
    "(allow default)",
    ...(options.mode === "workspace-write" ? ["(deny file-write*)", "(allow file-write*", writable, ")"] : []),
    '(allow file-write-data (literal "/dev/null") (literal "/dev/zero") (literal "/dev/dtracehelper"))',
    ...(options.allowNetwork ? [] : ["(deny network*)"]),
    ...(options.allowDesktopControl === false ? [
      "(deny appleevent-send)",
      "(deny hid-control)",
      '(deny mach-lookup (global-name "com.apple.windowserver.active") (global-name "com.apple.coreservices.appleevents") (global-name-regex "^com[.]apple[.]axserver.*$"))',
      '(deny network-outbound (remote unix-socket (regex ".*/biny-computer-use[^/]*[.]sock$")))'
    ] : []),
    ...denied.patterns
      .map((pattern) => `(deny file-read* file-write* (regex ${quoteScheme(pattern)}))`),
    ...denied.ancestors.map((entry) => `(deny file-write-unlink (literal ${quoteScheme(entry)}))`),
    ""
  ].join("\n");
}

export function sandboxCommand(
  command: string,
  workspaceRoot: string,
  options: SandboxOptions,
  environment: { platform: NodeJS.Platform; home: string; temporaryDirectory: string }
): SandboxedCommand {
  const requested = options.mode !== "off" || !options.allowNetwork || options.allowDesktopControl === false;
  if (!requested && !options.denyPaths?.length) {
    return { command, applied: false, reason: "sandbox is disabled and no path or network restrictions are configured" };
  }
  if (environment.platform !== "darwin") {
    if (requested) throw new Error(`Cannot enforce command sandbox restrictions on ${environment.platform}; command was not started.`);
    return { command, applied: false, reason: `denied paths cannot be enforced for shell commands on ${environment.platform}` };
  }
  const profile = buildSeatbeltProfile(workspaceRoot, options, environment);
  return {
    command: `/usr/bin/sandbox-exec -p ${shellQuote(profile)} /bin/sh -c ${shellQuote(command)}`,
    applied: true
  };
}

export function describeSandbox(options: SandboxOptions, platform: NodeJS.Platform): string {
  if (options.mode === "off" && options.allowNetwork && !options.denyPaths?.length && options.allowDesktopControl !== false) return "off";
  if (platform !== "darwin") return `requested but unavailable on ${platform}`;
  return [
    options.mode === "workspace-write" ? "workspace-write" : "unrestricted writes",
    options.denyPaths?.length ? "denied paths enforced" : undefined,
    options.allowNetwork ? undefined : "no network",
    options.allowDesktopControl === false ? "no desktop control" : undefined
  ].filter(Boolean).join(", ");
}

function quoteScheme(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function realPath(value: string): string {
  try {
    return realpathSync.native(value);
  } catch {
    return value;
  }
}
