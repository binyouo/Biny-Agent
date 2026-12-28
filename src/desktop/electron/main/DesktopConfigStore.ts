import type { CredentialStore } from "../../../config/credentials.js";
import { FileConfigStore } from "../../../config/store.js";
import { DesktopSafeStorageCredentialStore } from "./DesktopSafeStorageCredentialStore.js";

export class DesktopConfigStore extends FileConfigStore {
  override readonly supportsDetachedRuntimeHost: boolean;

  constructor(root: string, credentials: CredentialStore = DesktopSafeStorageCredentialStore.open(root)) {
    super(root, { globalDir: root, credentialStore: credentials });
    this.supportsDetachedRuntimeHost = credentials instanceof DesktopSafeStorageCredentialStore;
  }
}
