import { once } from "node:events";
import { connect, Socket } from "node:net";
import type { Readable, Writable } from "node:stream";

export interface BridgeChannel { input: Readable; output: Writable }

/**
 * 界面进程用环境变量说明协议帧走哪条通道，标准输出留给日志。读取后立即清掉，后面启动的子进程不会继承。
 * macOS 用标准输入和专用 fd。Windows 不能传递额外的 fd，Electron 主进程的标准输入也总是空的，两个方向共用一条命名管道。
 */
export function takeBridgeChannel(env: NodeJS.ProcessEnv = process.env): () => Promise<BridgeChannel> {
  const { BINY_BRIDGE_FD: raw, BINY_BRIDGE_PIPE: pipe } = env;
  delete env.BINY_BRIDGE_FD;
  delete env.BINY_BRIDGE_PIPE;
  if (pipe) return async () => {
    const socket = connect(pipe);
    await once(socket, "connect");
    return { input: socket, output: socket };
  };
  const fd = raw ? Number.parseInt(raw, 10) : 1;
  if (!Number.isInteger(fd) || fd < 1) throw new Error(`无效的 BINY_BRIDGE_FD：${String(raw)}`);
  return async () => ({ input: process.stdin, output: new Socket({ fd, readable: false, writable: true }) });
}
