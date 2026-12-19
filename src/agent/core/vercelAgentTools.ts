import { captureToolSearchSchemas, supportsNativeToolSearch } from "./nativeToolSearch.js";
import { jsonSchema, tool, type ToolSet } from "ai";
import { openai } from "@ai-sdk/openai";
import type { JSONSchema7 } from "@ai-sdk/provider";
import { assistantSnapshot, type VercelLoopState } from "./vercelAgentLoop.js";
import type { AgentToolResult } from "./types.js";
import { errorMessage, isRecord } from "./vercelAgentUtils.js";
import { normalizeToolParameters, openAiCompatibleToolParameters, validateJsonSchema, type JsonObjectSchema } from "../../tools/schema.js";
import { stableAgentTools } from "../../llm/promptCache.js";
import type { AgentTool } from "./types.js";

type CachedToolSchemaEntry = {
  standard?: { parameters: JsonObjectSchema; inputSchema: ReturnType<typeof jsonSchema> };
  openAiCompatible?: { parameters: JsonObjectSchema; inputSchema: ReturnType<typeof jsonSchema> };
};
const toolSchemaWrapperCache = new WeakMap<object, Map<string, CachedToolSchemaEntry>>();

function cachedToolInputSchema(agentTool: AgentTool, openAiCompatible: boolean): { parameters: JsonObjectSchema; inputSchema: ReturnType<typeof jsonSchema> } {
  const paramKey = typeof agentTool.parameters === "object" && agentTool.parameters !== null ? agentTool.parameters : agentTool;
  let byName = toolSchemaWrapperCache.get(paramKey);
  if (!byName) {
    byName = new Map();
    toolSchemaWrapperCache.set(paramKey, byName);
  }
  let entry = byName.get(agentTool.name);
  if (!entry) {
    entry = {};
    byName.set(agentTool.name, entry);
  }
  const slot = openAiCompatible ? "openAiCompatible" : "standard";
  const existing = entry[slot];
  if (existing) return existing;
  // AI SDK 的 schema 也属于 provider 出站边界；不能只在 prompt-cache 投影时修正。
  // 这里提前校验，首轮失败会在任何 tool.started 之前变成带工具名和路径的本地错误。
  const parameters = openAiCompatible
    ? openAiCompatibleToolParameters(agentTool.name, agentTool.parameters)
    : normalizeToolParameters(agentTool.name, agentTool.parameters);
  const wrapped = {
    parameters,
    inputSchema: jsonSchema(parameters as unknown as JSONSchema7, {
      // jsonSchema 本身只描述出站 schema；显式校验才能触发 SDK 的参数修复和拒绝路径。
      validate: (value) => {
        const validation = validateJsonSchema(parameters, value);
        return validation.ok
          ? { success: true, value }
          : { success: false, error: new Error(`Invalid tool arguments for ${agentTool.name}: ${validation.errors.join("; ")}`) };
      }
    })
  };
  entry[slot] = wrapped;
  return wrapped;
}

export function createVercelTools(state: VercelLoopState): ToolSet {
  const openAiCompatible = state.model.provider === "openai-compatible";
  const entries = stableAgentTools(state.tools, state.promptProjectionCache).map((agentTool) => {
    const { inputSchema } = cachedToolInputSchema(agentTool, openAiCompatible);
    return [
    agentTool.name,
    tool({
      description: agentTool.description,
      providerOptions: agentTool.anthropicDeferredDigest ? { anthropic: { deferLoading: true } } : undefined,
      inputSchema,
      execute: async (input: unknown, options: { toolCallId: string; abortSignal?: AbortSignal }) => {
        const execute = async (): Promise<AgentToolResult> => {
          const args = isRecord(input) ? input : {};
          state.displayEvents.push({
            type: "tool_execution_start",
            toolCallId: options.toolCallId,
            toolName: agentTool.name,
            args
          });
          let result: AgentToolResult;
          try {
            await state.config.beforeToolExecution?.(assistantSnapshot(state));
            result = await agentTool.execute(
              options.toolCallId,
              args,
              options.abortSignal,
              (update) => {
                state.displayEvents.push({
                  type: "tool_execution_update",
                  toolCallId: options.toolCallId,
                  toolName: agentTool.name,
                  update
                });
              }
            );
            if (agentTool.name === "ToolSearch" && supportsNativeToolSearch(state.model) && state.config.resolveToolSearchTools) {
              captureToolSearchSchemas(result, state.context.messages, state.config.resolveToolSearchTools);
            }
          } catch (error) {
            result = {
              content: [{ type: "text", text: errorMessage(error) }],
              isError: true
            };
          }
          state.toolResults.set(options.toolCallId, result);
          state.displayEvents.push({
            type: "tool_execution_end",
            toolCallId: options.toolCallId,
            toolName: agentTool.name,
            result
          });
          if (result.terminate) state.terminateRequested = true;
          return result;
        };

        const target = agentTool.deferredTarget && isRecord(input) && typeof input.name === "string"
          ? agentTool.deferredTarget(input.name) : agentTool;
        const sequential = state.config.toolExecution === "sequential" || target?.executionMode === "sequential";
        if (!sequential) return await execute();

        const previous = state.sequentialToolTail;
        let release: (() => void) | undefined;
        state.sequentialToolTail = new Promise<void>((resolve) => { release = resolve; });
        await previous;
        try {
          return await execute();
        } finally {
          release?.();
        }
      }
    })
    ] as const;
  });
  const tools = Object.fromEntries(entries) as ToolSet;
  for (const agentTool of state.tools) {
    if (agentTool.name === "ToolSearch" && supportsNativeToolSearch(state.model) && state.config.resolveToolSearchTools) {
      const execute = tools[agentTool.name]!.execute!;
      tools[agentTool.name] = {
        ...openai.tools.toolSearch({ execution: "client", description: agentTool.description, parameters: normalizeToolParameters(agentTool.name, agentTool.parameters) as unknown as Record<string, unknown> }),
        execute: async (input, options) => {
          const result = await execute(input.arguments ?? {}, options) as AgentToolResult;
          return { tools: (result.details as { loadedToolSchemas?: Array<Record<string, unknown>> } | undefined)?.loadedToolSchemas ?? [] };
        }
      };
      continue;
    }
    if (agentTool.providerTool !== "openai-apply-patch") continue;
    const execute = tools[agentTool.name]!.execute!;
    tools[agentTool.name] = {
      ...openai.tools.applyPatch({}),
      execute: async (input, options) => {
        const result = await execute(input, options) as AgentToolResult;
        return { status: result.isError ? "failed" : "completed", output: result.content.map((part) => part.type === "text" ? part.text : "").join("\n") };
      }
    };
  }
  return tools;
}
