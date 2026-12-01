import { memoryPolicySchema, type MemoryPolicy } from "../../src/personalization/index.js";

export function createRuntimeHostMemoryPolicy(): MemoryPolicy {
  return memoryPolicySchema.parse({
    enabled: true,
    sleepEnabled: true,
    sleepTime: "00:00",
    useMemories: false,
    generateMemories: false,
    extractModel: undefined,
    maxRecalled: 3
  });
}
