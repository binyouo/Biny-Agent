import type { DatabaseSync } from "node:sqlite";

export interface SchemaStep {
  /** 执行后的版本，必须正好比上一步大 1。 */
  readonly to: number;
  /** 在调用方的写事务里执行，外键检查已关闭。不能自己开启或提交事务，也不能修改 user_version。 */
  readonly apply: (database: DatabaseSync) => void;
}

export interface VersionedSchema {
  /** 建表语句对应的版本，也是能升级的最旧版本。 */
  readonly baseline: number;
  /** 按版本排列。已发布的步骤不能再改，后续改动只能追加新步骤。 */
  readonly steps: SchemaStep[];
}

export type SchemaVersionState = "empty" | "current" | "upgradable" | "too-old" | "too-new";

export function currentSchemaVersion(schema: VersionedSchema): number {
  return schema.baseline + schema.steps.length;
}

export function readSchemaVersion(database: DatabaseSync): number {
  return Number(database.prepare("PRAGMA user_version").get()?.user_version ?? 0);
}

export function schemaVersionState(schema: VersionedSchema, version: number): SchemaVersionState {
  const current = currentSchemaVersion(schema);
  if (version === 0) return "empty";
  if (version === current) return "current";
  if (version > current) return "too-new";
  return version >= schema.baseline ? "upgradable" : "too-old";
}

/**
 * 把空库或旧库升级到当前版本，必须在写事务里调用：任何一步失败，调用方回滚后旧库保持原样。
 * 新库也先建基线再走同样的步骤，新装和升级得到的表结构因此一致。
 * 调用方先确认版本受支持，并在事务外用 withForeignKeysDisabled 关闭外键。
 */
export function upgradeSchema(database: DatabaseSync, schema: VersionedSchema, createBaseline: () => void): void {
  schema.steps.forEach((step, index) => {
    if (step.to !== schema.baseline + index + 1) {
      throw new Error(`Schema step ${String(step.to)} is out of order; expected ${String(schema.baseline + index + 1)}.`);
    }
  });
  const version = readSchemaVersion(database);
  // 建表语句可以重复执行：同一基线版本的早期数据库可能缺少后来补上的索引。升过级的库不再执行，以免把已删除的表建回来。
  if (version === 0 || version === schema.baseline) createBaseline();
  const pending = schema.steps.filter((step) => step.to > version);
  if (pending.length) {
    const violations = countForeignKeyViolations(database);
    for (const step of pending) step.apply(database);
    // 数据库里原有的悬空引用不阻止升级，只拦截升级新产生的。
    if (countForeignKeyViolations(database) > violations) {
      throw new Error(`Schema upgrade to ${String(currentSchemaVersion(schema))} would leave dangling references.`);
    }
  }
  database.exec(`PRAGMA user_version = ${String(currentSchemaVersion(schema))};`);
}

/** 外键开启时，重建表用到的 DROP TABLE 会级联删除子表数据；而事务内又无法关闭外键，所以要在事务外关闭。 */
export function withForeignKeysDisabled<T>(database: DatabaseSync, operation: () => T): T {
  database.exec("PRAGMA foreign_keys = OFF;");
  try {
    return operation();
  } finally {
    database.exec("PRAGMA foreign_keys = ON;");
  }
}

function countForeignKeyViolations(database: DatabaseSync): number {
  return Number(database.prepare("SELECT COUNT(*) AS count FROM pragma_foreign_key_check").get()?.count ?? 0);
}
