import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { configSchema, defaultConfig } from "../src/config/schema.js";
import { createCommandRuntime } from "../src/runtime/CommandRuntime.js";

const root = await mkdtemp(path.join(os.tmpdir(), "biny-activity-runtime-surface-"));
const priorAgentDir = process.env.BINY_AGENT_DIR;
process.env.BINY_AGENT_DIR = path.join(root, "agent");
const config = configSchema.parse({
  ...defaultConfig,
  providers: {
    ...defaultConfig.providers,
    deepseek: { ...defaultConfig.providers.deepseek, apiKey: "test-only-api-key" }
  }
});
let runtime: Awaited<ReturnType<typeof createCommandRuntime>> | undefined;
try {
  runtime = await createCommandRuntime(root, {
    configStore: { load: async () => config, save: async () => undefined }
  });
  const names = runtime.listTools().map((tool) => tool.name);
  assert.equal(names.some((name) => name.startsWith("activity_")), false);
} finally {
  await runtime?.close();
  if (priorAgentDir === undefined) delete process.env.BINY_AGENT_DIR;
  else process.env.BINY_AGENT_DIR = priorAgentDir;
  await rm(root, { recursive: true, force: true });
}
