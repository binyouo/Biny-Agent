/** 进程内传递脱敏会话的内部头：`privacyFetch` 据此共享映射，`createVercelLanguageModel` 在发往上游前删除。 */
export const privacySessionHeader = "x-biny-privacy-session-id";
