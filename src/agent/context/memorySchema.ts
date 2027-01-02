import type { VersionedSchema } from "../../utils/schemaUpgrade.js";

/** 全局 agent.sqlite 中记忆表的版本。基线建表语句在 memoryStorage.ts 里，已冻结；改表结构时在 steps 末尾追加一步。 */
export const memorySchema: VersionedSchema = { baseline: 6, steps: [] };
