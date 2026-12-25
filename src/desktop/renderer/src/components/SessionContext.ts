import { createContext } from "react";

/** 正在显示的会话。独立工作树的会话有自己的目录，文件引用要按它核对。 */
export const SessionContext = createContext<string | undefined>(undefined);
