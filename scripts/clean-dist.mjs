import { rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const distPath = fileURLToPath(new URL("../dist", import.meta.url));
// Finder 等程序可能在删除期间往目录里写入 .DS_Store，稍等后重试；次数用尽仍会报错退出。
await rm(distPath, { force: true, recursive: true, maxRetries: 5, retryDelay: 100 });
