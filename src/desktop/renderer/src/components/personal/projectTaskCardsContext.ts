import { createContext } from "react";
import type { PersonalOverviewRun } from "../../../../../runtime/personalOverview.js";

export interface ProjectTaskCardsValue {
  tasks: readonly PersonalOverviewRun[];
  onOpenSession(projectId: string, sessionId: string): void;
}

/** 只有主对话提供；别的会话里没有卡片。 */
export const ProjectTaskCardsContext = createContext<ProjectTaskCardsValue | undefined>(undefined);
