---
name: programmatic-tools
description: Orchestrate many tool calls efficiently by writing code instead of calling tools one-by-one. Use when a task needs looping over items, filtering/aggregating large tool results, chaining dependent calls, or stopping early — e.g. "check all N files", "find which of these are X", "summarize results across many lookups".
allowed-tools:
  - run_script
  - Bash
always-inject: true
---

# Programmatic Tool Calling

When a task needs **3+ tool calls, a loop, filtering or aggregating large results, or chained/conditional calls**, prefer the `run_script` tool over calling tools one at a time. The script runs in its own Bun process; intermediate tool results stay there and only `console.log` output or the returned value reaches the model.

**Do NOT use `run_script` for a single tool call.** Calling one tool through a script saves no tokens and hides the call from the UI. Call that tool directly instead.

## Script API

Inside `run_script`:

- `await tools.ToolName(args)` calls an admitted tool and resolves to its data result (structured objects when the tool defines an output schema). For example, `Read` returns `{ path, content, startLine, endLine, hasMore, nextStartLine }`; read `.content` for the text.
- `await searchTools(query, { limit, namespace })` ranks available tools and returns an array of definitions (`name`, `description`, `namespace`, `parameters`, `outputSchema`). The default limit is 8 and the maximum is 20.
- `await describeTool(name)` returns one tool definition or `null`; `await describeNamespace(name)` returns namespace metadata with its tools or `null`.
- `await sh(command, { cwd, timeoutMs })` runs a shell command through `Bash` and returns stdout as a string. A non-zero exit throws an Error containing the exit code and output.
- `await fetch(url)` performs a bounded GET request and resolves to `{ ok, status, url, text(), json() }`. Use `sh` with `curl` for other methods under shell permissions.
- `setTimeout` / `clearTimeout` are available for short waits, for example while polling a background process: `await new Promise(done => setTimeout(done, 1000))`.

Plain JavaScript and TypeScript both work without setting `language`. Bun and Node APIs (`Bun`, `process`, `require`, `import`, `fs`) are not available; use `tools`, `sh`, and `fetch` instead.

`tools` is a Proxy and is not enumerable: call `tools.ToolName(...)` by name after discovering it, and never guess parameter names. Tools marked `invocation: "direct"` in discovery results (for example `Task`) cannot be invoked inside a script; call them directly so their progress remains observable. Do not use `tools.invoke`.

## Workflow

1. **Discover** unfamiliar tools with `searchTools` or `describeTool` and inspect the complete parameter schema before composing execution code.
2. **Compose** one script that loops, filters, aggregates, or chains the calls. Use `Promise.all` only for independent calls and keep concurrency modest; at most 8 nested calls are in flight and the rest queue.
3. **Output** only the final result: return a JSON-serializable value or `console.log` the selected data. Do not dump intermediate results.
4. **Verify** the `childCalls` list in the result and inspect the outcome before continuing.

## Example

```javascript
const { files } = await tools.Glob({ pattern: "src/**/*.ts" });
const pages = await Promise.all(files.map(path => tools.Read({ path, startLine: 1, lineCount: 40 })));
return pages.filter(page => page.content.includes("TODO")).map(page => page.path);
```

## Return values and errors

- `await` every tool call before returning. A script that leaves a call unawaited fails, even if the call finished.
- `sh()` returns a stdout string; `tools.*()` returns data, not a string. Do not call string methods on tool objects.
- Catch parameter-validation errors and safe built-in read failures when local recovery is possible. Uncaught errors fail the script. Permission, cancellation, deadline, uncertain-outcome, and other tool failures stop subsequent calls even when caught; never retry a whole script after partial failure without inspecting child outcomes first.
- All nested calls use normal permissions and remain individually audited. The script has no direct filesystem, process, module-import, or unrestricted network access.
- Supply a short `description` in the user's language. `timeout_ms` defaults to 120000 and can be at most 600000. Stdout is capped at 1 MiB; output over 16000 characters is archived for `Read`.
