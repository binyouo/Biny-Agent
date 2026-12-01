/** 验证输入语义与按钮的可访问标记，不执行界面交互；视觉仍由用户验收。 */
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { isResumeInput } from "../src/desktop/renderer/src/components/composer/resumeInput.js";
import { SendOrStopButton } from "../src/desktop/renderer/src/components/composer/SendOrStopButton.js";
import { ComposerDraftState } from "../src/desktop/renderer/src/components/composer/composerDraft.js";

for (const input of ["", "  "]) {
  assert.equal(isResumeInput(input, 0), true, input);
  assert.equal(isResumeInput(input, 1), false, "附件不能被恢复入口吞掉");
}
for (const input of ["继续", "继续任务", "继续上次的任务", "继续。", "/continue", "继续优化这个文件", "先改其他任务", "/status"]) {
  assert.equal(isResumeInput(input, 0), false, `${input} 应作为原文消息发送给模型`);
}
const render = (options: Partial<Parameters<typeof SendOrStopButton>[0]>): string => renderToStaticMarkup(createElement(SendOrStopButton, {
  disabled: false, hasDraft: false, running: false, stopPending: false,
  onSend: () => { throw new Error("展示不能自动执行"); }, onStop: () => undefined,
  ...options
}));
const paused = render({ resume: true });
assert.match(paused, /aria-label="继续上次任务"/u);
assert.doesNotMatch(paused, /aria-label="发送消息"|aria-disabled="true"/u);
assert.equal((paused.match(/<button\b/gu) ?? []).length, 1);
assert.match(render({ resume: true, resumePending: true, disabled: true }), /aria-busy="true"/u);
assert.match(render({ resume: true, disabled: true, disabledReason: "先核对执行结果" }), /aria-disabled="true"/u);
const running = render({ running: true, hasDraft: true });
assert.match(running, /aria-label="暂停生成"/u);
assert.match(running, /aria-label="加入队列"/u);
assert.match(render({ disabled: true }), /aria-label="发送消息"/u);
const editingWhileRunning = render({ running: true, hasDraft: true, editing: true });
assert.match(editingWhileRunning, /aria-label="保存并重新生成"/u, "运行中提交编辑会替换原消息，不能标成排队");
assert.doesNotMatch(editingWhileRunning, /加入队列/u);
assert.match(render({ resume: false, hasDraft: true }), /aria-label="发送消息"/u);

// 空输入的继续按钮只承接用户暂停；失败、崩溃等中断的继续入口在对应回合下，输入框保持普通发送。
const imports = registerHooks({ load(url, context, next) {
  if (/\.(svg|png)$/u.test(url)) return { format: "module", source: 'export default "asset";', shortCircuit: true };
  return url.endsWith(".css") ? { format: "module", source: "export {};", shortCircuit: true } : next(url, context);
} });
Object.defineProperty(globalThis, "React", { configurable: true, value: React });
try {
  const { Composer } = await import("../src/desktop/renderer/src/components/Composer.js");
  const composer = (recovery?: { canContinue: boolean; message: string; paused: boolean }): string => {
    const noop = async (): Promise<void> => undefined;
    return renderToStaticMarkup(createElement(Composer, {
      project: { id: "project-a", name: "project-a", path: "/tmp/project-a", dirty: false, missing: false, pinned: false, addedAt: "", lastOpenedAt: "" },
      drafts: new Map([["project-a:session-a", new ComposerDraftState()]]), draftKey: "project-a:session-a",
      models: [], memoryState: "enabled", memoryToggleBusy: false, memoryToggleDisabled: false,
      running: false, runtimeBusy: false, queuedMessages: [], sessionWriterConflict: false, modelSetupRequired: false,
      focusToken: 0, capabilityDefaults: { tools: "auto", skills: "auto" }, skills: [], toolCatalog: [], recovery,
      onSend: noop, onMutateQueuedMessage: noop, onResume: noop, onSubmitEdit: noop, onCancelEdit: () => undefined,
      onSlashCommand: noop, onStop: noop, onToggleMemory: noop, onSwitchModel: noop,
      onSaveAttachment: async () => { throw new Error("unused"); }, onWarning: () => undefined, onSubmitError: () => undefined
    }));
  };
  assert.match(composer({ canContinue: true, message: "已暂停", paused: true }), /aria-label="继续上次任务"/u);
  for (const recovery of [undefined, { canContinue: true, message: "上次任务已中断", paused: false }, { canContinue: false, message: "无法安全恢复", paused: false }]) {
    const markup = composer(recovery);
    assert.doesNotMatch(markup, /继续上次任务/u, JSON.stringify(recovery));
    assert.match(markup, /aria-label="发送消息"/u);
  }
} finally {
  imports.deregister();
}
console.log("resume composer tests passed");
