/** 指向别的仓库或临时配置的变量，来自外层的 Git 进程（例如从钩子或 rebase 里启动），不能带进来。 */
const inheritedRepositoryVariables = [
  "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_CEILING_DIRECTORIES", "GIT_COMMON_DIR", "GIT_CONFIG", "GIT_CONFIG_COUNT", "GIT_CONFIG_PARAMETERS",
  "GIT_DIR", "GIT_GRAFT_FILE", "GIT_IMPLICIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_NAMESPACE", "GIT_NO_REPLACE_OBJECTS", "GIT_OBJECT_DIRECTORY",
  "GIT_PREFIX", "GIT_QUARANTINE_PATH", "GIT_REPLACE_REF_BASE", "GIT_SHALLOW_FILE", "GIT_WORK_TREE"
] as const;

/** 和用户自己运行 Git 时一致：凭据助手、换行规则和 LFS 常写在系统配置里，跳过它会把没动过的文件认成改过。 */
export function gitUserEnvironment(): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = { ...process.env, GIT_PAGER: "cat", GIT_TERMINAL_PROMPT: "0" };
  for (const key of inheritedRepositoryVariables) delete environment[key];
  return environment;
}
