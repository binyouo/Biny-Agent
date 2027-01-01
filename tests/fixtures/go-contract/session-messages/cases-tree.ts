// session-messages 样例的输入，第二部分：消息树、当前分支和分页（README 第六节第 2、3 步）。
import type { MessagesCaseInput } from "../../../helpers/sessionMessagesCases.js";
import { agent, audit, call, error, flat, interrupted, numbered, of, part, reply, result, select, user, type Event } from "./events.js";

/** 一个问题，两个版本的回答，各在自己的运行里。 */
const question = user("q", "u1", undefined, "u1");
const first = agent(["first"], "m1", "u1", "answer");
const second = agent(["second"], "m2", "u1", "answer");
const deep = [user("q", "a"), agent(["1"], "b", "a", "s1"), user("x", "c", "b", "s2"), agent(["2"], "d", "c", "s3"), agent(["other"], "e", "a", "s1"), user("y", "f", "e", "s2")];
const paged = (params: Record<string, unknown>): MessagesCaseInput => ({ ...of(...["0", "1", "2", "3", "4"].map(content => user(content))), params });

export const treeCases: Record<string, MessagesCaseInput> = {
  "tree-no-ids-keeps-everything": of(user("a"), agent(["b"]), select("s", "gone"), user("c")),
  "tree-empty-id-is-not-a-node": of(user("a", ""), flat("b")),
  "tree-empty-id-is-dropped-beside-nodes": of(user("a", ""), user("b", "u1"), user("no id")),
  "tree-last-node-is-the-leaf": of(question, first, second),
  "tree-flat-message-is-not-a-node": of(question, first, flat("copy", { messageId: "z", parentMessageId: "u1" })),
  "tree-audit-user-is-not-a-node": of(question, first, { ...user("queued", "u9"), ...audit }),
  "tree-select-first": of(question, first, second, select("answer", "m1")),
  "tree-select-last-wins": of(question, first, second, select("answer", "m1"), select("answer", "m2")),
  "tree-select-before-messages": of(select("answer", "m1"), question, first, second),
  "tree-select-missing-id": of(question, first, second, select("answer", "gone")),
  "tree-select-missing-id-own-slot": of(question, first, second, select("gone", "gone"), select("answer", "m1")),
  "tree-select-other-slot": of(question, first, second, select("elsewhere", "m1")),
  "tree-select-other-slot-conflict": of(question, first, second, select("elsewhere", "m1"), select("answer", "m2")),
  "tree-select-same-message-twice": of(question, first, second, select("elsewhere", "m1"), select("answer", "m1")),
  "tree-select-continues-below": of(...deep, select("s1", "b")),
  "tree-select-conflict-latest-wins": of(...deep, select("s3", "d"), select("s1", "e")),
  "tree-select-conflict-keeps-ancestor": of(...deep, select("s1", "b"), select("s2", "f"), select("s3", "d")),
  "tree-select-descendant-after-ancestor": of(...deep, select("s3", "d"), select("s1", "b")),
  "tree-select-reselected-slot-moves-last": of(...deep, select("s1", "b"), select("s2", "f"), select("s1", "b")),
  "tree-slot-defaults-to-id": of(user("a", "a"), user("b", "b"), select("a", "a")),
  "tree-empty-slot-is-a-slot": of(user("a", "a", undefined, ""), user("b", "b", undefined, ""), select("", "a")),
  "tree-missing-parent": of(user("a", "a"), user("b", "b", "gone"), user("c", "c", "b")),
  "tree-empty-parent": of(user("a", "a"), user("b", "b", "")),
  "tree-duplicate-id": of(user("a", "a"), user("b", "b", "a"), user("again", "a", "gone"), user("c", "c", "b")),
  "tree-duplicate-id-with-selection": of(user("a", "a"), user("b", "b", "a"), user("again", "a", "gone", "x"), user("c", "c"), select("b", "b"), select("c", "c")),
  "tree-own-parent": of(user("a", "a", "a"), user("b", "b", "a")),
  "tree-cycle": of(user("out", "o"), user("a", "a", "c"), user("b", "b", "a"), user("c", "c", "b")),
  "tree-cycle-with-selection": of(user("a", "a", "c"), user("b", "b", "a"), user("c", "c", "b"), user("d", "d", "b"), user("e", "e"), select("a", "a"), select("c", "c")),
  "tree-cycle-disables-conflict-resolution": of(user("a", "a", "b"), user("b", "b", "a"), user("c", "c"), user("d", "d"), user("e", "e"), select("c", "c"), select("d", "d")),
  "tree-runs-follow-the-branch": of(
    ...numbered([question], 1, "r1"), ...numbered([agent([part("1")], "m1", "u1", "answer"), call("1"), result("1"), flat("one")], 2, "r1"),
    ...numbered([agent([part("2")], "m2", "u1", "answer"), call("2"), result("2"), flat("two"), interrupted()], 6, "r2"), select("answer", "m2")
  ),
  "tree-inactive-run-is-dropped": of(
    ...numbered([user("a", "u1", undefined, "s"), call("1"), result("1"), flat("one"), interrupted()], 1, "r1"), ...numbered([user("b", "u2", undefined, "s"), call("2"), result("2"), flat("two")], 6, "r2")
  ),
  "tree-event-without-run-is-kept": of(...numbered([user("a", "u1")], 1, "r1"), flat("kept"), ...numbered([user("b", "u2")], 2, "r2")),
  "tree-no-active-run-keeps-every-run": of(user("a", "u1"), ...numbered([flat("kept")], 1, "r1"), user("b", "u2")),
  "tree-flat-copy-of-inactive-message": of(question, flat("copy", { messageId: "m1" }), first, second, flat("own id", { messageId: "z" })),

  "page-empty-session": of(error),
  "page-first": paged({ limit: 1 }),
  "page-middle": paged({ offset: 1, limit: 3 }),
  "page-to-the-end": paged({ offset: 3, limit: 2 }),
  "page-past-the-end": paged({ offset: 4, limit: 10 }),
  "page-offset-is-total": paged({ offset: 5 }),
  "page-offset-after-total": paged({ offset: 9007199254740991, limit: 1 }),
  "page-from-end": paged({ limit: 2, fromEnd: true }),
  "page-from-end-ignores-offset": paged({ offset: 4, limit: 3, fromEnd: true }),
  "page-from-end-longer-than-session": paged({ limit: 200, fromEnd: true }),
  "page-from-end-empty-session": { ...of(error), params: { fromEnd: true } },
  "page-counts-only-the-branch": { ...of(question, first, second), params: { offset: 1, limit: 1 } },
  "page-canonical-tool-step": { ...of(question, agent(["t", part("1")], "m1", "u1"), reply("1", "m2", "m1"), agent(["done"], "m3", "m2")), params: { offset: 1, limit: 2 } }
};
export const ordinary: Event[] = [user("hi"), call("1"), result("1"), flat("answer")];
