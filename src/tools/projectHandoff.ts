import { z } from "zod";
import { handOffToProject } from "../runtime/projectHandoff.js";
import { ToolAccesses } from "./access.js";
import type { Tool } from "./types.js";

export const projectHandoffToolName = "ProjectHandoff";

const schema = z.object({
  project: z.string().trim().min(1).max(1_000),
  message: z.string().trim().min(1).max(8_000)
}).strict();
type ProjectHandoffArgs = z.infer<typeof schema>;

/** 只在个人助手主对话里提供：把项目里的活交给那个项目的对话。界面按返回的 projectId 显示入口。 */
export function createProjectHandoffTool(configDir?: string): Tool<ProjectHandoffArgs, unknown> {
  return {
    name: projectHandoffToolName,
    exposure: "model-only",
    description: "Hand work on one of the user's projects to that project's own conversation, which plans it, does it and reports there. The message arrives as if the user had typed it in the project. Returns once it has been delivered.",
    promptSnippet: "Hand project work to that project's conversation",
    promptGuidelines: ["One call per project, with everything the user asked for it in one message. Do not call it again to follow up on progress."],
    parameters: {
      type: "object", properties: {
        project: { type: "string", description: "The project's name as listed, or its path." },
        message: { type: "string", description: "What the user wants there, in their words and language, complete on its own: include the specifics and any detail from this conversation it depends on." }
      }, required: ["project", "message"], additionalProperties: false
    },
    schema,
    capability: "project.work", risk: "read",
    resolveExecution(args) {
      return {
        accesses: ToolAccesses.none(), approvalRule: projectHandoffToolName, retrySafety: "unsafe",
        display: { kind: "generic", summary: `交给 ${args.project}`, detail: args.message },
        execute: async (context) => await handOffToProject(args.project, args.message, { signal: context.signal, configDir })
      };
    }
  };
}
