import { z } from "zod";
import { projectWorkModes, type ProjectWork, type ProjectWorkService } from "../runtime/projectWork.js";
import { ToolAccesses } from "./access.js";
import type { Tool } from "./types.js";

export const projectWorkToolName = "ProjectWork";
export type ProjectWorkActions = Pick<ProjectWorkService, "dispatch" | "relayMessage" | "stopWork" | "accept" | "merge" | "list">;

const actions = ["start", "message", "stop", "accept", "merge", "list"] as const;
const schema = z.object({
  action: z.enum(actions),
  workId: z.string().trim().min(1).optional(),
  title: z.string().trim().min(1).max(100).optional(),
  task: z.string().trim().min(1).max(8_000).optional(),
  message: z.string().trim().min(1).max(8_000).optional(),
  mode: z.enum(projectWorkModes).optional(),
  files: z.array(z.string().trim().min(1)).max(20).optional(),
  then: z.string().trim().max(1_900).optional()
}).strict().superRefine((value, context) => {
  const need = value.action === "list" ? [] : value.action === "start" ? ["title", "task"] as const
    : value.action === "message" ? ["workId", "message"] as const : ["workId"] as const;
  for (const key of need) if (value[key] === undefined) context.addIssue({ code: "custom", path: [key], message: `${key} is required for ${value.action}.` });
});
type ProjectWorkArgs = z.infer<typeof schema>;

const actionText: Record<typeof actions[number], string> = { start: "安排", message: "转告", stop: "停下", accept: "收下", merge: "合并", list: "查看项目里的事" };

/** 只在项目对话里提供：把你说的事派给各自的会话，或转给已有的那件。界面按返回的 workId 显示卡片。 */
export function createProjectWorkTool(service: () => ProjectWorkActions): Tool<ProjectWorkArgs, unknown> {
  return {
    name: projectWorkToolName,
    exposure: "model-only",
    description: "Hand work in this project to its own conversation and route follow-ups to it. start creates one piece of work (title, task, mode); message sends more instructions to an existing one, also when it is finished, failed or interrupted; stop, accept and merge settle it; list shows all of them. Returns immediately: the user follows progress and results on the card.",
    promptSnippet: "Dispatch project work and route follow-ups to it",
    promptGuidelines: [
      "Use one start per independent piece of work. Do not wait for it or poll it.",
      "Merge only when the user asks for it."
    ],
    parameters: {
      type: "object", properties: {
        action: { type: "string", enum: [...actions], description: "What to do." },
        workId: { type: "string", description: "The existing work. Required except for start and list." },
        title: { type: "string", description: "start: a short title in the user's language, a few words, starting with a verb." },
        task: { type: "string", description: "start: the self-contained job: what to do, the user's specifics and constraints, what done looks like, and useful findings." },
        message: { type: "string", description: "message: what the user added or changed, in full." },
        mode: { type: "string", enum: [...projectWorkModes], description: "start: isolated (default) changes files in its own worktree and branch; read only looks and checks; in_place changes the user's own checkout directly." },
        files: { type: "array", items: { type: "string" }, description: "start and message: paths of files the user sent in this conversation to hand over. Leave out to send the files of the message you are answering; [] sends none." },
        then: { type: "string", description: "start and message: what the user wants done after this work is finished. You are called again with its result to do it. Leave out when nothing follows; an empty string on message removes it." }
      }, required: ["action"], additionalProperties: false
    },
    schema,
    capability: "project.work", risk: "read",
    resolveExecution(args) {
      return {
        accesses: ToolAccesses.none(), approvalRule: `${projectWorkToolName}:${args.action}`, retrySafety: args.action === "list" ? undefined : "unsafe",
        display: { kind: "generic", summary: actionText[args.action], detail: args.title ?? args.message ?? args.workId },
        async execute(context) {
          const work = service();
          const workId = args.workId ?? "";
          switch (args.action) {
            case "start": {
              if (!context.sessionId) throw new Error("ProjectWork needs the project conversation.");
              return summary(await work.dispatch({ title: args.title!, task: args.task!, mode: args.mode ?? "isolated", parentSessionId: context.sessionId, runId: context.runId, files: args.files, then: args.then }));
            }
            case "message": return summary(await work.relayMessage(workId, { message: args.message!, sessionId: context.sessionId, runId: context.runId, files: args.files, then: args.then }));
            case "stop": return summary(await work.stopWork(workId));
            case "accept": return summary(await work.accept(workId));
            case "merge": return summary(await work.merge(workId));
            case "list": return { work: (await work.list()).slice(0, 60).map(summary) };
          }
        }
      };
    }
  };
}

function summary({ workId, title, status, mode, branch, reason, result, updatedAt, then, requests }: ProjectWork) {
  return { workId, title, status, mode, branch, then, files: requests.at(-1)?.files, reason, result: result?.slice(0, 1_500), updatedAt };
}
