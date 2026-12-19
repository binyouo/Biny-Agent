/** 跨项目任务的 Host 请求：在这里把外来的载荷校验成业务输入。 */
import { z } from "zod";
import type { PersonalProjects } from "../personalProjects.js";
import type { ProjectTaskService } from "../projectTaskService.js";

const text = z.string().trim().min(1);
const callerSchema = z.object({ sessionId: text, scope: text.optional() });
const originSchema = {
  projectId: text, projectName: text, parentSessionId: text, requestKey: text.max(80),
  replyTo: z.object({ messageId: text, text: z.string() }).strict().optional()
};
const createSchema = z.object({ ...originSchema, title: text, task: text, workspace: z.enum(["worktree", "shared"]).optional() }).strict();
const messageSchema = z.object({ ...originSchema, sessionId: text, message: text, queue: z.boolean().optional(), workspace: z.literal("shared").optional() }).strict();

export async function executePersonalProjectOperation(projects: PersonalProjects, operation: string, payload: Record<string, unknown>): Promise<unknown> {
  const { input } = payload;
  switch (operation) {
    case "personal.project.sessions": {
      const { project, query, limit } = z.object({ project: text, query: z.string().optional(), limit: z.number().int().min(1).max(100).optional() }).strict().parse(input);
      return await projects.sessions(project, { query, limit });
    }
    case "personal.project.status":
      return await projects.status(z.object({ sessionId: text.optional() }).strict().parse(input).sessionId);
    case "personal.project.start":
      return await projects.create(callerSchema.parse(payload), z.object({ project: text, title: text, task: text, workspace: z.enum(["worktree", "shared"]).optional() }).strict().parse(input));
    case "personal.project.send":
      return await projects.message(callerSchema.parse(payload), z.object({ sessionId: text, message: text, queue: z.boolean().optional(), workspace: z.literal("shared").optional() }).strict().parse(input));
    case "personal.project.stop":
      return await projects.cancel(callerSchema.parse(payload), z.object({ sessionId: text }).strict().parse(input).sessionId);
    default:
      throw new Error(`Unknown project operation: ${operation}`);
  }
}

export async function executeProjectTaskOperation(tasks: ProjectTaskService, operation: string, payload: Record<string, unknown>): Promise<unknown> {
  if (operation === "project.task.create") return await tasks.create(createSchema.parse(payload.input));
  if (operation === "project.task.message") return await tasks.message(messageSchema.parse(payload.input));
  const { targetSessionId, parentSessionId } = z.object({ targetSessionId: text, parentSessionId: text }).parse(payload);
  return await tasks.cancel(targetSessionId, parentSessionId);
}
