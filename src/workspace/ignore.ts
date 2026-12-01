import { isProtectedCredentialPath } from "../utils/secrets.js";

export function isIgnoredPath(relativePath: string, ignore: string[]): boolean {
  const normalized = relativePath.split(/[\\/]+/).filter(Boolean);
  return isProtectedCredentialPath(relativePath) || normalized.some((segment) => ignore.includes(segment));
}
