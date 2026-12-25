import path from "node:path";

/** 随包的 macOS 辅助程序，其他平台没有。开发时从仓库的 out/native 运行。 */
export function nativeHelperPath(name: string, options: { packaged: boolean; resourcesPath: string; appPath: string }): string | undefined {
  if (process.platform !== "darwin") return undefined;
  if (options.packaged) return path.join(options.resourcesPath, "native", name);
  const appPath = path.resolve(options.appPath);
  return path.basename(appPath) === "main" && path.basename(path.dirname(appPath)) === "out"
    ? path.join(appPath, "../native", name)
    : path.join(appPath, "out/native", name);
}
