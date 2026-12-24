import { execFile } from "node:child_process";
import path from "node:path";

export async function restrictWindowsPathAccess(target: string, kind: "directory" | "file" | "pipe"): Promise<void> {
  if (kind === "pipe" && !/^\\\\\.\\pipe\\[^\\/\0]+$/iu.test(target)) throw new Error("Local IPC access requires a local named pipe.");
  const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT;
  if (!systemRoot || !path.win32.isAbsolute(systemRoot)) throw new Error("Cannot locate Windows PowerShell to protect local IPC.");
  const executable = path.win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  // 不用需要自动发现模块的命令：没有缓存时 PowerShell 会逐个分析本机安装的全部模块，一次就要十几秒。
  const script = `
$ErrorActionPreference = 'Stop'
$PSModuleAutoLoadingPreference = 'None'
$identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
if ($env:BINY_IPC_PATH_KIND -eq 'pipe') {
  Import-Module "$PSHOME\\Modules\\Microsoft.PowerShell.Utility\\Microsoft.PowerShell.Utility.psd1"
  Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class BinyPipeSecurity {
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
  [return: MarshalAs(UnmanagedType.Bool)]
  private static extern bool GetFileSecurityW(string name, uint information, [Out] byte[] descriptor, uint length, out uint needed);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
  [return: MarshalAs(UnmanagedType.Bool)]
  private static extern bool SetFileSecurityW(string name, uint information, byte[] descriptor);
  public static byte[] Read(string name) {
    uint needed;
    bool success = GetFileSecurityW(name, 5, null, 0, out needed);
    int error = Marshal.GetLastWin32Error();
    if (success || error != 122) throw new Win32Exception(error);
    if (needed == 0 || needed > 1048576) throw new InvalidOperationException("Invalid pipe security descriptor size");
    byte[] descriptor = new byte[needed];
    if (!GetFileSecurityW(name, 5, descriptor, needed, out needed)) throw new Win32Exception(Marshal.GetLastWin32Error());
    return descriptor;
  }
  public static void Write(string name, byte[] descriptor) {
    if (!SetFileSecurityW(name, 0x80000004u, descriptor)) throw new Win32Exception(Marshal.GetLastWin32Error());
  }
}
'@
  $existing = [System.IO.Pipes.PipeSecurity]::new()
  $existing.SetSecurityDescriptorBinaryForm([BinyPipeSecurity]::Read($env:BINY_IPC_PRIVATE_PATH))
  $owner = $existing.GetOwner([System.Security.Principal.SecurityIdentifier]).Value
  if (@($identity.User.Value, 'S-1-5-18', 'S-1-5-32-544') -notcontains $owner) { throw 'Local IPC path has a different user owner' }
  $security = [System.IO.Pipes.PipeSecurity]::new()
  $security.SetAccessRuleProtection($true, $false)
  foreach ($sid in @($identity.User, [System.Security.Principal.SecurityIdentifier]::new('S-1-5-18'))) {
    $security.AddAccessRule([System.IO.Pipes.PipeAccessRule]::new(
      $sid, [System.IO.Pipes.PipeAccessRights]::FullControl, [System.Security.AccessControl.AccessControlType]::Allow))
  }
  [BinyPipeSecurity]::Write($env:BINY_IPC_PRIVATE_PATH, $security.GetSecurityDescriptorBinaryForm())
  return
}
$path = $env:BINY_IPC_PRIVATE_PATH
$directory = $env:BINY_IPC_PATH_KIND -eq 'directory'
$attributes = [System.IO.File]::GetAttributes($path)
if (($attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'Local IPC path must not be a reparse point' }
if ((($attributes -band [System.IO.FileAttributes]::Directory) -ne 0) -ne $directory) { throw 'Local IPC path has an unexpected type' }
$access = if ($directory) { [System.IO.Directory] } else { [System.IO.File] }
$owner = $access::GetAccessControl($path).GetOwner([System.Security.Principal.SecurityIdentifier]).Value
if (@($identity.User.Value, 'S-1-5-18', 'S-1-5-32-544') -notcontains $owner) { throw 'Local IPC path has a different user owner' }
$security = if ($directory) {
  [System.Security.AccessControl.DirectorySecurity]::new()
} else {
  [System.Security.AccessControl.FileSecurity]::new()
}
$security.SetAccessRuleProtection($true, $false)
$inheritance = if ($directory) {
  [System.Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
} else { [System.Security.AccessControl.InheritanceFlags]::None }
foreach ($sid in @($identity.User, [System.Security.Principal.SecurityIdentifier]::new('S-1-5-18'))) {
  $security.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new(
    $sid, [System.Security.AccessControl.FileSystemRights]::FullControl,
    $inheritance, [System.Security.AccessControl.PropagationFlags]::None,
    [System.Security.AccessControl.AccessControlType]::Allow))
}
$access::SetAccessControl($path, $security)
`;
  await new Promise<void>((resolve, reject) => {
    execFile(executable, ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], {
      env: { ...process.env, BINY_IPC_PRIVATE_PATH: target, BINY_IPC_PATH_KIND: kind },
      windowsHide: true,
      timeout: 60_000,
      maxBuffer: 16 * 1024
    }, (error) => {
      if (error) reject(new Error("Cannot restrict local IPC access to the current Windows user; endpoint was refused.", { cause: error }));
      else resolve();
    });
  });
}
