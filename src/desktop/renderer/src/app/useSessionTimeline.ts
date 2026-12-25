import { useRef } from "react";
import type { DesktopSessionDocument } from "../../../protocol.js";
import { createSessionTimelineProjector, type SessionTimelineProjector, type TimelineTurn } from "../sessionTimeline.js";

const EMPTY_TURNS: TimelineTurn[] = [];

export function useSessionTimeline(document: DesktopSessionDocument | undefined, queued?: readonly string[]): TimelineTurn[] {
  const projectorRef = useRef<SessionTimelineProjector | undefined>(undefined);
  const projector = (projectorRef.current ??= createSessionTimelineProjector());
  if (!document) return EMPTY_TURNS;
  return projector.update({
    sessionId: document.session.id,
    events: document.events,
    liveEvents: document.liveEvents,
    queued
  });
}
