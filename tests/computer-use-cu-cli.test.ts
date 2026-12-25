import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";
import { Command } from "commander";
import { registerCuCommands } from "../src/cli/commands/cu.js";
import { NativeProcessDriver } from "../src/computer/nativeDriver.js";

const entry = path.resolve("src/cli/index.ts");
const runHelp = (...args: string[]): string => {
  const result = spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), entry, "cu", ...args, "--help"], {
    cwd: path.resolve("."), encoding: "utf8"
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
};

const cu = runHelp();
for (const verb of ["status", "doctor", "grant", "list_apps", "apps", "windows", "snap", "shot",
                    "click", "type", "type_text", "press", "press_key", "scroll", "drag", "menu",
                    "set_value", "launch_app", "raise", "lens", "intent", "shutdown"]) {
  assert.match(cu, new RegExp(`^\\s+${verb}\\b`, "mu"), `cu 缺动词 ${verb}`);
}
assert.doesNotMatch(runHelp("status"), /--pid/u);

assert.match(runHelp("windows"), /<bundle\|pid>/u);
assert.match(runHelp("snap"), /--window\s+<id>/u);
assert.match(runHelp("get_app_state"), /--out\s+<path>/u);
assert.match(runHelp("snap"), /--depth\s+<n>/u);
assert.match(runHelp("get_app_state"), /--no-shot/u);
assert.doesNotMatch(runHelp("snap"), /--out|--shot-out|--shot-max-width|--no-shot/u);
assert.match(runHelp("launch_app"), /--activates/u);
assert.match(runHelp("list_apps"), /--days\s+<n>/u);
assert.match(runHelp("type_text"), /--pid\s+<n>/u);
assert.match(runHelp("type_text"), /--input-method\s+<method>/u);
assert.match(runHelp("type_text"), /--bundle\s+<id>/u);
assert.match(runHelp("pip", "open"), /--on-minimize/u);
assert.match(runHelp("pip", "close"), /--all/u);
assert.ok(runHelp("appshot").length > 0);
assert.match(runHelp("press_key"), /--pid\s+<n>/u);
assert.match(runHelp("get_app_state"), /bundle\|pid/u);
assert.match(runHelp("perform_secondary_action"), /pixel/u);
assert.ok(runHelp("snap").length > 0, "snap 作为原名仍应可用");
assert.ok(runHelp("menu").length > 0, "menu 作为原名仍应可用");

assert.match(runHelp("scroll"), /refOrDirection/u);
assert.match(runHelp("scroll"), /\[direction\]/u);
assert.match(runHelp("scroll"), /--pages\s+<n>/u);
assert.match(runHelp("drag"), /<x1>\s+<y1>\s+<x2>\s+<y2>/u);
assert.match(runHelp("drag"), /--button\s+<name>/u);
assert.match(runHelp("raise"), /--window\s+<id>/u);
assert.match(runHelp("lens"), /\[mode\]/u);
assert.match(runHelp("lens"), /on \| off \| toggle/u);
assert.match(runHelp("click"), /--pixel\s+<x>\s+<y\.\.\.>/u);
assert.match(runHelp("click"), /--strategy\s+<name>/u);
assert.match(runHelp("click"), /--button\s+<name>/u);
assert.match(runHelp("click"), /--clicks\s+<n>/u);
assert.match(runHelp("type"), /--append/u);
assert.match(runHelp("type"), /<ref>/u);
assert.match(runHelp("press"), /Increment/u);

assert.doesNotMatch(runHelp("press_key"), /--global/u);
assert.doesNotMatch(runHelp("type_text"), /--global/u);
assert.match(runHelp("click"), /\[ref\]/u);
assert.doesNotMatch(runHelp("click"), /--pid\s+<n>\s+target pid \(required\)/u);

for (const scenario of [
  { verb: "click", args: ["--pixel", "10", "20"], command: "click", fields: { x: 10, y: 20 } },
  { verb: "drag", args: ["10", "20", "30", "40"], command: "drag", fields: { x1: 10, y1: 20, x2: 30, y2: 40 } },
  { verb: "perform_secondary_action", args: ["--pixel", "10", "20"], command: "perform_secondary_action", fields: { x: 10, y: 20 } },
  { verb: "menu", args: ["--pixel", "10", "20"], command: "perform_secondary_action", fields: { x: 10, y: 20 } }
]) {
  test(`CLI ${scenario.verb} forwards the explicit window required by background input; help-only tests missed dispatch`, async context => {
    const requests: Array<{ command: string; args: Record<string, unknown> }> = [];
    context.mock.method(console, "log", () => undefined);
    context.mock.method(NativeProcessDriver.prototype, "daemonCommand", async (command: string, args: Record<string, unknown>) => {
      requests.push({ command, args });
      return { data: {}, images: [] };
    });
    const program = new Command().exitOverride();
    registerCuCommands(program);
    await program.parseAsync(["node", "biny", "cu", scenario.verb, ...scenario.args, "--pid", "123", "--window", "456", "--json"]);
    assert.equal(requests.length, 1);
    assert.equal(requests[0]?.command, scenario.command);
    for (const [key, value] of Object.entries({ ...scenario.fields, pid: 123, window_id: 456 })) assert.equal(requests[0]?.args[key], value);
    assert.equal(requests[0]?.args.delivery, undefined, "exact window identity must not imply foreground delivery");
    assert.match(runHelp(scenario.verb), /--window\s+<id>/u);
  });
}
