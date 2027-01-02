import { createHash } from "node:crypto";
import { createInspectorSessionProjector } from "../../presentation/inspectorSessionProjection.js";
import type { SessionFileChange } from "../../presentation/sessionChanges.js";
import type { TimelineTurn } from "../../presentation/sessionTimeline.js";

// 只推送文件摘要。长差异在展开后分段读，旧版本永远不能拼接到新版本上。
export function createChangeReader() {
  const project = createInspectorSessionProjector();
  let previous: SessionFileChange[] | undefined;
  let summaries: (Omit<SessionFileChange, "diff"> & { revision: string })[] = [];
  return (turns: TimelineTurn[]) => {
    const { changes } = project(turns);
    if (changes !== previous) {
      previous = changes;
      summaries = changes.map(({ diff, ...summary }) => ({
        ...summary, revision: createHash("sha256").update(diff).digest("hex")
      }));
    }
    const snapshot = summaries;
    return {
      summaries: snapshot,
      read(path: string, revision: string, offset: number) {
        const i = snapshot.findIndex(item => item.path === path && item.revision === revision);
        const diff = changes[i]?.diff;
        if (diff === undefined || offset > diff.length) throw new Error("变更记录已更新，请重新展开文件。");
        let end = Math.min(offset + 256 * 1024, diff.length);
        if (end < diff.length && /[\uD800-\uDBFF]/u.test(diff.charAt(end - 1))) end--;
        return { text: diff.slice(offset, end), next: end < diff.length ? end : undefined };
      }
    };
  };
}
