import type { IconName } from "./components/Icon.js";

export function toolIcon(name: string, fallback: IconName = "wrench"): IconName {
  switch (name) {
    case "WebSearch": return "search";
    case "WebFetch": return "globe";
    case "Glob": return "folder-open";
    case "activity_search":
    case "activity_search_semantic":
    case "Grep": return "text-search";
    case "read_skill_resource":
    case "Read": return "file-text";
    case "Edit":
    case "apply_patch": return "file-pen";
    case "Write": return "file";
    case "exec":
    case "run_script":
    case "Bash": return "terminal";
    case "ProcessStatus": return "activity";
    case "KillShell": return "stop";
    case "Task": return "bot";
    case "skill_call":
    case "Skill": return "wand";
    case "WidgetRenderer": return "chart";
    case "TodoWrite": return "list-todo";
    case "ToolSearch": return "search";
    default: return name.startsWith("mcp_") ? "plug" : fallback;
  }
}
