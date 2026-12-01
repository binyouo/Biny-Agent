import { readyHostClient } from "../helpers/readyHostClient.js";
import { spawnRuntimeHost } from "../../src/runtime/RuntimeHost.js";

const [root, configDir] = process.argv.slice(2);
if (!root || !configDir) throw new Error("Missing fixture paths");
const host = await readyHostClient(await spawnRuntimeHost(root, {
  workspaceRoot: root, configDir, idleGraceMs: 100,
  clientId: "launch-owner", surface: "desktop"
}));

process.send?.({ pid: host.process.pid });
process.on("message", (message) => {
  if (message === "exit") void host.client.close().then(() => process.exit(0));
});
