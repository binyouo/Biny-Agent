import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { JSDOM } from "jsdom";

const css = ["desktop-v2", "biny", "chat", "inspector", "providers", "thread-brief"].map(name =>
  readFileSync(new URL(`../src/desktop/renderer/src/styles/${name}.css`, import.meta.url), "utf8")
).join("\n");

function checkStyles(check: (get: (selector: string) => CSSStyleDeclaration) => void): void {
  const dom = new JSDOM(`<style>${css}</style><div class="biny-chat-scroll">
    <div class="chat-activity-rail"><div class="chat-activity-thinking"><div class="markdown-body is-thinking" style="font-size: 16px">
      <p>第一段</p>\n<p>很长的思考段落</p><pre class="markdown-code-pre"><code>const value = 1;</code></pre>
    </div></div><div class="tool-details"><section class="tool-section">
      <div class="chat-command"><div class="tool-parameters"><div class="tool-code-block is-parameter"><pre>cd /tmp && python3 - &lt;&lt;'EOF'</pre></div></div><section class="command-result"><div class="command-result-summary"><h4 class="tool-section-label">结果</h4><span class="tool-execution-status" data-status="success">Success</span></div><div class="chat-command-result tool-code-block"><pre>long output</pre></div><div class="chat-command-status">仅显示末尾输出，可复制全文</div></section></div>
      <ul class="script-child-calls"><li class="script-child-call"><button type="button"><svg></svg><span class="script-child-name">Read</span><span class="script-child-duration">1.7s</span><span class="script-child-chevron"></span></button></li></ul>
    </section></div></div></div>`);
  try { check(selector => dom.window.getComputedStyle(dom.window.document.querySelector(selector)!)); }
  finally { dom.window.close(); }
}

test("思考正文自然换行，不保留 Markdown 节点间的空白行", () => {
  checkStyles(get => {
    assert.equal(get(".chat-activity-thinking").whiteSpace, "normal");
    assert.equal(get(".is-thinking").overflowWrap, "anywhere");
    assert.equal(get(".is-thinking").maxWidth, "100%");
    assert.ok(parseFloat(get(".is-thinking p").marginBottom) < 16, "段距小于测试设定的一行字号");
  });
});

test("长命令参数与输出区均限定高度并内部滚动", () => {
  checkStyles(get => {
    assert.equal(get(".tool-parameters pre").maxHeight, "460.8px", "60vh of the fixture's 768px viewport");
    assert.equal(get(".chat-command-result pre").maxHeight, "288px");
    assert.equal(get(".tool-parameters pre").overflow, "auto");
    assert.equal(get(".chat-command-result pre").overflow, "auto");
  });
});

test("命令日志自然折行且内部滚动，状态使用弱化文字色", () => {
  checkStyles(get => {
    assert.equal(get(".chat-command-result pre").whiteSpace, "pre-wrap");
    assert.equal(get(".chat-command-result pre").overflowWrap, "anywhere");
    assert.equal(get(".chat-command-status").color, "var(--biny-text-tertiary)");
  });
});

test("脚本子调用图标和耗时不收缩，工具名保持单行", () => {
  checkStyles(get => {
    assert.equal(get(".script-child-name").whiteSpace, "nowrap");
    assert.equal(get(".script-child-name").flexShrink, "0");
    assert.equal(get(".script-child-name").maxWidth, "45%");
    assert.equal(get(".script-child-name").textOverflow, "ellipsis");
    assert.equal(get(".script-child-duration").whiteSpace, "nowrap");
    assert.equal(get(".script-child-duration").flexShrink, "0");
    assert.equal(get(".script-child-call > button > svg").flexShrink, "0");
    assert.equal(get(".script-child-chevron").marginLeft, "auto");
  });
});

test("活动摘要箭头与详情同步显隐，不留透明过渡残影，也不保留旧行头样式", () => {
  const dom = new JSDOM(`<style>${css}</style><div class="biny-chat-scroll">
    <section class="chat-activity">
      <button id="closed" class="chat-activity-summary" type="button" aria-expanded="false">
        <span class="chat-activity-verb">用了 2 个工具</span>
        <span class="chat-activity-rest">运行 2</span>
        <span class="chat-activity-chevron"></span>
      </button>
      <button id="open" class="chat-activity-summary" type="button" aria-expanded="true">
        <span class="chat-activity-verb">用了 2 个工具</span>
        <span class="chat-activity-rest">运行 2</span>
        <span class="chat-activity-chevron"></span>
      </button>
      <button id="disabled" class="chat-activity-summary" type="button" aria-expanded="true" disabled>
        <span class="chat-activity-verb">等待你批准</span>
        <span class="chat-activity-chevron"></span>
      </button>
    </section>
  </div>`);
  try {
    const get = (selector: string) => dom.window.getComputedStyle(dom.window.document.querySelector(selector)!);
    assert.equal(get("#closed .chat-activity-rest").display, "none");
    assert.equal(get("#closed .chat-activity-chevron").display, "none");
    assert.equal(get("#open .chat-activity-chevron").display, "inline-flex");
    assert.equal(get("#disabled .chat-activity-chevron").display, "none");
    assert.doesNotMatch(get("#open .chat-activity-chevron").transition, /opacity/u);
    assert.doesNotMatch(css, /\.chat-row-(header|leading|meta|chevron)\b/u);
  } finally {
    dom.window.close();
  }
});
