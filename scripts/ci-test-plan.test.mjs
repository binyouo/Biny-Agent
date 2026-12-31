import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, realpathSync, symlinkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { changedFilesBetween, checkResults, createPlan, judgeRun, macLaneOutcomes, macLaneSteps, resolveComparison, documentationOnly } from "./ci-test-plan.mjs";

function fixture(t, extra = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), "biny-ci-plan-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const files = {
    "src/utils/format.ts": "export const format = () => 'ok';",
    "src/utils/other.ts": "export const other = true;",
    "src/desktop/view.ts": "export { format } from '../utils/format.js';",
    "tests/view.test.ts": "import { format } from '../src/desktop/view.js';",
    "tests/other.test.ts": "import '../src/utils/other.js';",
    "tests/source.test.ts": "import { readFileSync as read } from 'node:fs'; read('src/utils/format.ts');",
    "tests/process-e2e.test.ts": "import { spawn } from 'node:child_process';",
    "tests/helpers/loader.ts": "export const load = (p: string) => import(p);",
    "tests/dynamic.test.ts": "import './helpers/loader.js';",
    ...extra
  };
  for (const [file, source] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), source);
  }
  return root;
}

test("source changes select transitive consumers and opaque tests, not unrelated pure tests", async t => {
  const plan = await createPlan(fixture(t), ["src/utils/format.ts"]);
  assert.equal(plan.full, false);
  assert.deepEqual(plan.standard, ["dynamic.test.ts", "source.test.ts", "view.test.ts"]);
  assert.deepEqual(plan.e2e, ["process-e2e.test.ts"]);
  assert.equal(plan.windows, true);
  assert.equal(plan.windowsPackage, false);
});

test("temporary directory writers do not turn their consumers into global tests", async t => {
  const root = fixture(t, {
    "tests/helpers/temp.ts": "import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'; export const clean = rm;",
    "tests/temporary.test.ts": "import './helpers/temp.js'; import '../src/utils/other.js';"
  });
  assert.ok(!(await createPlan(root, ["src/utils/format.ts"])).standard.includes("temporary.test.ts"));
  assert.ok((await createPlan(root, ["src/utils/other.ts"])).standard.includes("temporary.test.ts"));
});

test("literal file reads track source inputs while unknown reads stay conservative", async t => {
  const root = fixture(t, {
    "tests/url-reader.test.ts": "import { readFileSync as read } from 'node:fs'; read(new URL('../src/utils/other.ts', import.meta.url), 'utf8');",
    "tests/unknown-reader.test.ts": "import { readFile } from 'node:fs/promises'; readFile(process.env.SOURCE!, 'utf8');",
    "tests/escaped-reader.test.ts": "import { readFileSync } from 'node:fs'; const read = readFileSync; read(process.env.SOURCE!);"
  });
  const format = await createPlan(root, ["src/utils/format.ts"]);
  assert.ok(!format.standard.includes("url-reader.test.ts"));
  for (const file of ["unknown-reader.test.ts", "escaped-reader.test.ts"]) assert.ok(format.standard.includes(file));
  const other = await createPlan(root, ["src/utils/other.ts"]);
  assert.ok(other.standard.includes("url-reader.test.ts"));
  assert.ok(!other.standard.includes("source.test.ts"));
});

test("filesystem promise namespaces track literal reads and temporary writers", async t => {
  const root = fixture(t, {
    "tests/named-promises.test.ts": "import { promises as fs } from 'node:fs'; fs.readFile('src/utils/other.ts');",
    "tests/namespace-promises.test.ts": "import * as fs from 'node:fs/promises'; fs.readFile('src/utils/other.ts');",
    "tests/namespace-writer.test.ts": "import * as fs from 'node:fs/promises'; fs.mkdir('/tmp/fixture'); fs.writeFile('/tmp/fixture/file', 'data');"
  });
  const format = await createPlan(root, ["src/utils/format.ts"]);
  for (const file of ["named-promises.test.ts", "namespace-promises.test.ts", "namespace-writer.test.ts"]) assert.ok(!format.standard.includes(file));
  const other = await createPlan(root, ["src/utils/other.ts"]);
  for (const file of ["named-promises.test.ts", "namespace-promises.test.ts"]) assert.ok(other.standard.includes(file));
});

for (const code of [
  "fs.readFile(process.env.PATH_TO_SOURCE!);",
  "const read = fs.readFile; read(process.env.PATH_TO_SOURCE!);",
  "const name = process.env.METHOD!; fs[name]('source');",
  "fs.copyFile('src/utils/format.ts', '/tmp/fixture');",
  "function load(fs: any) { return fs.readFile(process.env.PATH_TO_SOURCE); }"
]) {
  test(`unbounded filesystem namespace use stays conservative: ${code}`, async t => {
    const root = fixture(t, { "tests/namespace-unknown.test.ts": `import * as fs from 'node:fs/promises'; ${code}` });
    assert.ok((await createPlan(root, ["src/utils/other.ts"])).standard.includes("namespace-unknown.test.ts"));
  });
}

test("literal reads through a symlink track the target source", async t => {
  const root = fixture(t, { "tests/symlink-reader.test.ts": "import * as fs from 'node:fs/promises'; fs.readFile('tests/source-link');" });
  symlinkSync(path.join(root, "src/utils/format.ts"), path.join(root, "tests/source-link"));
  const format = await createPlan(root, ["src/utils/format.ts"]);
  const other = await createPlan(root, ["src/utils/other.ts"]);
  assert.ok(format.standard.includes("symlink-reader.test.ts"));
  assert.ok(!other.standard.includes("symlink-reader.test.ts"));
});

test("literal reads through a symlink outside the repository stay conservative", async t => {
  const root = fixture(t, { "tests/external-link.test.ts": "import { readFileSync } from 'node:fs'; readFileSync('tests/external-link');" });
  const outside = mkdtempSync(path.join(os.tmpdir(), "biny-ci-external-"));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  writeFileSync(path.join(outside, "source.ts"), "export const value = 1;");
  symlinkSync(path.join(outside, "source.ts"), path.join(root, "tests/external-link"));
  assert.ok((await createPlan(root, ["src/utils/other.ts"])).standard.includes("external-link.test.ts"));
});

test("directory inputs include their source descendants, including the repository root", async t => {
  const root = fixture(t, {
    "tests/root-reader.test.ts": "import { readdirSync } from 'node:fs'; readdirSync('.');",
    "tests/directory-reader.test.ts": "import { readdirSync } from 'node:fs'; readdirSync('src/desktop');"
  });
  const unrelated = await createPlan(root, ["src/utils/other.ts"]);
  assert.ok(unrelated.standard.includes("root-reader.test.ts"));
  assert.ok(!unrelated.standard.includes("directory-reader.test.ts"));
  const desktop = await createPlan(root, ["src/desktop/view.ts"]);
  assert.ok(desktop.standard.includes("directory-reader.test.ts"));
});

test("literal createRequire calls preserve local edges without globally selecting package consumers", async t => {
  const root = fixture(t, {
    "src/utils/package.ts": "import { createRequire as makeRequire } from 'node:module'; const load = makeRequire(import.meta.url); export const value = load('external-package');",
    "tests/package.test.ts": "import '../src/utils/package.js';",
    "tests/required.test.ts": "import { createRequire } from 'node:module'; const load = createRequire(import.meta.url); load('../src/utils/format.js');",
    "tests/inline-required.test.ts": "import { createRequire } from 'node:module'; createRequire(import.meta.url).resolve('../src/utils/format.js');"
  });
  const format = await createPlan(root, ["src/utils/format.ts"]);
  assert.ok(!format.standard.includes("package.test.ts"));
  for (const file of ["required.test.ts", "inline-required.test.ts"]) assert.ok(format.standard.includes(file));
  const other = await createPlan(root, ["src/utils/other.ts"]);
  for (const file of ["package.test.ts", "required.test.ts", "inline-required.test.ts"]) assert.ok(!other.standard.includes(file));
  assert.ok((await createPlan(root, ["src/utils/package.ts"])).standard.includes("package.test.ts"));
});

for (const code of [
  "const load = createRequire(import.meta.url); load(process.env.MODULE!);",
  "const load = createRequire(import.meta.url); const escaped = load; escaped('../src/utils/format.js');",
  "const factory = createRequire; factory(import.meta.url)('../src/utils/format.js');",
  "export function loader() { return createRequire(import.meta.url); }",
  "const load = createRequire(import.meta.url); load('/tmp/another-module.js');",
  "const load = createRequire(import.meta.url); load.resolve('../src/utils/format.js', { paths: ['/another/package'] });",
  "const load = createRequire('/another/package/index.js'); load('./unknown.js');"
]) {
  test(`unresolved require ownership stays conservative: ${code}`, async t => {
    const root = fixture(t, { "tests/unknown-require.test.ts": `import { createRequire } from 'node:module'; ${code}` });
    assert.ok((await createPlan(root, ["src/utils/other.ts"])).standard.includes("unknown-require.test.ts"));
  });
}

test("working-directory changes keep relative file reads conservative", async t => {
  const root = fixture(t, {
    "tests/chdir.test.ts": "import { readFileSync } from 'node:fs'; process.chdir(process.env.DIRECTORY!); readFileSync('src/utils/format.ts');"
  });
  assert.ok((await createPlan(root, ["src/utils/other.ts"])).standard.includes("chdir.test.ts"));
});

test("external plugin and temporary-owner inputs retain ordinary source dependencies", async t => {
  const root = fixture(t, {
    "src/extensions/plugins.ts": "import '../utils/other.js'; export const load = (filePath: string) => import(pathToFileURL(filePath).href);",
    "tests/plugins.test.ts": "import '../src/extensions/plugins.js';",
    "tests/helpers/memoryOwnerCleanup.ts": "import { readFile } from 'node:fs/promises'; import '../../src/utils/other.js'; export const clean = (file: string) => readFile(file);",
    "tests/owner.test.ts": "import './helpers/memoryOwnerCleanup.js';"
  });
  const unrelated = await createPlan(root, ["src/utils/format.ts"]);
  for (const file of ["plugins.test.ts", "owner.test.ts"]) assert.ok(!unrelated.standard.includes(file));
  const dependency = await createPlan(root, ["src/utils/other.ts"]);
  for (const file of ["plugins.test.ts", "owner.test.ts"]) assert.ok(dependency.standard.includes(file));
  assert.ok((await createPlan(root, ["src/extensions/plugins.ts"])).standard.includes("plugins.test.ts"));
  writeFileSync(path.join(root, "src/extensions/plugins.ts"), "export const load = (input: string) => import(input);");
  assert.ok((await createPlan(root, ["src/utils/format.ts"])).standard.includes("plugins.test.ts"));
});

test("MyGo parity covers native, renderer, bridge and comparison inputs", async t => {
  const root = fixture(t);
  for (const file of ["native/mygo-desktop/internal/app/timeline.go", "tests/fixtures/mygo-ui/scenarios.mjs", "tests/fixtures/mygo-ui/widget.json", "tests/mygo-bridge-execution.test.ts", "native/mygo-desktop/internal/app/script_details.go", "scripts/compare-mygo-ui.mjs", "scripts/check-mygo-tour.mjs",
    "src/desktop/bridge/itemDetail.ts", "src/desktop/renderer/src/styles/chat.css", "src/desktop/renderer/src/mygoDiagram.ts",
    "src/desktop/bridge/embeds.ts", "tests/fixtures/mygo-ui/embeds.cjs", "scripts/build-mygo-beta.mjs"]) {
    assert.equal((await createPlan(root, [file])).mygo, true, file);
  }
  assert.equal((await createPlan(root, ["src/utils/format.ts"])).mygo, true);
  assert.equal((await createPlan(root, ["src/utils/other.ts"])).mygo, false);
  assert.equal((await createPlan(root, ["docs/README.md"])).mygo, false);
});

test("the Go lane covers server-go, the contract fixtures and their TypeScript implementation", async t => {
  const root = fixture(t, { "tests/go-contract.test.ts": "import '../src/utils/format.js';" });
  for (const file of ["server-go/internal/server/server.go", "tests/fixtures/go-contract/usage-scan/unicode.json", "tests/go-contract.test.ts", "src/utils/format.ts"]) {
    assert.equal((await createPlan(root, [file])).go, true, file);
  }
  assert.equal((await createPlan(root, ["tests/view.test.ts"])).go, false);
});

test("the Go lane checks formatting, vets, tests and runs the contract against the binary it built", async () => {
  const { parse } = await import("yaml");
  const { jobs } = parse(readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8"));
  const scripts = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).scripts;
  const commands = jobs.go.steps.map(step => step.run).filter(Boolean).join("\n");
  for (const command of ["gofmt -l .", "pnpm test:go", "pnpm build:go", "node scripts/run-tests.mjs go-contract"]) assert.ok(commands.includes(command), command);
  assert.equal(jobs.go.steps.find(step => step.run?.includes("go-contract")).env.BINY_GO_SERVER, "${{ github.workspace }}/out/native/biny-server");
  for (const name of ["test", "test:standard", "test:e2e", "test:runner", "test:models"]) assert.doesNotMatch(scripts[name], /:go\b/u, "pnpm test must not need Go");
});

test("renderer selection follows fixture dependencies and unknown consumers", async t => {
  const root = fixture(t, { "tests/fixtures/memory-disclosure/main.tsx": "import '../../../src/desktop/view.js';" });
  assert.equal((await createPlan(root, ["src/utils/format.ts"])).renderer, true);
  assert.equal((await createPlan(root, ["src/utils/other.ts"])).renderer, false);
  writeFileSync(path.join(root, "tests/fixtures/memory-disclosure/main.tsx"), "import('../../helpers/loader.js');");
  assert.equal((await createPlan(root, ["src/utils/other.ts"])).renderer, true);
});

test("selected execution catches the same injected runtime and file-input faults as the full fixture", async t => {
  const root = fixture(t, {
    "package.json": '{"type":"module"}',
    "tests/view.test.ts": "import assert from 'node:assert/strict'; import { format } from '../src/desktop/view.js'; assert.equal(format(), 'ok');",
    "tests/source.test.ts": "import assert from 'node:assert/strict'; import { readFileSync } from 'node:fs'; assert.match(readFileSync(new URL('../src/utils/format.ts', import.meta.url), 'utf8'), /'ok'/);"
  });
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const run = files => {
    try {
      execFileSync(process.execPath, ["--import", import.meta.resolve("tsx"), "--test", ...files.map(file => `tests/${file}`)],
        { cwd: root, env, stdio: "pipe", timeout: 20_000 });
      return { status: 0, output: "" };
    } catch (error) {
      if (error.status !== 1) throw error;
      return { status: error.status, output: error.stdout.toString() };
    }
  };
  const full = await createPlan(root, [], { full: true });
  assert.equal(run(full.standard).status, 0);
  writeFileSync(path.join(root, "src/utils/format.ts"), "export const format = () => 'broken';");
  const selected = await createPlan(root, ["src/utils/format.ts"]);
  assert.ok(!selected.standard.includes("other.test.ts"));
  for (const files of [selected.standard, full.standard]) {
    const result = run(files);
    assert.equal(result.status, 1);
    for (const file of ["view.test.ts", "source.test.ts"]) assert.ok(result.output.includes(file));
    assert.match(result.output, /AssertionError|ERR_ASSERTION/u);
  }
});

test("test-only changes select the changed test and its consumers", async t => {
  const root = fixture(t, { "tests/reuse.test.ts": "import './other.test.js';" });
  const plan = await createPlan(root, ["tests/other.test.ts"]);
  assert.deepEqual(plan.standard, ["other.test.ts", "reuse.test.ts"]);
  assert.deepEqual(plan.e2e, []);
  assert.equal(plan.build, false);
  assert.equal(plan.windows, false);
  assert.equal(plan.windowsPackage, false);
});

for (const file of ["windows-security.test.ts", "runtime-host-lock.test.ts", "runtime-host-connection-options.test.ts",
  "runtime-host-lifecycle.test.ts", "desktop-host-startup-e2e.test.ts"]) {
  test(`Windows regression changes retain platform validation: ${file}`, async t => {
    const root = fixture(t, { [`tests/${file}`]: "export {};" });
    const plan = await createPlan(root, [`tests/${file}`]);
    assert.equal(plan.windows, true);
    assert.equal(plan.windowsPackage, false);
  });
}

test("test files invoked as subprocess fixtures retain their calling regressions", async t => {
  const root = fixture(t, {
    "tests/direct-driver.test.ts": "import { spawn } from 'node:child_process'; spawn('node', ['tests/other.test.ts']);",
    "tests/computed-driver.test.ts": "import { spawn } from 'node:child_process'; for (const suite of ['other']) spawn('node', [`tests/${suite}.test.ts`]);"
  });
  const plan = await createPlan(root, ["tests/other.test.ts"]);
  assert.deepEqual(plan.standard, ["computed-driver.test.ts", "direct-driver.test.ts", "other.test.ts"]);
});

test("ordinary labels do not create dependencies on equally named test files", async t => {
  const root = fixture(t, {
    "tests/labels.test.ts": "const section = 'other'; const feature = 'view';",
    "tests/joined-driver.test.ts": "import { spawn } from 'node:child_process'; for (const suite of ['other']) spawn('node', ['tests/' + suite + '.test.ts']);"
  });
  const testChange = await createPlan(root, ["tests/other.test.ts"]);
  assert.deepEqual(testChange.standard, ["joined-driver.test.ts", "other.test.ts"]);
  const sourceChange = await createPlan(root, ["src/utils/other.ts"]);
  assert.ok(sourceChange.standard.includes("other.test.ts"));
  assert.ok(sourceChange.standard.includes("joined-driver.test.ts"));
  assert.ok(!sourceChange.standard.includes("labels.test.ts"));
});

test("documentation keeps the static gate but selects no runtime lanes", async t => {
  const plan = await createPlan(fixture(t), ["README.md", "docs/CONFIGURATION.md"]);
  assert.equal(plan.full, false);
  assert.deepEqual(plan.standard, []);
  assert.deepEqual(plan.e2e, []);
  for (const lane of ["build", "renderer", "mygo", "go", "windows", "windowsPackage"]) assert.equal(plan[lane], false);
});

for (const file of ["pnpm-lock.yaml", "package.json", ".github/workflows/ci.yml", "scripts/run-tests.mjs",
  "config/electron-builder.yml", "tests/helpers/fixture-cleanup.ts",
  "src/utils/deleted.ts", "new-toolchain/input.json"]) {
  test(`full fallback includes Windows packaging for ${file}`, async t => {
    const plan = await createPlan(fixture(t), [file]);
    assert.equal(plan.full, true);
    assert.equal(plan.windowsPackage, true);
    assert.equal(plan.standard.length, 4);
    assert.equal(plan.e2e.length, 1);
    assert.ok(plan.reasons.length);
  });
}

for (const file of ["src/permission/check.ts", "src/runtime/host/protocol.ts", "src/session/store.ts",
  "src/session/localReferences.ts", "src/extensions/skillDiscovery.ts", "src/config/schema.ts",
  "src/agent/AgentSession.ts", "src/utils/secrets.ts", "src/utils/windowsSecurity.ts"]) {
  test(`shared source uses dependency coverage and retains opaque tests and E2E: ${file}`, async t => {
    const root = fixture(t, { [file]: "export const value = true;", "tests/core.test.ts": `import '../${file}';` });
    const plan = await createPlan(root, [file]);
    assert.equal(plan.full, false);
    assert.deepEqual(plan.standard, ["core.test.ts", "dynamic.test.ts"]);
    assert.deepEqual(plan.e2e, ["process-e2e.test.ts"]);
    assert.equal(plan.build, true);
    assert.equal(plan.windows, true);
    assert.equal(plan.windowsPackage, false);
  });
}

test("explicit full run selects everything even without changes", async t => {
  const plan = await createPlan(fixture(t), [], { full: true });
  assert.equal(plan.full, true);
  assert.equal(plan.standard.length, 4);
  assert.equal(plan.windowsPackage, true);
});

test("uncovered source and unresolved relative imports widen to full", async t => {
  const root = fixture(t, { "src/utils/new.ts": "export const value = 1;" });
  assert.equal((await createPlan(root, ["src/utils/new.ts"])).full, true);
  writeFileSync(path.join(root, "tests/view.test.ts"), "import '../src/missing.js';");
  assert.equal((await createPlan(root, ["src/utils/format.ts"])).full, true);
});

test("runtime imports retain dependency edges while erased types stay in the static gate", async t => {
  const root = fixture(t, {
    "tests/typed.test.ts": "import type { Value } from '../src/utils/format.js';",
    "tests/typed-named.test.ts": "import { type Value } from '../src/utils/format.js';",
    "tests/typed-expression.test.ts": "type Value = import('../src/utils/format.js').Value;",
    "tests/typed-export.test.ts": "export type { Value } from '../src/utils/format.js';",
    "tests/typed-named-export.test.ts": "export { type Value } from '../src/utils/format.js';",
    "tests/mixed.test.ts": "import { type Value, format } from '../src/utils/format.js'; format();",
    "tests/require-import.test.ts": "import format = require('../src/utils/format.js');",
    "tests/literal.test.ts": "await import('../src/utils/format.js');"
  });
  const plan = await createPlan(root, ["src/utils/format.ts"]);
  for (const file of ["typed.test.ts", "typed-expression.test.ts", "typed-export.test.ts"]) assert.ok(!plan.standard.includes(file));
  for (const file of ["typed-named.test.ts", "typed-named-export.test.ts"]) assert.ok(plan.standard.includes(file));
  assert.ok(plan.standard.includes("mixed.test.ts"));
  assert.ok(plan.standard.includes("require-import.test.ts"));
  assert.ok(plan.standard.includes("literal.test.ts"));
});

function git(root, ...args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function history(t) {
  const root = fixture(t);
  git(root, "init", "-b", "main");
  git(root, "config", "user.name", "CI fixture");
  git(root, "config", "user.email", "fixture@example.invalid");
  git(root, "add", ".");
  git(root, "commit", "-m", "baseline");
  const base = git(root, "rev-parse", "HEAD");
  writeFileSync(path.join(root, "src/utils/format.ts"), "export const format = () => 'updated';");
  git(root, "commit", "-am", "cancelled run");
  const cancelled = git(root, "rev-parse", "HEAD");
  writeFileSync(path.join(root, "tests/other.test.ts"), "// second change\n");
  git(root, "commit", "-am", "current run");
  return { root, base, cancelled, head: git(root, "rev-parse", "HEAD") };
}

test("cancelled and failed pushes remain in the next comparison; PR success is not a main baseline", async t => {
  const { root, base, cancelled, head } = history(t);
  const comparison = await resolveComparison(root, "push", {}, { GITHUB_REF_NAME: "main", GITHUB_RUN_ID: "9" }, async () => [
    { id: 9, head_sha: head, head_branch: "main", event: "push", conclusion: "success" },
    { id: 8, head_sha: cancelled, head_branch: "main", event: "push", conclusion: "cancelled" },
    { id: 7, head_sha: cancelled, head_branch: "main", event: "push", conclusion: "failure" },
    { id: 6, head_sha: cancelled, head_branch: "main", event: "pull_request", conclusion: "success" },
    { id: 5, head_sha: base, head_branch: "main", event: "push", conclusion: "success" }
  ]);
  assert.equal(comparison.base, base);
  assert.deepEqual(changedFilesBetween(root, comparison.base, comparison.head), ["src/utils/format.ts", "tests/other.test.ts"]);
});

test("PR comparison uses the current base without inheriting main validation debt", async t => {
  const { root, base } = history(t);
  mkdirSync(path.join(root, "benchmarks"));
  writeFileSync(path.join(root, "benchmarks/changed.ts"), "// unverified main input");
  git(root, "add", "benchmarks/changed.ts");
  git(root, "commit", "-m", "main validation debt");
  const parent = git(root, "rev-parse", "HEAD");
  git(root, "checkout", "-b", "feature", base);
  writeFileSync(path.join(root, "tests/view.test.ts"), "import '../src/desktop/view.js'; // PR change");
  git(root, "commit", "-am", "feature");
  const feature = git(root, "rev-parse", "HEAD");
  git(root, "checkout", "main");
  git(root, "merge", "--no-ff", "feature", "-m", "merge fixture");
  const event = { number: 552, pull_request: { head: { sha: feature }, base: { ref: "main", sha: parent } } };
  const env = { GITHUB_SHA: git(root, "rev-parse", "HEAD"), GITHUB_REF: "refs/pull/552/merge" };
  for (const fetchRuns of [
    async () => [{ id: 1, head_sha: base, head_branch: "main", event: "push", conclusion: "success" }],
    async () => [],
    async () => { throw new Error("API unavailable"); }
  ]) {
    const comparison = await resolveComparison(root, "pull_request", event, env, fetchRuns);
    assert.equal(comparison.base, parent);
    assert.equal(comparison.head, git(root, "rev-parse", "HEAD"));
    const changes = changedFilesBetween(root, comparison.base, comparison.head);
    assert.deepEqual(changes, ["tests/view.test.ts"]);
    const plan = await createPlan(root, changes);
    assert.equal(plan.full, false);
    assert.deepEqual(plan.standard, ["view.test.ts"]);
    assert.deepEqual(plan.e2e, []);
    for (const lane of ["build", "renderer", "mygo", "go", "windows", "windowsPackage"]) assert.equal(plan[lane], false);
  }
  event.pull_request.head.sha = base;
  await assert.rejects(resolveComparison(root, "pull_request", event, env, async () => []), /merge result/u);
  event.pull_request.head.sha = feature;
  event.pull_request.base.sha = base;
  const refreshed = await resolveComparison(root, "pull_request", event, env, async () => []);
  assert.equal(refreshed.base, parent);
  assert.equal(refreshed.full, undefined);
  assert.deepEqual(changedFilesBetween(root, refreshed.base, refreshed.head), ["tests/view.test.ts"]);
  event.pull_request.base.sha = feature;
  await assert.rejects(resolveComparison(root, "pull_request", event, env, async () => []), /merge result/u);
});

test("PR plans include dependency changes introduced by the merge result", async t => {
  const { root, base } = history(t);
  const parent = git(root, "rev-parse", "HEAD");
  git(root, "checkout", "-b", "feature", base);
  writeFileSync(path.join(root, "package.json"), '{"type":"module"}');
  git(root, "add", "package.json");
  git(root, "commit", "-m", "dependency change");
  const feature = git(root, "rev-parse", "HEAD");
  git(root, "checkout", "main");
  git(root, "merge", "--no-ff", "feature", "-m", "merge fixture");
  const comparison = await resolveComparison(root, "pull_request", {
    number: 552, pull_request: { head: { sha: feature }, base: { ref: "main", sha: parent } }
  }, { GITHUB_SHA: git(root, "rev-parse", "HEAD"), GITHUB_REF: "refs/pull/552/merge" }, async () => []);
  assert.equal(comparison.base, parent);
  const plan = await createPlan(root, changedFilesBetween(root, comparison.base, comparison.head));
  assert.equal(plan.full, true);
  assert.match(plan.reasons.join(" "), /package.json/u);
});

for (const [files, expectedShards] of [
  [["README.md"], [1]],
  [["tests/view.test.ts"], [1]],
  [["tests/view.test.ts", "tests/other.test.ts"], [1, 2]],
  [["package.json"], [1, 2]]
]) {
  test(`plan command emits a complete matrix for ${files.join(", ")}`, async t => {
    const { root: temporaryRoot, head } = history(t);
    const root = realpathSync(temporaryRoot);
    mkdirSync(path.join(root, "scripts"));
    for (const name of ["ci-test-plan.mjs", "run-tests.mjs"]) {
      copyFileSync(new URL(name, import.meta.url), path.join(root, "scripts", name));
    }
    symlinkSync(fileURLToPath(new URL("../node_modules", import.meta.url)), path.join(root, "node_modules"), "dir");
    for (const file of files) writeFileSync(path.join(root, file), file === "package.json" ? "{}" : "// changed");
    git(root, "add", "--", ...files);
    git(root, "commit", "-m", "selected change");
    const output = path.join(root, "outputs");
    execFileSync(process.execPath, [path.join(root, "scripts/ci-test-plan.mjs"), "--base", head], {
      cwd: root, env: { ...process.env, GITHUB_OUTPUT: output }, stdio: "pipe", timeout: 15_000
    });
    const outputs = Object.fromEntries(readFileSync(output, "utf8").trim().split("\n").map(line => {
      const at = line.indexOf("=");
      return [line.slice(0, at), line.slice(at + 1)];
    }));
    const shards = JSON.parse(outputs.shards);
    assert.deepEqual(shards, expectedShards);
    const plan = JSON.parse(readFileSync(path.join(root, ".ci/plan.json"), "utf8"));
    assert.equal(outputs.standard, String(plan.standard.length > 0));
    const selected = shards.flatMap(shard => JSON.parse(execFileSync(process.execPath, [
      path.join(root, "scripts/run-tests.mjs"), "--standard", "--plan=.ci/plan.json", `--shard=${shard}/${shards.length}`, "--list"
    ], { cwd: root, encoding: "utf8", timeout: 15_000 })));
    assert.deepEqual(selected.sort(), plan.standard);
    assert.equal(new Set(selected).size, selected.length);
  });
}

test("large standard plans use four shards without gaps or duplicates", t => {
  const { root: temporaryRoot, head } = history(t);
  const root = realpathSync(temporaryRoot);
  mkdirSync(path.join(root, "scripts"));
  for (const name of ["ci-test-plan.mjs", "run-tests.mjs"]) copyFileSync(new URL(name, import.meta.url), path.join(root, "scripts", name));
  symlinkSync(fileURLToPath(new URL("../node_modules", import.meta.url)), path.join(root, "node_modules"), "dir");
  for (let index = 0; index < 395; index += 1) writeFileSync(path.join(root, `tests/scale-${index}.test.ts`), "");
  writeFileSync(path.join(root, "package.json"), "{}");
  git(root, "add", "--", "tests", "package.json");
  git(root, "commit", "-m", "large test set");
  const output = path.join(root, "outputs");
  const plan = (eventName = "pull_request") => {
    writeFileSync(output, "");
    execFileSync(process.execPath, [path.join(root, "scripts/ci-test-plan.mjs"), "--base", head], {
      cwd: root, env: { ...process.env, GITHUB_EVENT_NAME: eventName, GITHUB_OUTPUT: output }, stdio: "pipe", timeout: 20_000
    });
    const line = readFileSync(output, "utf8").split("\n").find(entry => entry.startsWith("shards="));
    return JSON.parse(line.slice("shards=".length));
  };
  assert.deepEqual(plan(), [1, 2], "399 files retain two shards");
  writeFileSync(path.join(root, "tests/scale-395.test.ts"), "");
  git(root, "add", "--", "tests/scale-395.test.ts");
  git(root, "commit", "-m", "cross shard threshold");
  for (const event of ["push", "workflow_dispatch", "schedule"]) assert.deepEqual(plan(event), [1, 2, 3, 4]);
  const shards = plan();
  assert.deepEqual(shards, [1, 2, 3, 4]);
  const planPath = path.join(root, ".ci/plan.json");
  const actualPlan = JSON.parse(readFileSync(planPath, "utf8"));
  assert.equal(actualPlan.standard.length, 400);
  for (const timings of [{}, Object.fromEntries(actualPlan.standard.map((name, index) => [name, (index + 1) * 13]))]) {
    writeFileSync(planPath, JSON.stringify({ ...actualPlan, timings }));
    const selected = shards.flatMap(shard => JSON.parse(execFileSync(process.execPath, [
      path.join(root, "scripts/run-tests.mjs"), "--standard", "--plan=.ci/plan.json", `--shard=${shard}/${shards.length}`, "--list"
    ], { cwd: root, encoding: "utf8", timeout: 15_000 })));
    assert.deepEqual(selected.sort(), actualPlan.standard);
    assert.equal(new Set(selected).size, selected.length);
  }
});

test("missing history, wrong-branch success, rewritten history and API failure request full validation", async t => {
  const { root, base } = history(t);
  const env = { GITHUB_REF_NAME: "main" };
  for (const runs of [[],
    [{ id: 1, head_sha: base, head_branch: "other", event: "push", conclusion: "success" }],
    [{ id: 1, head_sha: "0".repeat(40), head_branch: "main", event: "push", conclusion: "success" }]]) {
    const result = await resolveComparison(root, "push", {}, env, async () => runs);
    assert.equal(result.base, undefined);
    assert.match(result.reason, /no successful ancestor/u);
  }
  const result = await resolveComparison(root, "push", {}, env, async () => { throw new Error("API unavailable"); });
  assert.equal(result.base, undefined);
  assert.match(result.reason, /API unavailable/u);
  git(root, "checkout", "-b", "old-main", base);
  writeFileSync(path.join(root, "src/utils/other.ts"), "export const old = true;");
  git(root, "commit", "-am", "rewritten commit");
  const rewritten = git(root, "rev-parse", "HEAD");
  git(root, "checkout", "main");
  const diverged = await resolveComparison(root, "push", {}, env, async () => [
    { id: 2, head_sha: rewritten, head_branch: "main", event: "push", conclusion: "success" }
  ]);
  assert.equal(diverged.base, undefined);
});

test("Validate decides whether a run is a baseline, and timings only need passing test shards", async t => {
  const { root, base, cancelled } = history(t);
  const job = (name, conclusion) => ({ name, conclusion });
  const run = (id, head_sha, jobs, event = "push") => judgeRun({ id, head_sha, head_branch: "main", event, conclusion: "failure" }, jobs);
  const tests = [job("Tests (1/2)", "success"), job("Tests (2/2)", "success")];
  const retried = run(1, base, [...tests, job("MyGo macOS", "cancelled"), job("MyGo macOS (retry)", "success"), job("Validate", "success")]);
  const unassigned = run(2, cancelled, [...tests, job("MyGo macOS", "cancelled"), job("Validate", "failure")]);
  const broken = run(3, cancelled, [tests[0], job("Tests (2/2)", "failure"), job("Validate", "failure")]);
  assert.deepEqual([retried, unassigned, broken].map(item => [item.conclusion, item.timed]), [["success", true], ["failure", true], ["failure", false]]);
  const comparison = await resolveComparison(root, "push", {}, { GITHUB_REF_NAME: "main" }, async () => [broken, unassigned, retried]);
  assert.equal(comparison.base, base);
  assert.equal(comparison.runId, 2);
});

test("manual and scheduled runs force full while retaining timing history", async t => {
  const { root, base } = history(t);
  for (const event of ["workflow_dispatch", "schedule"]) {
    const result = await resolveComparison(root, event, {}, { GITHUB_REF_NAME: "main" }, async () => [
      { id: 1, head_sha: base, head_branch: "main", event: "push", conclusion: "success" }
    ]);
    assert.equal(result.full, true);
    assert.equal(result.runId, 1);
  }
});

test("renames retain both old and new paths, forcing coverage of the removed dependency", async t => {
  const { root, head } = history(t);
  renameSync(path.join(root, "src/utils/format.ts"), path.join(root, "src/utils/renamed.ts"));
  git(root, "add", ".");
  git(root, "commit", "-m", "rename");
  const files = changedFilesBetween(root, head);
  assert.deepEqual(files, ["src/utils/format.ts", "src/utils/renamed.ts"]);
  assert.equal((await createPlan(root, files)).full, true);
});

const macLanes = ["mygo", "mygo_compare", "mygo_replay", "mygo_native"];
const otherJobs = ["plan", "static", "test", "e2e", "build", "renderer", "go", "mygo_race", "mygo_windows", "mygo_windows_runtime", "windows", "windows_desktop"];
const jobResults = result => Object.fromEntries(otherJobs.map(job => [job, { result: typeof result === "function" ? result(job) : result }]));
// Mac 任务跑完时为每条 lane 报告一个结论；没有运行、没分到机器或被取消时没有。
const macUnused = { result: "skipped", outputs: {} };
const macAbandoned = { result: "abandoned", outputs: {} };
const macPassed = { result: "success", outputs: { mygo: "success", mygo_compare: "success", mygo_replay: "success", mygo_native: "success" } };
const macSkipped = { mygo_macos: macUnused, mygo_macos_retry: macUnused };
const macRan = { mygo_macos: macPassed, mygo_macos_retry: macUnused };
const rejection = (plan, needs) => { try { checkResults(plan, needs); return ""; } catch (error) { return error.message; } };
const everyLane = received => macLanes.map(lane => `${lane}: expected success, received ${received}`).join("\n");
const macStepIds = ["checkout", "setup", "mygo_build", "compare_chat", "compare_upload", "replay_sessions", "replay_panels", "replay_upload",
  "parity_protocol", "parity_vet", "parity_timeline", "parity_code_mode", "parity_build", "parity_pages", "parity_upload", "native_race", "native_rest"];
const macSteps = (changes = {}) => Object.fromEntries(macStepIds.map(id => [id, { outcome: changes[id] ?? "success", conclusion: changes[id] ?? "success", outputs: {} }]));

test("Validate accepts only planned skips and rejects failed, cancelled, missing or skipped required lanes", async t => {
  const plan = await createPlan(fixture(t), ["docs/README.md"]);
  const needs = { ...macSkipped, ...jobResults(job => ["plan", "static"].includes(job) ? "success" : "skipped") };
  assert.doesNotThrow(() => checkResults(plan, needs));
  for (const result of ["failure", "cancelled", "skipped", undefined]) {
    assert.throws(() => checkResults(plan, { ...needs, static: { result } }), /static/u);
  }
  assert.throws(() => checkResults({ ...plan, standard: ["view.test.ts"] }, needs), /test/u);
  assert.throws(() => checkResults(plan, { ...needs, test: { result: "failure" } }), /test/u);
});

test("Validate rejects static-gated skips and fail-fast cancellations in a full plan", async t => {
  const plan = await createPlan(fixture(t), [], { full: true });
  const needs = { ...macRan, ...jobResults("success") };
  assert.doesNotThrow(() => checkResults(plan, needs));
  const blocked = Object.fromEntries(Object.keys(needs).map(lane => [lane, {
    result: lane === "plan" ? "success" : lane === "static" ? "failure" : "skipped"
  }]));
  assert.throws(() => checkResults(plan, blocked), /static/u);
  for (const [job, lane] of [["test", "test"], ["e2e", "e2e"], ["build", "build"], ["renderer", "renderer"], ["go", "go"], ["mygo_macos", "mygo"], ["mygo_windows", "mygo_windows"], ["windows", "windows"]]) {
    for (const result of ["failure", "cancelled", "skipped", undefined]) {
      assert.throws(() => checkResults(plan, { ...needs, [job]: { result } }), new RegExp(`${lane}: expected success`, "u"), `${job} ${result}`);
    }
  }
});

test("Validate accepts a Mac job that never got a runner only when its single retry passes", async t => {
  const plan = await createPlan(fixture(t), [], { full: true });
  const attempts = (first, retry) => ({ ...jobResults("success"), mygo_macos: first, mygo_macos_retry: retry });
  const ended = result => ({ result, outputs: {} });
  for (const [first, retry] of [[macPassed, macUnused], [macAbandoned, macPassed]]) {
    assert.equal(rejection(plan, attempts(first, retry)), "", `${first.result}, ${retry.result}`);
  }
  for (const [first, retry, received] of [
    [macAbandoned, macUnused, "abandoned"], [macAbandoned, macAbandoned, "abandoned"], [macAbandoned, ended("failure"), "failure"],
    [macAbandoned, ended("cancelled"), "cancelled"], [macAbandoned, undefined, "missing"], [ended("cancelled"), macUnused, "cancelled"],
    [ended("failure"), macPassed, "inconsistent retries"], [ended("cancelled"), macPassed, "inconsistent retries"], [macPassed, undefined, "inconsistent retries"]]) {
    assert.equal(rejection(plan, attempts(first, retry)), everyLane(received), `${first.result}, ${retry?.result}`);
  }
  assert.equal(rejection(plan, { ...attempts(macPassed, macUnused), mygo_race: { result: "cancelled" } }), "mygo_race: expected success, received cancelled");
});

test("Validate names every failed Mac lane with its step and never passes a failed job on lane reports alone", async t => {
  const plan = await createPlan(fixture(t), [], { full: true });
  const ran = (result, outputs) => ({ ...jobResults("success"), mygo_macos: { result, outputs }, mygo_macos_retry: macUnused });
  assert.equal(rejection(plan, ran("failure", { mygo: "success", mygo_compare: "failure (compare_chat)", mygo_replay: "success", mygo_native: "failure (native_race, native_rest)" })),
    "mygo_compare: expected success, received failure (compare_chat)\nmygo_native: expected success, received failure (native_race, native_rest)");
  // 任务失败但读不到 lane 的结论，或者 lane 都报告通过，四条 lane 都不算通过。
  assert.equal(rejection(plan, ran("failure", {})), everyLane("failure"));
  assert.equal(rejection(plan, ran("failure", macPassed.outputs)), everyLane("failure"));
  // 超时和取消不看 lane 的结论。
  assert.equal(rejection(plan, ran("cancelled", macPassed.outputs)), everyLane("cancelled"));
  assert.equal(rejection(plan, ran("success", { ...macPassed.outputs, mygo_replay: "not run (replay_sessions)" })), "mygo_replay: expected success, received not run (replay_sessions)");
  assert.equal(rejection(plan, ran("success", { mygo: "success", mygo_compare: "success", mygo_replay: "success" })), "mygo_native: expected success, received missing");
  assert.equal(rejection(plan, { ...jobResults("success"), mygo_macos: macAbandoned,
    mygo_macos_retry: { result: "failure", outputs: { ...macPassed.outputs, mygo: "failure (parity_build)" } } }), "mygo: expected success, received failure (parity_build)");
});

test("a Mac lane reports its own failed steps; shared preparation fails every lane that uses it", () => {
  const passed = { mygo: "success", mygo_compare: "success", mygo_replay: "success", mygo_native: "success" };
  const skipped = ids => Object.fromEntries(ids.map(id => [id, "skipped"]));
  for (const [changes, expected] of [
    [{}, {}],
    [{ compare_chat: "failure" }, { mygo_compare: "failure (compare_chat)" }],
    [{ compare_upload: "failure" }, { mygo_compare: "failure (compare_upload)" }],
    [{ replay_sessions: "failure", replay_panels: "failure" }, { mygo_replay: "failure (replay_sessions, replay_panels)" }],
    [{ parity_vet: "failure", ...skipped(["parity_timeline", "parity_code_mode", "parity_build", "parity_pages"]) }, { mygo: "failure (parity_vet)" }],
    [{ native_race: "failure" }, { mygo_native: "failure (native_race)" }],
    [{ native_rest: "cancelled" }, { mygo_native: "cancelled (native_rest)" }],
    [{ mygo_build: "failure", ...skipped(["compare_chat", "replay_sessions", "replay_panels"]) }, { mygo_compare: "failure (mygo_build)", mygo_replay: "failure (mygo_build)" }],
    [{ setup: "failure", ...skipped(macStepIds.slice(2).filter(id => !id.endsWith("_upload"))) },
      { mygo: "failure (setup)", mygo_compare: "failure (setup)", mygo_replay: "failure (setup)", mygo_native: "failure (setup)" }],
    // 条件写错而没有运行的步骤不算通过。
    [{ parity_pages: "skipped" }, { mygo: "not run (parity_pages)" }]
  ]) assert.deepEqual(macLaneOutcomes(macSteps(changes)), { ...passed, ...expected }, JSON.stringify(changes));
  const partial = macSteps();
  delete partial.native_rest;
  assert.deepEqual(macLaneOutcomes(partial), { ...passed, mygo_native: "not run (native_rest)" });
});

test("the lane report sets one job output per lane and fails the job when a lane did not pass", t => {
  const root = fixture(t);
  const report = changes => {
    const output = path.join(root, "output");
    const summary = path.join(root, "summary");
    for (const file of [output, summary]) writeFileSync(file, "");
    const result = spawnSync(process.execPath, [fileURLToPath(new URL("./ci-test-plan.mjs", import.meta.url)), "--mac-lanes"],
      { env: { ...process.env, STEPS_JSON: JSON.stringify(macSteps(changes)), GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary }, encoding: "utf8" });
    return { status: result.status, stdout: result.stdout, output: readFileSync(output, "utf8"), summary: readFileSync(summary, "utf8") };
  };
  const passed = report({});
  assert.equal(passed.status, 0);
  assert.equal(passed.output, "mygo=success\nmygo_compare=success\nmygo_replay=success\nmygo_native=success\n");
  const failed = report({ parity_build: "failure", parity_pages: "skipped" });
  assert.equal(failed.status, 1);
  assert.equal(failed.output, "mygo=failure (parity_build)\nmygo_compare=success\nmygo_replay=success\nmygo_native=success\n");
  assert.match(failed.summary, /Desktop parity.*failure \(parity_build\)/u);
  assert.match(failed.stdout, /^::error title=MyGo macOS: Desktop parity::failure \(parity_build\)$/mu);
});

test("Validate command fails for a static-blocked run or cancelled test matrix", t => {
  const root = fixture(t);
  const planFile = path.join(root, "plan.json");
  writeFileSync(planFile, JSON.stringify({ standard: ["view.test.ts"], e2e: ["process-e2e.test.ts"], build: true, renderer: true, mygo: true, go: true, windows: true }));
  const needs = { ...macRan, ...jobResults("success") };
  const validate = results => execFileSync(process.execPath, [fileURLToPath(new URL("./ci-test-plan.mjs", import.meta.url)),
    "--check-results", "--output", planFile], { env: { ...process.env, NEEDS_JSON: JSON.stringify(results) }, stdio: "pipe" });
  assert.match(validate(needs).toString(), /All selected validation lanes passed/u);
  for (const [lane, result] of [["static", "failure"], ["test", "cancelled"]]) {
    const results = { ...needs, [lane]: { result } };
    if (lane === "static") for (const dependent of ["test", "e2e", "build", "renderer", "mygo_macos", "mygo_windows", "windows"]) results[dependent] = { result: "skipped" };
    assert.throws(() => validate(results), error => error.status === 1 && error.stderr.toString().includes(`${lane}: expected success, received ${result}`));
  }
});

test("workflow runs independent lanes in parallel and retains full-run and packaging gates", async () => {
  const { parse } = await import("yaml");
  const workflow = parse(readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8"));
  assert.ok("workflow_dispatch" in workflow.on);
  assert.ok(workflow.on.schedule.length);
  const outputs = { test: "standard", e2e: "e2e", build: "build", renderer: "renderer", go: "go", mygo_macos: "mygo",
    mygo_race: "mygo", mygo_windows: "mygo", mygo_windows_runtime: "mygo", windows: "windows", windows_desktop: "windows" };
  for (const [lane, output] of Object.entries(outputs)) {
    assert.deepEqual(workflow.jobs[lane].needs, ["plan"]);
    assert.equal(workflow.jobs[lane].if, `needs.plan.outputs.${output} == 'true'`);
    assert.ok(workflow.jobs.validate.needs.includes(lane));
  }
  assert.equal(workflow.jobs.plan.needs, undefined);
  assert.deepEqual(workflow.jobs.static.needs, ["plan"]);
  assert.equal(workflow.jobs.static.if, "needs.plan.outputs.static == 'true'");
  assert.equal(workflow.concurrency["cancel-in-progress"], "${{ github.event_name == 'pull_request' }}");
  assert.equal(workflow.concurrency.group, "ci-${{ github.workflow }}-${{ github.event_name == 'pull_request' && github.ref || github.run_id }}");
  assert.equal(workflow.on.pull_request, null, "required Validate must still be reported on documentation PRs");
  assert.equal(workflow.jobs.test.strategy["max-parallel"], 8);
  assert.equal(workflow.jobs.plan.outputs.shards, "${{ steps.plan.outputs.shards }}");
  assert.equal(workflow.jobs.test.strategy.matrix.shard, "${{ fromJSON(needs.plan.outputs.shards) }}");
  assert.ok(workflow.jobs.test.steps.some(step => step.run?.includes("--shard=${{ matrix.shard }}/${{ strategy.job-total }} --concurrency=4")));
  assert.equal(workflow.jobs.test.strategy["fail-fast"], "${{ github.event_name == 'pull_request' }}");
  assert.equal(workflow.jobs.validate.if, "${{ always() }}");
  assert.ok(workflow.jobs.validate.needs.includes("static"));
  const { mygo_macos: mac, mygo_macos_retry: macRetry, mygo_race: race } = workflow.jobs;
  const at = id => mac.steps.findIndex(item => item.id === id);
  const step = id => mac.steps[at(id)];
  const running = (job, text) => job.steps.findIndex(item => item.run?.includes(text));
  const inLane = (lane, text) => macLaneSteps[lane].find(id => step(id).run?.includes(text));
  // 一次运行只有这两个任务使用 Mac，后一个只在前一个没分到机器时运行，自己不再重试。
  assert.deepEqual(Object.keys(workflow.jobs).filter(name => workflow.jobs[name]["runs-on"] === "macos-15"), ["mygo_macos", "mygo_macos_retry"]);
  assert.deepEqual(macRetry.needs, ["mygo_macos"]);
  assert.equal(macRetry.if, "${{ !cancelled() && needs.mygo_macos.result == 'abandoned' }}", "only a job that never got a runner is queued again");
  for (const key of ["runs-on", "timeout-minutes", "outputs", "env", "steps"]) assert.deepEqual(macRetry[key], mac[key], `mygo_macos_retry ${key}`);
  assert.deepEqual(Object.keys(workflow.jobs).filter(name => [workflow.jobs[name].needs].flat().includes("mygo_macos_retry")), ["validate"]);
  assert.ok(workflow.jobs.validate.needs.includes("mygo_macos_retry"));
  // 四条 lane 依次运行，时限要容得下它们的总时长。
  assert.ok(mac["timeout-minutes"] >= 40);
  // 每个步骤都登记在某条 lane 里，否则它失败时没有 lane 报告。
  assert.deepEqual(mac.steps.map(item => item.id).filter(id => id !== "lanes").sort(), [...new Set(Object.values(macLaneSteps).flat())].sort());
  for (const [lane, ids] of Object.entries(macLaneSteps)) {
    assert.deepEqual(ids.map(at), ids.map(at).sort((a, b) => a - b), `${lane} steps run in the registered order`);
    assert.equal(mac.outputs[lane], `\${{ steps.lanes.outputs.${lane} }}`);
    // 一条 lane 的步骤只等本 lane 里更早的步骤，其他 lane 失败时照常运行。
    for (const [index, id] of ids.entries()) {
      const condition = step(id).if;
      if (["checkout", "setup", "mygo_build"].includes(id)) assert.equal(condition, undefined, id);
      else if (condition === "always()") assert.match(step(id).uses ?? "", /^actions\/upload-artifact@/u, id);
      else {
        const [, previous] = /^\$\{\{ !cancelled\(\) && steps\.(\w+)\.outcome == 'success' \}\}$/u.exec(condition) ?? [];
        assert.ok(ids.slice(0, index).includes(previous), `${id} waits for ${previous}`);
      }
    }
  }
  assert.equal(at("lanes"), mac.steps.length - 1);
  assert.equal(step("lanes").if, "always()");
  assert.equal(step("lanes").run, "node scripts/ci-test-plan.mjs --mac-lanes");
  assert.equal(step("lanes").env.STEPS_JSON, "${{ toJSON(steps) }}");
  // 原来四个任务运行的命令都保留，并留在原来的 lane 里。
  assert.ok(inLane("mygo", "node scripts/audit-mygo-parity.mjs --check"));
  assert.ok(inLane("mygo", "tests/message-timeline-tool-results.test.ts"));
  assert.ok(inLane("mygo", "go tool mygo vet .\ngo vet ./..."));
  assert.ok(inLane("mygo", "node scripts/run-tests.mjs code-mode-runtime\nnode scripts/run-tests.mjs code-mode-timing"));
  const afterBuild = "${{ !cancelled() && steps.mygo_build.outcome == 'success' }}";
  const runtimeOnly = "node scripts/build-mygo-beta.mjs --runtime-only";
  for (const lane of ["mygo_compare", "mygo_replay"]) assert.equal(inLane(lane, runtimeOnly), "mygo_build", lane);
  assert.equal(step(inLane("mygo_compare", "node scripts/compare-mygo-ui.mjs")).run, "node scripts/compare-mygo-ui.mjs");
  assert.ok(at(inLane("mygo", "node scripts/compare-mygo-ui.mjs --pages")) > at(inLane("mygo", "pnpm mygo:build")));
  const toured = step(inLane("mygo_replay", "tests/mygo-bridge-*.test.ts"));
  assert.equal(toured.env.BINY_MYGO_TEST_UI, "1");
  assert.equal(toured.env.BINY_MYGO_SHOTS, "${{ runner.temp }}/mygo-tour/tour");
  assert.ok(toured.env.BINY_MYGO_TEST_RUNTIME);
  assert.ok(toured.run.indexOf("node scripts/check-mygo-tour.mjs") > toured.run.indexOf("tests/mygo-bridge-*.test.ts"));
  const panels = step(inLane("mygo_replay", "-count=1 ./internal/panels"));
  assert.match(panels.run, /-race/u);
  assert.equal(panels.if, afterBuild);
  assert.equal(panels.env.BINY_MYGO_TEST_PTY, "1");
  assert.ok(panels.env.BINY_MYGO_TEST_RUNTIME);
  // 完整构建会重建运行时，排在使用运行时的步骤之后。
  for (const id of [toured.id, panels.id, inLane("mygo_compare", "node scripts/compare-mygo-ui.mjs")]) assert.ok(at(inLane("mygo", "pnpm mygo:build")) > at(id), id);
  // 三条 lane 在同一台机器上各用各的截图目录，上传的名称不变。
  const shotLanes = ["mygo", "mygo_compare", "mygo_replay"];
  const uploads = ["mygo-parity-pages", "mygo-parity", "mygo-tour"]
    .map((artifact, index) => step(macLaneSteps[shotLanes[index]].find(id => step(id).with?.name === artifact)));
  for (const upload of uploads) assert.equal(upload.if, "always()");
  assert.equal(new Set(uploads.map(upload => upload.with.path)).size, 3);
  const shooting = mac.steps.filter(item => item.env?.BINY_MYGO_SHOTS);
  assert.equal(shooting.length, 3);
  for (const item of shooting) {
    const upload = uploads[shotLanes.findIndex(lane => macLaneSteps[lane].includes(item.id))];
    assert.ok(`${item.env.BINY_MYGO_SHOTS}/`.startsWith(`${upload.with.path}/`), item.id);
  }
  // 每个包都在 macOS 上运行，也都做一次竞态检测；两处排除的包必须在别处单独列出。
  const rest = "$(cd native/mygo-desktop && go list ./internal/... | grep -vE '/internal/(panels|settings)$')";
  assert.match(step(inLane("mygo_native", "./internal/settings")).run, /^node scripts\/run-go-tests\.mjs --race .* \. \.\/internal\/settings$/u);
  assert.match(step(inLane("mygo_native", rest)).run, /^node scripts\/run-go-tests\.mjs --jobs=3 /u);
  assert.match(race.steps[running(race, rest)].run, /^node scripts\/run-go-tests\.mjs --race /u);
  assert.ok(race.steps[running(race, rest)].run.includes("--shard=${{ matrix.shard }}/${{ strategy.job-total }}"));
  assert.deepEqual(race.strategy.matrix.shard, [1, 2]);
  assert.equal(race.strategy["fail-fast"], false);
  const setup = workflow.jobs.mygo_windows;
  const packaged = setup.steps.findIndex(step => step.run === "node scripts/build-mygo-beta.mjs --installer");
  assert.ok(packaged >= 0 && setup.steps[packaged + 1].run.startsWith("node scripts/verify-mygo-setup.mjs"));
  assert.equal(setup.steps.find(step => step.run?.includes("SetCompress")).if, "env.FULL_PACKAGE != 'true'", "daily and manual runs keep the shipped compression");
  assert.equal(workflow.env.FULL_PACKAGE, "${{ github.event_name == 'schedule' || github.event_name == 'workflow_dispatch' }}");
  const everyday = workflow.jobs.mygo_windows_runtime.steps.find(step => step.run?.includes("tests/mygo-bridge-everyday.test.ts"));
  assert.equal(everyday.if, afterBuild);
  assert.ok(everyday.env.BINY_MYGO_TEST_RUNTIME);
  const windows = workflow.jobs.windows_desktop.steps;
  assert.equal(windows.find(step => step.name === "Package Windows application").if, "needs.plan.outputs.windows_package == 'true'");
  assert.equal(windows.find(step => step.with?.name === "windows-x64").if, "needs.plan.outputs.windows_package == 'true'");
  assert.equal(windows.find(step => step.name === "Validate built Electron Host").if, undefined);
  for (const lane of ["test", "e2e"]) {
    assert.ok(workflow.jobs[lane].steps.some(step => step.run?.includes("--plan=.ci/plan.json")));
    assert.ok(workflow.jobs[lane].steps.some(step => step.with?.name === "ci-plan"));
  }
});

function mergeIdentityFixture(t) {
  const { root, base, head: parent } = history(t);
  git(root, "checkout", "-b", "identity-feature", base);
  writeFileSync(path.join(root, "tests/view.test.ts"), "// identity PR change");
  git(root, "commit", "-am", "identity feature");
  const feature = git(root, "rev-parse", "HEAD");
  git(root, "checkout", "main");
  git(root, "merge", "--no-ff", "identity-feature", "-m", "identity merge");
  const head = git(root, "rev-parse", "HEAD");
  return { root, base, parent, feature, head,
    event: { number: 552, pull_request: { head: { sha: feature }, base: { ref: "main", sha: parent } } },
    env: { GITHUB_SHA: head, GITHUB_REF: "refs/pull/552/merge" } };
}

for (const stale of [false, true]) {
  test(`PR provenance accepts ${stale ? "forward base refresh" : "exact base"} without inheriting main changes`, async t => {
    const f = mergeIdentityFixture(t);
    if (stale) f.event.pull_request.base.sha = f.base;
    for (const unavailable of [false, true]) {
      const comparison = await resolveComparison(f.root, "pull_request", f.event, f.env, async () => {
        if (unavailable) throw new Error("history unavailable");
        return [];
      });
      assert.equal(comparison.base, f.parent);
      assert.equal(comparison.head, f.head);
      assert.equal(comparison.full, undefined);
      assert.deepEqual(changedFilesBetween(f.root, comparison.base, comparison.head), ["tests/view.test.ts"]);
    }
  });
}

for (const [label, alter] of [
  ["wrong checkout SHA", f => { f.env.GITHUB_SHA = f.feature; }],
  ["missing checkout SHA", f => { delete f.env.GITHUB_SHA; }],
  ["wrong PR number", f => { f.event.number = 553; }],
  ["missing PR number", f => { delete f.event.number; }],
  ["fractional PR number", f => { f.event.number = 552.5; }],
  ["head ref instead of merge ref", f => { f.env.GITHUB_REF = "refs/pull/552/head"; }],
  ["branch ref", f => { f.env.GITHUB_REF = "refs/heads/main"; }],
  ["missing ref", f => { delete f.env.GITHUB_REF; }],
  ["wrong second parent", f => { f.event.pull_request.head.sha = f.base; }],
  ["nonancestor base", f => { f.event.pull_request.base.sha = f.feature; }],
  ["base newer than first parent", f => { f.event.pull_request.base.sha = f.head; }],
  ["invalid base SHA", f => { f.event.pull_request.base.sha = "main"; }],
  ["missing PR payload", f => { delete f.event.pull_request; }],
  ["one-parent checkout", f => {
    git(f.root, "checkout", "--detach", f.feature);
    f.env.GITHUB_SHA = f.feature;
  }],
  ["root checkout", f => {
    git(f.root, "checkout", "--detach", f.base);
    f.env.GITHUB_SHA = f.base;
  }],
  ["three-parent checkout", f => {
    const tree = git(f.root, "rev-parse", "HEAD^{tree}");
    const octopus = git(f.root, "commit-tree", tree, "-p", f.parent, "-p", f.feature, "-p", f.base, "-m", "invalid octopus");
    git(f.root, "checkout", "--detach", octopus);
    f.env.GITHUB_SHA = octopus;
  }]
]) {
  test(`PR provenance rejects ${label} before fetching history`, async t => {
    const f = mergeIdentityFixture(t);
    alter(f);
    let calls = 0;
    await assert.rejects(resolveComparison(f.root, "pull_request", f.event, f.env, async () => {
      calls++;
      return [];
    }), /merge result/u);
    assert.equal(calls, 0);
  });
}

test("Vite SSR consumers stay selected when an ordinary import already proves coverage", async t => {
  const root = fixture(t, {
    "tests/vite-view.test.ts": "import { createServer } from 'vite'; const server = await createServer(); await server.ssrLoadModule('/src/desktop/view.ts');",
    "tests/helpers/vite-loader.ts": "import { createServer } from 'vite'; export const load = async (file: string) => (await createServer()).ssrLoadModule(file);",
    "tests/vite-helper.test.ts": "import { load } from './helpers/vite-loader.js'; await load('/src/desktop/view.ts');",
    "tests/vite-dynamic.test.ts": "const { createServer } = await import('vite'); await (await createServer()).ssrLoadModule('/src/desktop/view.ts');"
  });
  const plan = await createPlan(root, ["src/desktop/view.ts"]);
  assert.equal(plan.full, false, "exercise selective planning rather than the no-consumer fallback");
  assert.ok(plan.standard.includes("view.test.ts"), "ordinary static consumer remains selected");
  assert.ok(plan.standard.includes("vite-view.test.ts"), "Vite SSR reads the same changed source and must remain selected");
  assert.ok(plan.standard.includes("vite-helper.test.ts"), "Vite opacity propagates through shared helpers");
  assert.ok(plan.standard.includes("vite-dynamic.test.ts"), "literal dynamic Vite imports also load source outside the import graph");
  assert.ok(!plan.standard.includes("other.test.ts"), "unrelated pure tests remain unselected");
  const testOnly = await createPlan(root, ["tests/other.test.ts"]);
  assert.equal(testOnly.full, false);
  assert.deepEqual(testOnly.standard, ["other.test.ts"], "test-only changes do not select unrelated Vite consumers");
  const docsOnly = await createPlan(root, ["README.md"]);
  assert.equal(docsOnly.full, false);
  assert.deepEqual(docsOnly.standard, [], "documentation-only changes remain static-only");
});

test("documentation probe skips only a verified documentation-only event", t => {
  const { root: temporaryRoot, head } = history(t);
  const root = realpathSync(temporaryRoot);
  writeFileSync(path.join(root, "README.md"), "docs");
  git(root, "add", "README.md");
  git(root, "commit", "-m", "docs only");
  const event = { before: head, after: git(root, "rev-parse", "HEAD") };
  assert.equal(documentationOnly(root, "push", event), true);
  mkdirSync(path.join(root, "scripts"));
  copyFileSync(new URL("ci-test-plan.mjs", import.meta.url), path.join(root, "scripts/ci-test-plan.mjs"));
  const eventPath = path.join(root, "event.json");
  const output = path.join(root, "output.txt");
  writeFileSync(eventPath, JSON.stringify(event));
  const env = { ...process.env, GITHUB_EVENT_NAME: "push", GITHUB_EVENT_PATH: eventPath, GITHUB_OUTPUT: output,
    GITHUB_API_URL: "http://127.0.0.1:1", GH_TOKEN: "" };
  for (const flag of ["--probe-docs", "--ci"]) execFileSync(process.execPath, [path.join(root, "scripts/ci-test-plan.mjs"), flag], { cwd: root, env, stdio: "pipe", timeout: 5000 });
  assert.match(readFileSync(output, "utf8"), /docs_only=true\n/);
  assert.match(readFileSync(output, "utf8"), /static=false\n/);
  assert.equal(JSON.parse(readFileSync(path.join(root, ".ci/plan.json"), "utf8")).documentationOnly, true);
  execFileSync(process.execPath, [path.join(root, "scripts/ci-test-plan.mjs"), "--ci", "--full"], { cwd: root, env, stdio: "pipe", timeout: 5000 });
  const fullPlan = JSON.parse(readFileSync(path.join(root, ".ci/plan.json"), "utf8"));
  assert.equal(fullPlan.full, true);
  assert.notEqual(fullPlan.documentationOnly, true);

  for (const name of ["schedule", "workflow_dispatch", "unknown"]) assert.equal(documentationOnly(root, name, event), false);
  assert.equal(documentationOnly(root, "push", { ...event, before: "0".repeat(40) }), false);
  assert.equal(documentationOnly(root, "push", { ...event, after: head }), false);
  writeFileSync(path.join(root, "src/utils/format.ts"), "export const format = () => 'changed';");
  git(root, "add", "src/utils/format.ts");
  git(root, "commit", "-m", "code and docs");
  assert.equal(documentationOnly(root, "push", { ...event, after: git(root, "rev-parse", "HEAD") }), false);
  git(root, "checkout", "-b", "docs-pr", head);
  writeFileSync(path.join(root, "README.md"), "PR docs");
  git(root, "add", "README.md");
  git(root, "commit", "-m", "PR docs");
  const prHead = git(root, "rev-parse", "HEAD");
  git(root, "checkout", "-b", "merge-result", head);
  git(root, "merge", "--no-ff", "docs-pr", "-m", "PR merge");
  const pr = { pull_request: { base: { sha: head }, head: { sha: prHead } } };
  assert.equal(documentationOnly(root, "pull_request", pr), true);
  pr.pull_request.base.sha = prHead;
  assert.equal(documentationOnly(root, "pull_request", pr), false);
});

test("documentation Validate accepts only explicit skipped lanes and a successful plan", async t => {
  const plan = { ...await createPlan(fixture(t), ["README.md"]), documentationOnly: true };
  const needs = { ...macSkipped, ...jobResults(job => job === "plan" ? "success" : "skipped") };
  assert.doesNotThrow(() => checkResults(plan, needs));
  for (const lane of Object.keys(needs)) {
    for (const result of ["failure", "cancelled", undefined]) assert.throws(() => checkResults(plan, { ...needs, [lane]: { result } }));
  }
  assert.throws(() => checkResults({ ...plan, documentationOnly: false }, needs), /static/);
});

test("thousand-file plans use eight shards and keep each selected test exactly once", t => {
  const { root: temporaryRoot, head } = history(t);
  const root = realpathSync(temporaryRoot);
  mkdirSync(path.join(root, "scripts"));
  for (const name of ["ci-test-plan.mjs", "run-tests.mjs"]) copyFileSync(new URL(name, import.meta.url), path.join(root, "scripts", name));
  for (let index = 0; index < 1000; index += 1) writeFileSync(path.join(root, `tests/large-${index}.test.ts`), "");
  writeFileSync(path.join(root, "package.json"), "{}");
  git(root, "add", "tests", "package.json");
  git(root, "commit", "-m", "full validation");
  const output = path.join(root, "outputs");
  execFileSync(process.execPath, [path.join(root, "scripts/ci-test-plan.mjs"), "--base", head], {
    cwd: root, env: { ...process.env, GITHUB_OUTPUT: output }, stdio: "pipe", timeout: 15000
  });
  const shards = JSON.parse(readFileSync(output, "utf8").split("\n").find(line => line.startsWith("shards=")).slice(7));
  assert.deepEqual(shards, [1, 2, 3, 4, 5, 6, 7, 8]);
  const plan = JSON.parse(readFileSync(path.join(root, ".ci/plan.json"), "utf8"));
  const selected = shards.flatMap(shard => JSON.parse(execFileSync(process.execPath, [
    path.join(root, "scripts/run-tests.mjs"), "--standard", "--plan=.ci/plan.json", `--shard=${shard}/8`, "--list"
  ], { cwd: root, encoding: "utf8", timeout: 15000 })));
  assert.deepEqual(selected.sort(), plan.standard);
  assert.equal(new Set(selected).size, selected.length);
});

test("a documentation-only success cannot hide an unverified main code change", async t => {
  const { root, base } = history(t);
  writeFileSync(path.join(root, "README.md"), "documentation");
  git(root, "add", "README.md");
  git(root, "commit", "-m", "documentation only");
  const docs = git(root, "rev-parse", "HEAD");
  writeFileSync(path.join(root, "tests/view.test.ts"), "// new test change");
  git(root, "commit", "-am", "next change");
  const run = (id, sha, event = "push") => ({ id, head_sha: sha, head_branch: "main", event, conclusion: "success" });
  const comparison = await resolveComparison(root, "push", {}, { GITHUB_REF_NAME: "main" }, async () => [run(2, docs), run(1, base)]);
  assert.equal(comparison.base, base);
  assert.ok(changedFilesBetween(root, comparison.base, comparison.head).includes("src/utils/format.ts"));
  const full = await resolveComparison(root, "push", {}, { GITHUB_REF_NAME: "main" }, async () => [run(3, docs, "workflow_dispatch"), run(2, docs), run(1, base)]);
  assert.equal(full.base, docs, "explicit full validation of a docs commit is still a valid baseline");
});
