// 生成 Unicode 对照表 table.json。在仓库根目录运行：
//   node --import tsx tests/fixtures/go-contract/search-projection/unicode/generate.ts
// 表的内容完全由运行它的 Node 决定，说明见上一级目录的 README.txt。
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildUnicodeTable, serializeUnicodeTable } from "./table.js";

const table = buildUnicodeTable();
writeFileSync(fileURLToPath(new URL("./table.json", import.meta.url)), serializeUnicodeTable(table));
console.log(`Node ${process.version}, Unicode ${process.versions.unicode}: ${String(table.lowerCase.length)} lowercase mappings, ${String(table.trimWhitespace.length)} whitespace code points, ${String(table.tokenKinds.length)} token ranges, context-dependent: ${table.contextDependentLowerCase.join(",")}.`);
