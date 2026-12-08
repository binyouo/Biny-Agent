import type { DesktopRuntimeMutation } from "../../protocol.js";

const startsWork: Record<DesktopRuntimeMutation, boolean> = {
  "plan.start": true,
  "session.goal.set": true,
  "session.goal.pause": false,
  "session.goal.resume": true,
  "session.goal.clear": false,
  "task.create": true,
  "task.start": true,
  "task.run": true,
  "task.cancel": false,
  "task.message": true,
  "task.continue": true,
  "task.approve": true,
  "task.resume": true,
  "task.retry": true,
  "automation.create": true,
  "automation.update": true,
  "automation.pause": false,
  "automation.resume": true,
  "automation.run": true,
  "automation.delete": false,
  "graph.pause": false,
  "graph.resume": true,
  "graph.cancel": false,
  "capability.register": false,
  "capability.replace": false,
  "capability.admit": false,
  "capability.reject": false,
  "capability.release": false,
  "capability.invoke": true,
  "capability.accept": true,
  "capability.start": true,
  "capability.result": true,
  "capability.chunk": true,
  "capability.fail": false,
  "capability.cancel": false,
  "worktree.merge": false,
  "worktree.remove": false
};

export function runtimeMutationStartsWork(operation: DesktopRuntimeMutation): boolean {
  return startsWork[operation];
}
