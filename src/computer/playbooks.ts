import { readFileSync } from "node:fs";
import path from "node:path";
import { builtinSkillRoot } from "../extensions/builtinSkills.js";

const applications: Record<string, string> = {
  "com.apple.Music": "AppleMusic", "com.spotify.client": "Spotify",
  "com.netease.163music": "NetEaseMusic", "notion.id": "Notion",
  "com.apple.iWork.Numbers": "Numbers", "com.apple.clock": "Clock",
  "com.apple.ScreenContinuity": "IPhoneMirroring"
};
export function applicationPlaybook(bundle: unknown): string {
  const name = typeof bundle === "string" ? applications[bundle] : undefined;
  if (!name) return "";
  try { return readFileSync(path.join(builtinSkillRoot(), "computer-use", "playbooks", `${name}.md`), "utf8"); }
  catch { return ""; }
}
