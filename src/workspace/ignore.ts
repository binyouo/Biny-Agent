import { isProtectedCredentialPath } from "../utils/secrets.js";

export function isIgnoredPath(relativePath: string, ignore: string[]): boolean {
  if (isProtectedCredentialPath(relativePath)) return true;
  if (ignore.length === 0) return false;
  // 按路径片段原地扫描，避免每个文件分配正则与数组。
  const length = relativePath.length;
  let start = 0;
  for (let index = 0; index <= length; index += 1) {
    if (index === length || relativePath.charCodeAt(index) === 47 || relativePath.charCodeAt(index) === 92) {
      if (index > start) {
        const segment = relativePath.slice(start, index);
        if (ignore.includes(segment)) return true;
      }
      start = index + 1;
    }
  }
  return false;
}
