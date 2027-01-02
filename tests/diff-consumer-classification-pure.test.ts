import assert from "node:assert/strict";
import { test } from "node:test";
import { projectFileChange } from "../src/agent/toolResultProjection.js";
import { countDiffStats } from "../src/presentation/sessionChanges.js";
import { createUnifiedDiff } from "../src/utils/diff.js";
import { classifyDiffLines } from "../src/utils/diffLines.js";

const shortKind: Record<string, string> = { "old-header": "meta", "new-header": "meta", delete: "del", context: "ctx" };
const produced = (oldText: string, newText: string, file = "counter.ts"): string => createUnifiedDiff(file, oldText, newText);
const project = (toolName: string, value: Record<string, unknown>) => projectFileChange({ message: { toolName }, value } as unknown as Parameters<typeof projectFileChange>[0]);
function counts(diff: string, added: number, deleted: number): void {
  assert.deepEqual(countDiffStats(diff), { add: added, del: deleted });
  const projected = project("Edit", { change: { path: "counter.ts", diff } });
  assert.deepEqual([projected.addedLines, projected.deletedLines], added || deleted ? [added, deleted] : [undefined, undefined]);
}
function rows(diff: string): Array<{ text: string; kind: string }> {
  return Array.from(classifyDiffLines(diff), ({ line, kind }) => ({ text: line, kind: shortKind[kind] ?? kind }));
}

for (const [name, oldText, newText] of [
  ["prefix operators", "--count;", "++count;"],
  ["SQL comment", "-- old comment", "-- new comment"],
  ["YAML document marker", "---", "value: true"],
  ["header-shaped source", "-- a/false-old", "++ b/false-new"],
  ["Unicode", "--中🙂", "++中🙂"],
  ["CRLF source content", "--count;\r", "++count;\r"]
] as const) {
  test(`actual producer counts and rendered kinds preserve ${name}`, () => {
    const diff = produced(`${oldText}\nnext();\n`, `${newText}\nnext();\n`, "---+++counter.ts");
    counts(diff, 1, 1);
    assert.deepEqual(rows(diff), [
      { text: "--- a/---+++counter.ts", kind: "meta" },
      { text: "+++ b/---+++counter.ts", kind: "meta" },
      { text: "@@", kind: "hunk" },
      { text: `-${oldText}`, kind: "del" },
      { text: `+${newText}`, kind: "add" },
      { text: " next();", kind: "ctx" }
    ]);
  });
}

test("model projection retains correct counts, compact fields and unchanged raw input", () => {
  for (const toolName of ["Write", "Edit"]) {
    const diff = produced("--count;\n", "++count;\n");
    const entry = { message: { toolName }, value: {
      change: { path: "counter.ts", operation: "update", committed: true, diff, bytes: 9, edits: 1, firstChangedLine: 1 },
      status: "completed", executionStatus: "succeeded", diagnostics: [], operationId: "inert-1", recovered: true, durationMs: 3
    } };
    const before = JSON.stringify(entry);
    assert.deepEqual(project(toolName, entry.value), {
      path: "counter.ts", changeSummary: `${toolName} counter.ts`, addedLines: 1, deletedLines: 1,
      operation: "update", committed: true, bytes: 9, edits: 1, firstChangedLine: 1,
      status: "completed", executionStatus: "succeeded", diagnostics: [], operationId: "inert-1", recovered: true, durationMs: 3
    });
    assert.equal(JSON.stringify(entry), before);
  }
});

test("real file headers never become source changes", () => {
  const diff = "--- a/---old\n+++ b/+++new\n";
  counts(diff, 0, 0);
  assert.deepEqual(rows(diff).map(row => row.kind), ["meta", "meta", "meta"]);
});

test("ranged hunks give body precedence to header-looking source", () => {
  const diff = "--- a/real\n+++ b/real\n@@ -7,2 +9,2 @@\n--- a/false\n+++ b/false\n keep";
  counts(diff, 1, 1);
  assert.deepEqual(rows(diff).map(row => row.kind), ["meta", "meta", "hunk", "del", "add", "ctx"]);
});

test("the model projection counts full CRLF envelopes", () => {
  const diff = "--- a/real\r\n+++ b/real\r\n@@\r\n--- a/false\r\n+++ b/false\r\n keep\r\n";
  const projected = project("Edit", { change: { path: "real", diff } });
  assert.deepEqual([projected.addedLines, projected.deletedLines], [1, 1]);
});

test("completed ranged hunks separate following real headers", () => {
  const first = "--- a/one\n+++ b/one\n@@ -1 +1 @@\n---old\n+++new";
  const diff = `${first}\n${first.replaceAll("one", "two")}`;
  counts(diff, 2, 2);
  assert.deepEqual(rows(diff).map(row => row.kind), ["meta", "meta", "hunk", "del", "add", "meta", "meta", "hunk", "del", "add"]);
});

test("concatenated real producer diffs distinguish body pairs from headers", () => {
  const diff = produced("-- a/fake\n", "++ b/fake\n", "first.ts") + "\n"
    + produced("-- a/second\n@@\n", "++ b/second\n@@\n", "second.ts");
  counts(diff, 2, 2);
  assert.deepEqual(rows(diff).map(row => row.kind), ["meta", "meta", "hunk", "del", "add", "meta", "meta", "hunk", "del", "add", "ctx"]);
});

test("EOF markers and newline-only changes retain current metadata styling", () => {
  for (const [before, after] of [["--old", "++new"], ["same", "same\n"]]) {
    const diff = produced(before!, after!);
    counts(diff, 1, 1);
    assert.ok(rows(diff).some(row => row.text === "\\ No newline at end of file" && row.kind === "meta"));
    assert.equal(rows(diff).filter(row => row.kind === "add").length, 1);
    assert.equal(rows(diff).filter(row => row.kind === "del").length, 1);
  }
});

for (const [name, oldText, newText, added, deleted] of [
  ["creation", "", "++new\n", 1, 0],
  ["deletion", "--old\n", "", 0, 1],
  ["empty source line creation", "", "\n", 1, 0],
  ["empty source line deletion", "\n", "", 0, 1]
] as const) {
  test(`producer ${name} retains exact counts and rows`, () => {
    const diff = produced(oldText, newText);
    counts(diff, added, deleted);
    assert.equal(rows(diff).filter(row => row.kind === "add").length, added);
    assert.equal(rows(diff).filter(row => row.kind === "del").length, deleted);
    assert.deepEqual(rows(diff).map(row => row.text), diff.split("\n"));
  });
}

test("standard zero-count create and delete hunks exclude dev-null headers", () => {
  counts("--- /dev/null\n+++ b/new\n@@ -0,0 +1 @@\n+++new", 1, 0);
  counts("--- a/old\n+++ /dev/null\n@@ -1 +0,0 @@\n---old", 0, 1);
});

test("ordinary rows and trailing empty rows keep their existing shape and kinds", () => {
  const diff = produced("old\nshared\n", "new\nshared\n") + "\n";
  counts(diff, 1, 1);
  assert.deepEqual(rows(diff), [
    { text: "--- a/counter.ts", kind: "meta" }, { text: "+++ b/counter.ts", kind: "meta" },
    { text: "@@", kind: "hunk" }, { text: "-old", kind: "del" }, { text: "+new", kind: "add" },
    { text: " shared", kind: "ctx" }, { text: "", kind: "meta" }
  ]);
});

test("unchanged, empty and rename-only projections keep absent counts and compact shape", () => {
  for (const diff of ["", produced("same\n", "same\n"), "diff --git a/old b/new\nsimilarity index 100%\nrename from old\nrename to new"]) {
    counts(diff, 0, 0);
    assert.deepEqual(project("Edit", {
      change: { operation: "move", path: "old", destinationPath: "new", committed: true, server: "remote", diff }, changeSummary: "Explicit summary"
    }), { path: "old", changeSummary: "Explicit summary", operation: "move", destinationPath: "new", committed: true, server: "remote" });
  }
});

test("classification spans the 500-line display boundary without truncating source or totals", () => {
  const before = Array.from({ length: 300 }, (_, i) => `--old${i}\n`).join("");
  const after = Array.from({ length: 300 }, (_, i) => `++new${i}\n`).join("");
  const diff = produced(before, after);
  counts(diff, 300, 300);
  const all = rows(diff);
  assert.equal(all.length, 603);
  assert.deepEqual(all.map(row => row.text), diff.split("\n"));
  assert.deepEqual(all.slice(499, 502).map(row => row.kind), ["del", "add", "del"]);
  assert.deepEqual(all.slice(499, 502).map(row => row.text), ["---old248", "+++new248", "---old249"]);
});
