import { testModel } from './helpers/model.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { ToolExecutionCoordinator } from '../src/agent/toolExecutionCoordinator.js';
import { vercelAgentLoopContinue } from '../src/agent/core/vercelAgentLoop.js';
import { SessionRecorder } from '../src/session/recorder.js';
import { ensureAgentDirs } from '../src/session/store.js';
import { readStoredSessionEvents } from '../src/session/events.js';
import { forkSession } from '../src/session/fork.js';
import { replaySessionEvents } from '../src/session/replay.js';
import { ToolAccesses } from '../src/tools/access.js';
import { ToolRegistry } from '../src/tools/registry.js';
import type { RunCommandToolResult } from '../src/tools/shell/runCommand.js';
import { PermissionManager } from '../src/permission/PermissionManager.js';
import { defaultConfig } from '../src/config/schema.js';
import { DesktopStateStore } from '../src/desktop/electron/main/DesktopStateStore.js';
import { DesktopUserDataStore } from '../src/desktop/electron/main/DesktopUserDataStore.js';
import { DesktopProjectService } from '../src/desktop/electron/main/DesktopProjectService.js';

async function createRtkIdentityFixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'biny-inert-rtk-identity-'));
  const prior = process.env.BINY_AGENT_DIR;
  process.env.BINY_AGENT_DIR = path.join(root, 'state');
  const recorders: SessionRecorder[] = [];
  let closed = false;
  const close = async () => {
    if (closed) return; closed = true;
    const settlements = await Promise.allSettled(recorders.map(rec => rec.close()));
    try { await rm(root,{recursive:true,force:true}); }
    finally { if(prior === undefined) delete process.env.BINY_AGENT_DIR; else process.env.BINY_AGENT_DIR = prior; }
    const failures = settlements.filter((item): item is PromiseRejectedResult => item.status === 'rejected');
    if(failures.length) throw new AggregateError(failures.map(item=>item.reason),'Fixture recorder cleanup failed');
  };
  try {
    const projectRoot = path.join(root, 'project');
    await mkdir(projectRoot); await ensureAgentDirs(projectRoot);
    const config = structuredClone(defaultConfig);
    const calls: string[] = [];
    const registry = new ToolRegistry();
    registry.registerBuiltinTool({
      name:'Bash', description:'Inert system-tool boundary fixture; no command execution',risk:'execute',
      parameters:{type:'object',properties:{command:{type:'string'}},required:['command'],additionalProperties:false},
      schema:z.object({command:z.string()}),
      resolveExecution: (args:{command:string}) => ({
        accesses:ToolAccesses.none(), approvalRule:`Bash(${args.command})`, retrySafety:'safe',
        async execute(): Promise<RunCommandToolResult> {
          assert.ok(['git status','git diff'].includes(args.command));
          calls.push(args.command);
          const original = args.command === 'git status';
          const stdout = original ? 'ORIGINAL COMMAND OUTPUT\n' : 'NEW FORK COMMAND OUTPUT\n';
          return {background:false,status:'completed',stdout,stderr:'',exitCode:0,
            stdoutBytes:Buffer.byteLength(stdout),stdoutRetainedBytes:Buffer.byteLength(stdout),stdoutTruncated:false,
            stderrBytes:0,stderrRetainedBytes:0,stderrTruncated:false,
            rtk:{beforeTokens:original?400:1200,afterTokens:original?100:200,command:args.command,originalCommand:args.command,durationMs:1}};
        }
      })
    });
    const recorder = new SessionRecorder(projectRoot, 'identity-source'); recorders.push(recorder);
  const run = async (rec: SessionRecorder, marker: string, code: string) => {
    rec.setRuntimeContext({runId: `${marker}-run`, turnId: `${marker}-turn`});
    await rec.recordAndFlush({type:'user_message', content:marker});
    const coordinator = new ToolExecutionCoordinator({workspaceRoot:projectRoot, config, recorder:rec, toolRegistry:registry}, new PermissionManager(config.permission), () => {}, () => ({}), new Set(['Bash']));
    const codeTool = coordinator.createCodeModeTool();
    let requests = 0;
    const model = testModel({provider:'inert-provider', modelId:'turn-local-call-ids', stream: async () => {
      const invocation = requests++;
      return (async function*() {
        yield {type:'start' as const};
        if (invocation === 0) {
          yield {type:'tool-call' as const,id:'call_0',name:'run_script',arguments:{description:marker,code}};
          yield {type:'finish' as const,reason:'tool-calls' as const};
        } else {yield {type:'text-delta' as const,text:'done'}; yield {type:'finish' as const,reason:'stop' as const};}
      })();
    }});
    const historical = replaySessionEvents((await readStoredSessionEvents(projectRoot,rec.sessionId)).events).messages;
    const completed = [];
    try {
      for await (const event of vercelAgentLoopContinue({messages:historical,tools:[codeTool]}, {model,tools:[codeTool],maxSteps:2})) {
        if(event.type === 'tool_execution_end') completed.push(event);
        if(event.type === 'error') throw new Error(event.error);
      }
    } finally {
      await coordinator.waitForIdle();
      await rec.flush();
    }
    assert.equal(requests,2); assert.equal(completed.length,1);
    assert.equal(completed[0].toolCallId,'call_0');
    assert.equal(completed[0].result.isError,false,JSON.stringify(completed[0].result));
    return completed[0].result;
  };

    await run(recorder, 'source-original', "const r = await tools.Bash({command:'git status'}); return r.stdout.length;");
    await recorder.close();
    const fork = await forkSession(projectRoot, recorder.sessionId);
    const resumed = new SessionRecorder(projectRoot, fork.sessionId); recorders.push(resumed);
    const copied = (await readStoredSessionEvents(projectRoot, fork.sessionId)).events;
    resumed.restoreToolCallSequence(Math.max(0,...copied.map(e=>'sequence' in e?e.sequence??0:0)));
    await run(resumed, 'fork-new', "const r = await tools.Bash({command:'git diff'}); return r.stdout.length;");
    await resumed.close();
    assert.deepEqual(calls,['git status','git diff']);
    const state = new DesktopStateStore(path.join(root,'desktop-state.json'));
    const project = {id:'fixture-project',path:projectRoot,name:'project',dirty:false,missing:false,pinned:false,addedAt:new Date().toISOString(),lastOpenedAt:new Date().toISOString()};
    await state.upsertProject(project);
    const service = new DesktopProjectService(state,new DesktopUserDataStore(path.join(root,'desktop')),{load:async()=>{throw new Error('Unexpected config read')}} as any);
    const stats = await service.toolOptimizationOverview('all');
    assert.equal(stats.incompleteSessions,0);
    const receipts = stats.recent.filter(e=>e.optimization.kind === 'rtk');
    assert.equal(receipts.length,2);
    const oldEntry = receipts.find(e=>e.optimization.originalCommand === 'git status')!;
    const newEntry = receipts.find(e=>e.optimization.originalCommand === 'git diff')!;
    assert.ok(oldEntry); assert.ok(newEntry);
    assert.notEqual(oldEntry.optimization.id,newEntry.optimization.id);
    assert.equal(newEntry.origin!.sessionId,fork.sessionId);
    return { service, oldEntry, newEntry, close };
  } catch(error) { await close(); throw error; }
}

test('a fork receipt with a reused tool call ID opens its own operation, not the copied ancestor', async t => {
  const { service, oldEntry, newEntry, close } = await createRtkIdentityFixture();
  t.after(close);
  for (const [entry, output] of [[newEntry, 'NEW FORK COMMAND OUTPUT'], [oldEntry, 'ORIGINAL COMMAND OUTPUT']] as const) {
    const origin = entry.origin!;
    const { events } = await service.toolOptimizationDetail(origin.projectId, origin.sessionId, origin.toolCallId);
    const results = events.filter(event => 'optimization' in event && event.optimization?.id === entry.optimization.id);
    assert.equal(results.length, 1, 'the receipt ID selects exactly one operation');
    assert.match(JSON.stringify(results[0]), new RegExp(output));
  }
});
