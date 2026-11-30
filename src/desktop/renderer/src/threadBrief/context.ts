import { createContext, useContext } from "react";
import type { DesktopThreadBriefRequest, DesktopThreadBriefSnapshot } from "../../../threadBriefProtocol.js";
export interface ThreadBriefContextValue {
  snapshot?: DesktopThreadBriefSnapshot;
  error?: string;
  request(input: DesktopThreadBriefRequest): Promise<DesktopThreadBriefSnapshot>;
}
export const ThreadBriefContext = createContext<ThreadBriefContextValue | undefined>(undefined);
export const useThreadBrief = (): ThreadBriefContextValue | undefined => useContext(ThreadBriefContext);
