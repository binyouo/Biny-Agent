import { collectSessionChanges, type SessionFileChange } from "../sessionChanges.js";
import type { TimelineTool, TimelineTurn } from "../sessionTimeline.js";

export function createInspectorSessionProjector() {
  let previous: TimelineTurn[] = [];
  let changes: SessionFileChange[] = [];
  let tools: TimelineTool[] = [];
  let loadedSkills: string[] = [];

  return (turns: TimelineTurn[]) => {
    if (turns !== previous) {
      if (turns.length !== previous.length || turns.some((turn, index) => {
        const before = previous[index]!;
        return turn.id !== before.id || turn.tools !== before.tools;
      })) {
        changes = collectSessionChanges(turns);
        tools = turns.flatMap(turn => turn.tools);
      }
      if (turns.length !== previous.length || turns.some(({ skills }, index) => {
        const before = previous[index]!.skills;
        return skills !== before && (skills.length !== before.length || skills.some((skill, position) => skill !== before[position]));
      })) {
        loadedSkills = [...new Set(turns.flatMap(turn => turn.skills))];
      }
      previous = turns;
    }
    return { changes, tools, loadedSkills };
  };
}
