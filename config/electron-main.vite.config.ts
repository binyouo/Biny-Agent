import config from "./electron.vite.config";

// 端到端测试只需要主进程产物，不构建界面和预加载脚本。
export default { main: config.main };
