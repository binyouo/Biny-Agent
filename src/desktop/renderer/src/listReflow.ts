/**
 * 列表重排的位移补间（FLIP）。
 *
 * 会改变列表结构的操作（删除、置顶、排序、拖拽落位）在提交前调用 `arm()`，记下容器内每个
 * `[data-reflow-key]` 元素此刻的可见位置；之后第一次真正改变了这些位置的提交里，元素已经处于
 * 最终布局，只用 transform 从旧位置补回去。新出现且带 `data-reflow-source` 的元素从来源元素的
 * 旧位置移入；其余新元素在位移过半后淡入。数据迟迟不变（操作失败）时快照在 1.5 秒后作废。
 */
import { useLayoutEffect, useRef, type RefObject } from "react";

export interface ReflowPoint { x: number; y: number }
export type ReflowMove =
  | { key: string; kind: "move" | "fly"; dx: number; dy: number }
  | { key: string; kind: "enter" };

/** 对比前后位置：位置变化的元素平移，新元素按来源移入或淡入；消失的元素不在这里处理。 */
export function planReflow(
  before: ReadonlyMap<string, ReflowPoint>,
  after: ReadonlyMap<string, ReflowPoint>,
  sources: ReadonlyMap<string, string>
): ReflowMove[] {
  const moves: ReflowMove[] = [];
  for (const [key, point] of after) {
    const previous = before.get(key);
    if (previous) {
      const dx = previous.x - point.x;
      const dy = previous.y - point.y;
      if (Math.abs(dx) >= 0.5 || Math.abs(dy) >= 0.5) moves.push({ key, kind: "move", dx, dy });
      continue;
    }
    const source = sources.get(key);
    const origin = source === undefined ? undefined : before.get(source);
    moves.push(origin ? { key, kind: "fly", dx: origin.x - point.x, dy: origin.y - point.y } : { key, kind: "enter" });
  }
  return moves;
}

const ANIMATION_ID = "list-reflow";
const ARM_TTL_MS = 1500;

/** 位置按容器内容坐标记录，期间的滚动不会被当成位移。 */
function measure(container: HTMLElement): { points: Map<string, ReflowPoint>; elements: Map<string, HTMLElement> } {
  const box = container.getBoundingClientRect();
  const points = new Map<string, ReflowPoint>();
  const elements = new Map<string, HTMLElement>();
  for (const element of container.querySelectorAll<HTMLElement>("[data-reflow-key]")) {
    const key = element.dataset.reflowKey!;
    if (elements.has(key)) continue;
    const rect = element.getBoundingClientRect();
    if (!rect.width && !rect.height) continue;
    elements.set(key, element);
    points.set(key, { x: rect.left - box.left + container.scrollLeft, y: rect.top - box.top + container.scrollTop });
  }
  return { points, elements };
}

export function useListReflow(container: RefObject<HTMLElement | null>): { arm(): void } {
  const pending = useRef<{ points: Map<string, ReflowPoint>; expires: number } | undefined>(undefined);

  const arm = (): void => {
    const element = container.current;
    if (element) pending.current = { points: measure(element).points, expires: performance.now() + ARM_TTL_MS };
  };

  // 不设依赖：只在 armed 时测量，未 armed 的提交只读一次 ref。
  useLayoutEffect(() => {
    const armed = pending.current;
    const root = container.current;
    if (!armed || !root) return;
    if (performance.now() > armed.expires) { pending.current = undefined; return; }
    // 上一轮补间还在跑的元素先回到真实位置再测量；起点已经在 arm() 时按当前帧记下。
    for (const element of root.querySelectorAll<HTMLElement>("[data-reflow-key]")) {
      for (const animation of element.getAnimations?.() ?? []) if (animation.id === ANIMATION_ID) animation.cancel();
    }
    const { points, elements } = measure(root);
    const sources = new Map<string, string>();
    for (const [key, element] of elements) if (element.dataset.reflowSource) sources.set(key, element.dataset.reflowSource);
    const moves = planReflow(armed.points, points, sources);
    // 这次提交没有改动布局（例如只关闭了菜单），继续等数据到达。
    if (!moves.some((move) => move.kind !== "enter")) return;
    pending.current = undefined;

    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const top = root.scrollTop - root.clientHeight;
    const bottom = root.scrollTop + root.clientHeight * 2;
    for (const move of moves) {
      const element = elements.get(move.key);
      const point = points.get(move.key);
      if (!element || !point || typeof element.animate !== "function") continue;
      // 只补间可视范围附近的元素，长列表下不为看不见的行创建动画。
      const from = move.kind === "enter" ? point.y : point.y + move.dy;
      if (Math.max(from, point.y) < top || Math.min(from, point.y) > bottom) continue;
      if (move.kind === "enter" || (reduced && move.kind === "fly")) {
        element.animate([{ opacity: 0 }, { opacity: 1 }], reduced
          ? { duration: 150, easing: "ease-out", id: ANIMATION_ID }
          : { delay: 120, duration: 140, easing: "ease-out", fill: "backwards", id: ANIMATION_ID });
        continue;
      }
      if (reduced) continue;
      const offset = `translate(${move.dx}px, ${move.dy}px)`;
      // 移入的元素跨过其它行，移动期间抬高层级，落位后随动画结束恢复。
      element.animate(move.kind === "fly"
        ? [{ transform: offset, position: "relative", zIndex: 2 }, { transform: "none", position: "relative", zIndex: 2 }]
        : [{ transform: offset }, { transform: "none" }],
      { duration: move.kind === "fly" ? 300 : 240, easing: "ease-in-out", id: ANIMATION_ID });
    }
  });

  return { arm };
}
