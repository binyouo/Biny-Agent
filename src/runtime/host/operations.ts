import type { OperationLane } from "./types.js";
import { sessionIdFromFile } from "../../session/store.js";
import { runtimeCommandOperation } from "../commands.js";

const queryCommands = new Set(["/status", "/usage", "/tasks", "/capabilities", "/skills", "/plugins"]);

export const memoryQueryActions = new Set(["overview", "list", "get", "search", "archive-list", "archive-chains", "sleep-status", "sleep-runs", "sleep-preview"]);

export function commandWritesSession(input: string): boolean {
  const [command, action] = input.trim().replace(/^\/+/, "/").split(/\s+/u);
  if (command === "/inspect" || command === "/compact") return true;
  return command === "/soul"
    && (action === "set" || action === "append-trait" || action === "reset" || action === "delete");
}

export class OperationCompletion<T> {
  readonly completion: Promise<T>;

  constructor(completion: Promise<T>) {
    this.completion = completion;
    void completion.catch(() => undefined);
  }
}

export class OperationDispatcher {
  private readonly tails: Record<Exclude<OperationLane, "query">, Promise<void>> = {
    mutation: Promise.resolve(),
    admission: Promise.resolve(),
    control: Promise.resolve(),
    run: Promise.resolve()
  };
  private readonly runTails = new Map<string, Promise<void>>();

  hasPendingSession(sessionId: string): boolean {
    return this.runTails.has(sessionId);
  }

  dispatch<T>(lane: OperationLane, work: () => Promise<T | OperationCompletion<T>>, key?: string): Promise<T> {
    const complete = (result: T | OperationCompletion<T>): T | Promise<T> => result instanceof OperationCompletion ? result.completion : result;
    if (lane === "query") return Promise.resolve().then(work).then(complete);
    if (lane !== "run" || key === undefined) {
      const result = this.tails[lane].then(work, work);
      this.tails[lane] = result.then(() => undefined, () => undefined);
      return result.then(complete);
    }
    const previous = this.runTails.get(key) ?? Promise.resolve();
    const result = previous.then(work, work);
    const tail = result.then(() => undefined, () => undefined);
    this.runTails.set(key, tail);
    void tail.then(() => {
      if (this.runTails.get(key) === tail) this.runTails.delete(key);
    });
    return result.then(complete);
  }
}

export function operationLaneKey(operation: string, payload: Record<string, unknown>, primarySessionId = "primary"): string | undefined {
  if (operationLane(operation, payload) !== "run") return undefined;
  const session = typeof payload.sessionId === "string" && payload.sessionId.trim()
    ? payload.sessionId
    : typeof payload.session === "string" && payload.session.trim()
      ? sessionIdFromFile(payload.session)
      : undefined;
  return session !== undefined
    ? session
    : primarySessionId;
}

export function operationLane(operation: string, payload: Record<string, unknown> = {}): OperationLane {
  if (operation === "session.command") {
    if (payload.command === "TodoShow") return "query";
    if (payload.command === "GoalGet" || payload.command === "PlanStatus") return "run";
  }
  if (operation === "command" && typeof payload.input === "string") {
    const commandOperation = runtimeCommandOperation(payload.input);
    if (commandOperation?.startsWith("session.goal.") || commandOperation?.startsWith("goal.")) {
      return operationLane(commandOperation, payload);
    }
    if (commandOperation === "graph.inspect" || commandOperation === "graph.events") return "query";
    if (commandWritesSession(payload.input)) return "run";
    const [command = "", action] = payload.input.trim().replace(/^\/+/, "/").split(/\s+/u);
    if (queryCommands.has(command)
      || command === "/automation" && (action === undefined || action.toLowerCase() === "list")
      || command === "/mcp" && action?.toLowerCase() !== "reconnect"
      || command === "/memories" && action === undefined
      || command === "/soul" && (action === undefined || ["show", "edit"].includes(action.toLowerCase()))
      || command === "/memory" && (action === undefined || ["list", "show", "search", "archived"].includes(action.toLowerCase()))
      || command === "/undo" && action === "list") return "query";
  }
  if (operation === "memory" && memoryQueryActions.has(String(payload.action))) return "query";
  if (
    operation === "session.ensure"
    || operation === "session.close"
    || operation === "session.claim"
    || operation === "session.release"
    || operation === "runtime.restart"
    || operation === "runtime.start-draft"
    || operation === "runtime.rotate-primary"
    || operation === "agent.permission-mode"
    || operation === "agent.permission-command"
    || operation === "resume"
    || operation === "worktree.merge"
    || operation === "worktree.remove"
    || operation === "cancel"
    || operation === "permission"
    || operation === "run.cancel"
    || operation === "run.permission"
    || operation === "input.answer"
    || operation === "start-interrupted"
    || operation === "run.submit"
    || operation === "run.execute"
    || operation === "run.continue"
    || operation === "queue"
    || operation === "run.queue"
    || operation === "run.queue.mutate"
    || operation === "message.version"
    || operation === "compact"
    || operation === "plan.start"
    || operation === "session.goal.set"
    || operation === "session.goal.resume"
    || operation === "session.goal.pause"
    || operation === "session.goal.clear"
  ) return "run";
  if (operation === "task.continue" || operation === "task.start" || operation === "task.run" || operation === "task.retry" || operation === "task.approve") return "admission";
  if (operation === "personal.run.start" || operation === "personal.inbound") return "admission";
  if (operation === "personal.run.list") return "query";
  // 这些请求要连别的项目的 Host、等会话建好，各自在自己的模块里排队，不占准入和控制通道。
  if (operation.startsWith("personal.project.") || operation.startsWith("project.task.")) return "query";
  if (operation === "personal.run.message" || operation === "personal.run.stop" || operation === "message.react") return "control";
  if (operation === "diary.refresh" || operation === "reflection.run" || operation === "heartbeat.run") return "admission";
  if (
    operation === "snapshot"
    || operation === "privacy.overview"
    || operation === "privacy.detail"
    || operation === "input.list"
    || operation === "session.goal.get"
    || operation === "plan.list"
    || operation === "session.list"
    || operation === "worktree.list"
    || operation === "worktree.status"
    || operation === "subscribe"
    || operation === "wait-idle"
    || operation === "agent.context"
    || operation === "agent.usage"
    || operation === "agent.models"
    || operation === "agent.sessions"
    || operation === "personalization.get"
    || operation === "memory.embedding.status"
    || operation === "skills.list"
    || operation === "tools.list"
    || operation === "mcp.status"
    || operation === "mcp.details"
    || operation === "run.inspect"
    || operation === "run.list"
    || operation === "runtime.events"
    || operation === "task.get"
    || operation === "task.list"
    || operation === "task.events"
    || operation === "task.wait"
    || operation === "task.inspect"
    || operation === "process.list"
    || operation === "process.output"
    || operation === "heartbeat.status"
    || operation === "automation.list"
    || operation === "automation.pending"
    || operation === "graph.inspect"
    || operation === "graph.events"
    || operation === "graph.list"
    || operation === "capability.list"
    || operation === "capability.get"
    || operation === "host.info"
    || operation === "owner-notification.send"
  ) return "query";
  if (operation === "client.keep-alive" || operation === "task.message" || operation === "task.cancel" || operation === "process.stop" || operation === "memory.sleep.cancel" || operation === "memory.embedding.cancel-download" || operation === "memory.embedding.cancel-rebuild"
    || operation === "owner-notification.subscribe" || operation === "owner-notification.unsubscribe" || operation === "owner-notification.ack") return "control";
  if (operation === "capability.cancel" || operation === "capability.fail" || operation === "capability.release" || operation === "capability.reject") return "control";
  if (operation === "graph.pause" || operation === "graph.cancel") return "control";
  if (operation === "capability.register" || operation === "capability.replace" || operation === "capability.invoke" || operation === "capability.accept" || operation === "capability.start" || operation === "capability.result" || operation === "capability.chunk" || operation === "capability.admit" || operation === "graph.resume") return "admission";
  return "mutation";
}
