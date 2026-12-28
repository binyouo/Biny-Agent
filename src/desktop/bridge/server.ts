import type { Readable, Writable } from "node:stream";
import { BridgeFrameDecoder } from "./framing.js";
import { bridgeFailure, BridgeOperationError, BridgeService } from "./BridgeService.js";
import type { BridgeEnvironment } from "./isolation.js";
import { BridgeOutbox } from "./outbox.js";
import { receiveNative } from "./electron/native.js";
import { bridgeOperations, bridgeRequestSchema } from "./protocol.js";
import { BridgeWindowPort } from "./windowPort.js";

const maxInFlight = 256;
const shutdownTimeoutMs = 5_000;

interface BridgeOptions {
  environment: BridgeEnvironment;
  hostEntry: string;
  input: Readable;
  output: Writable;
}

/** 运行到界面关闭输入流或请求退出。界面崩溃时管道随之关闭，适配器不会残留。 */
export async function runBridge({ environment, hostEntry, input, output }: BridgeOptions): Promise<void> {
  let stop!: () => void;
  let exitCode = 0;
  const failStop = (): void => { exitCode = 1; stop(); };
  const stopped = new Promise<void>((resolve) => { stop = resolve; });
  const outbox = new BridgeOutbox({
    write: (frame) => output.write(frame),
    onDrain: (listener) => { output.on("drain", listener); }
  }, { onError: (error) => { console.error("[bridge]", bridgeFailure(error).message); } });
  output.on("error", failStop);
  const window = new BridgeWindowPort((message) => outbox.send(message));
  let start!: (service: BridgeService) => void;
  const ready = new Promise<BridgeService>((resolve) => { start = resolve; });
  const decoder = new BridgeFrameDecoder();
  let inFlight = 0;

  const respond = (id: number, body: Record<string, unknown>): void => {
    const message = { type: "response", id, ...body };
    try {
      outbox.send(message);
    } catch {
      outbox.send({ type: "response", id, error: { code: "failed", message: "结果过大，无法显示。" } });
    }
  };
  const dispatch = async (message: unknown): Promise<void> => {
    const request = bridgeRequestSchema.safeParse(message);
    if (!request.success) { console.error("[bridge] 忽略格式错误的请求。"); return; }
    const { id, op, params } = request.data;
    inFlight += 1;
    try {
      if (inFlight > maxInFlight) throw new BridgeOperationError("overloaded", "等待中的操作过多，请稍后再试。");
      // 服务创建过程中就会向界面提出请求，这两种消息不能等它。
      if (op === "window.reply") { const reply = bridgeOperations[op].parse(params); window.settle(reply.id, reply.result, reply.error); respond(id, { result: {} }); return; }
      if (op === "native.event") { const event = bridgeOperations[op].parse(params); receiveNative(event.name, event.payload); respond(id, { result: {} }); return; }
      respond(id, { result: await (await ready).handle(op, params) ?? {} });
    } catch (error) {
      respond(id, { error: bridgeFailure(error) });
    } finally {
      inFlight -= 1;
    }
  };

  input.on("data", (chunk: Buffer) => {
    try {
      for (const message of decoder.push(chunk)) void dispatch(message);
    } catch (error) {
      // 分帧一旦错位就无法恢复边界，结束进程让界面重启适配器。
      console.error("[bridge]", bridgeFailure(error).message);
      failStop();
    }
  });
  input.on("end", stop);
  input.on("error", failStop);
  const service = await BridgeService.create(environment, outbox, hostEntry, stop, window);
  start(service);
  console.info(`[startup] 服务已就绪，用时 ${String(Math.round(performance.now()))} ms`);
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.once(signal, stop);

  await stopped;
  input.pause();
  const timeout = setTimeout(() => process.exit(exitCode), shutdownTimeoutMs);
  await service.close().catch((error: unknown) => { console.error("[bridge]", bridgeFailure(error).message); });
  outbox.close();
  await new Promise<void>((resolve) => { output.end(() => resolve()); output.once("error", () => resolve()); });
  clearTimeout(timeout);
  process.exit(exitCode);
}
