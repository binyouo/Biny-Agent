import { native } from "./native.js";

type Options = Record<string, unknown>;

/** 归属窗口由界面决定，两种参数形式都只取最后一个。 */
export const dialog = {
  showMessageBox: async (...args: unknown[]): Promise<{ response: number }> => await native.call("dialog.message", args.at(-1) as Options),
  showSaveDialog: async (...args: unknown[]): Promise<{ canceled: boolean; filePath: string }> => await native.call("dialog.save", args.at(-1) as Options)
};
