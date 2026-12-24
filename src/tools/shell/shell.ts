import { existsSync } from "node:fs";
import path from "node:path";

export interface ShellPlan {
  readonly kind: "posix" | "pwsh" | "powershell" | "cmd";
  readonly executable: string;
}

export function detectShell(
  environment: { platform: NodeJS.Platform; env: NodeJS.ProcessEnv; fileExists: (file: string) => boolean }
    = { platform: process.platform, env: process.env, fileExists: existsSync }
): ShellPlan {
  if (environment.platform !== "win32") return { kind: "posix", executable: "/bin/sh" };
  const { env, fileExists } = environment;
  const directories = (env.Path ?? env.PATH ?? env.path ?? "").split(";").filter(Boolean).map((value) => value.replace(/^"(.*)"$/u, "$1"));
  const find = (name: string, fallback?: string): string | undefined => {
    const candidates = directories.map((directory) => path.win32.join(directory, name));
    if (fallback) candidates.push(fallback);
    return candidates.find((candidate) => path.win32.isAbsolute(candidate) && fileExists(candidate));
  };
  const pwsh = find("pwsh.exe", env.ProgramFiles ? path.win32.join(env.ProgramFiles, "PowerShell", "7", "pwsh.exe") : undefined);
  if (pwsh) return { kind: "pwsh", executable: pwsh };
  const systemRoot = env.SystemRoot ?? env.SYSTEMROOT;
  const powershell = find("powershell.exe", systemRoot ? path.win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe") : undefined);
  if (powershell) return { kind: "powershell", executable: powershell };
  return { kind: "cmd", executable: env.ComSpec ?? env.COMSPEC ?? (systemRoot ? path.win32.join(systemRoot, "System32", "cmd.exe") : "cmd.exe") };
}

let cachedShell: ShellPlan | undefined;
export function defaultShell(): ShellPlan { return cachedShell ??= detectShell(); }

export function shellGuidance(shell: ShellPlan): string {
  if (shell.kind === "posix") return "";
  const name = shell.kind === "pwsh" ? "PowerShell 7" : shell.kind === "powershell" ? "Windows PowerShell 5.1" : "cmd.exe";
  return ` Commands execute in ${name}; use ${shell.kind === "cmd" ? "cmd" : "PowerShell"} syntax.`;
}

/**
 * 普通 Windows 默认禁止 PowerShell 5.1 运行脚本，npm、pnpm 会解析成 .ps1 而失败。用户没有选过别的策略时，
 * 只为当前进程放宽到 PowerShell 7 的默认值：本机脚本可以运行，下载来的仍要签名。组策略始终优先。
 * 直接读公开的存放位置：Get-ExecutionPolicy 会触发模块自动发现，首次可能要十几秒。
 */
const allowLocalScripts = [
  "$__binyPolicy = $env:PSExecutionPolicyPreference",
  "foreach ($__binyHive in 'HKEY_CURRENT_USER', 'HKEY_LOCAL_MACHINE') { if (-not $__binyPolicy) { $__binyPolicy = [Microsoft.Win32.Registry]::GetValue($__binyHive + '\\SOFTWARE\\Microsoft\\PowerShell\\1\\ShellIds\\Microsoft.PowerShell', 'ExecutionPolicy', $null) } }",
  "if (-not $__binyPolicy -or $__binyPolicy -eq 'Restricted') { $env:PSExecutionPolicyPreference = 'RemoteSigned' }"
].join("; ");

export function shellCommandInvocation(shell: ShellPlan, command: string, env: NodeJS.ProcessEnv = process.env): { executable: string; args: string[]; env?: NodeJS.ProcessEnv; shell?: string } {
  if (shell.kind === "posix") return { executable: shell.executable, args: ["-c", command] };
  if (shell.kind === "cmd") return { executable: command, args: [], shell: shell.executable };
  const script = [
    "$__binyUtf8 = [System.Text.UTF8Encoding]::new($false)",
    "[Console]::OutputEncoding = $__binyUtf8",
    "$OutputEncoding = $__binyUtf8",
    "$__binyCommand = [Environment]::GetEnvironmentVariable('BINY_SHELL_COMMAND')",
    "[Environment]::SetEnvironmentVariable('BINY_SHELL_COMMAND', $null)",
    // 7.2 起的报错带颜色控制符，5.1 没有这个变量。
    "if ($PSStyle) { $PSStyle.OutputRendering = 'PlainText' }",
    ...shell.kind === "powershell" ? [allowLocalScripts] : [],
    "$__binyOk = $true",
    ". ([ScriptBlock]::Create($__binyCommand + \"`n\" + '$__binyOk = $?'))",
    "$__binyOk = $__binyOk -and $?",
    // 找不到命令时与其他系统一样返回 127，任务验收据此区分缺少工具和检查未通过。
    "if (-not $__binyOk) { if ($LASTEXITCODE -is [int] -and $LASTEXITCODE -ne 0) { exit $LASTEXITCODE } elseif ($Error.Count -and $Error[0].Exception -is [System.Management.Automation.CommandNotFoundException]) { exit 127 } else { exit 1 } }"
  ].join("\n");
  return {
    executable: shell.executable,
    // 不指定输出格式时，配合 EncodedCommand 的错误输出会变成一整段 XML。
    args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-OutputFormat", "Text", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
    env: { ...Object.fromEntries(Object.entries(env).filter(([key]) => key.toUpperCase() !== "BINY_SHELL_COMMAND")), BINY_SHELL_COMMAND: command }
  };
}

/** runsCommand 表示 Biny 会在里面输入命令，例如启动预览；用户自己打开的终端沿用系统策略。 */
export function interactiveShellInvocation(shell: ShellPlan = defaultShell(), runsCommand = false): { executable: string; args: string[] } {
  if (shell.kind === "posix") return { executable: process.env.SHELL?.trim() || (process.platform === "darwin" ? "/bin/zsh" : "/bin/sh"), args: ["-l"] };
  if (shell.kind === "cmd") return { executable: shell.executable, args: ["/d"] };
  return { executable: shell.executable, args: ["-NoLogo", ...runsCommand && shell.kind === "powershell" ? ["-NoExit", "-Command", allowLocalScripts] : []] };
}
