import { commandStreamFields } from "../../agent/commandStreamFields.js";
import { projectShellStreams } from "../../agent/shellOutputProjection.js";
import { encodeHostFrame, runtimeHostMaxFrameBytes, type HostEventFrame } from "./protocol.js";

export function projectBashEventFrameForTransport(frame: HostEventFrame): HostEventFrame {
  const event = frame.update.event;
  if (!event || (event.type !== "tool.completed" && event.type !== "tool.failed") || event.tool !== "Bash") return frame;
  const result = event.result;
  if (typeof result !== "object" || result === null || Array.isArray(result)) return frame;
  const record = result as Record<string, unknown>;
  if (record.background === true || typeof record.stdout !== "string" || typeof record.stderr !== "string") return frame;
  if (Buffer.byteLength(encodeHostFrame(frame), "utf8") <= runtimeHostMaxFrameBytes) return frame;

  const streams = projectShellStreams(record.stdout, record.stderr);
  if (streams.stdout.omittedBytes === 0 && streams.stderr.omittedBytes === 0) return frame;
  const projected: HostEventFrame = {
    ...frame,
    update: {
      ...frame.update,
      event: {
        ...event,
        result: {
          ...record,
          ...commandStreamFields("stdout", record, streams.stdout),
          ...commandStreamFields("stderr", record, streams.stderr),
          transportProjection: "shell_excerpt"
        }
      }
    }
  };
  return Buffer.byteLength(encodeHostFrame(projected), "utf8") <= runtimeHostMaxFrameBytes ? projected : frame;
}
