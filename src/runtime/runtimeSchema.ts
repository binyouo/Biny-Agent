import type { VersionedSchema } from "../utils/schemaUpgrade.js";

/** 项目 runtime.sqlite 的版本。基线建表语句在 RuntimeAuthority.ts 里，已冻结；改表结构时在 steps 末尾追加一步。 */
export const runtimeSchema: VersionedSchema = { baseline: 16, steps: [] };
