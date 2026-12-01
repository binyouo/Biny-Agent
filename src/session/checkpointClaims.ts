import { createHash } from "node:crypto";
import { sessionContextCheckpointFields, type SessionContextCheckpointState, type SessionContextClaimEvidence } from "./metadata.js";

export function checkpointClaims(state: SessionContextCheckpointState, evidence: SessionContextClaimEvidence[] = []) {
  return sessionContextCheckpointFields.flatMap((field) => state[field].map((text, itemIndex) => {
    const references = evidence.find((claim) => claim.field === field && claim.itemIndex === itemIndex)?.references ?? [];
    const referenceKeys = references.map((reference) => JSON.stringify(Object.fromEntries(
      Object.entries(reference).filter(([, value]) => value !== undefined).sort(([left], [right]) => left.localeCompare(right))
    ))).sort();
    const sources = [...new Set(references.map((ref) => {
      if (ref.kind === "tool_result") return "tool_result";
      if (ref.kind === "tool_call") return "tool_call";
      if (ref.kind === "archive") return "archive";
      if (ref.kind === "checkpoint") return "inherited";
      return ref.role === "user" ? "user_stated" : ref.role === "assistant" ? "assistant_stated" : "unknown";
    }))];
    return {
      id: createHash("sha256").update(JSON.stringify([field, text, referenceKeys])).digest("hex"),
      field, text, sources, verification: "not_verified" as const, references
    };
  }));
}
