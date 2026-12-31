import { appshotsIpc } from "../../computer/appshotsProtocol.js";
import { computerIpc } from "../../computer/protocol.js";
import { desktopIpc } from "../protocol.js";

// 这两组原版接口独立于 desktopIpc，沿用原通道和参数。事件不能作为请求调用。
export const bridgeDesktopIpc = {
  ...desktopIpc,
  remotePairingQRCode: "mygo:remote:pairing-qr",
  personalPresence: "mygo:personal:presence", personalPresenceSeen: "mygo:personal:presence-seen",
  projectMain: "mygo:project:main", projectMainCreate: "mygo:project:main-create",
  projectMainUpdate: "mygo:project:main-update", projectMainRemove: "mygo:project:main-remove",
  projectWork: "mygo:project:work", projectWorkOverview: "mygo:project:work-overview",
  projectWorkMessage: "mygo:project:work-message", projectWorkAct: "mygo:project:work-act",
  projectPreferences: "mygo:project:preferences", projectPreferencesSave: "mygo:project:preferences-save",
  computerStatus: computerIpc.status, computerEnable: computerIpc.enable, computerControl: computerIpc.control,
  computerPreview: computerIpc.preview, computerLogging: computerIpc.logging, computerStrict: computerIpc.strict,
  computerApprove: computerIpc.approve, computerRevoke: computerIpc.revoke, computerDiagnostics: computerIpc.diagnostics,
  computerTest: computerIpc.test, computerAccessibility: computerIpc.accessibility,
  appshotsState: appshotsIpc.state, appshotsSettings: appshotsIpc.settings, appshotsPrewarm: appshotsIpc.prewarm,
  appshotsCapture: appshotsIpc.capture, appshotsAttach: appshotsIpc.attach,
  browserScreenshot: "desktop:browser:screenshot",
  browserLiveShow: "mygo:browser:live-show", browserLiveNext: "mygo:browser:live-next", browserLiveInput: "mygo:browser:live-input"
} as const;
export type NativeNotification = "computerNavigate" | "appshotsEvent" | "remoteClientWindow" | "personalPresenceChanged";
