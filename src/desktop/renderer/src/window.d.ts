import type { WindowCaptureApi } from "../../windowCapture.js";
import type { DesktopApi } from "../../protocol.js";

declare global {
  interface Window {
    biny: DesktopApi;
    binyCapture?: WindowCaptureApi;
  }
}

export {};
