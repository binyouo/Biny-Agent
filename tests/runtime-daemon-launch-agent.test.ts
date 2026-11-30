import assert from "node:assert/strict";
import { runtimeHostLaunchAgentPlist } from "../src/cli/commands/runtimeManagement.js";

// launchd 的 KeepAlive 会在进程退出后立即重启它；被常驻托管的 Host 若仍按 ephemeral 空闲退出，就会循环重启。
const plist = runtimeHostLaunchAgentPlist("com.biny.runtime.test", "/tmp/biny-daemon-workspace");
assert.match(plist, /<key>KeepAlive<\/key><true\/>/u);
const programArguments = [...(plist.match(/<key>ProgramArguments<\/key><array>(.*?)<\/array>/u)?.[1] ?? "")
  .matchAll(/<string>([^<]*)<\/string>/gu)].map((match) => match[1]);
const host = programArguments.indexOf("runtime-host");
assert.notEqual(host, -1);
const hostArguments = programArguments.slice(host + 1);
const mode = hostArguments.indexOf("--lifecycle-mode");
assert.notEqual(mode, -1, "a KeepAlive daemon must pin the Host lifecycle mode");
assert.equal(hostArguments[mode + 1], "service");

console.log("runtime daemon launch agent tests passed");
