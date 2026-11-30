export function providerBrandType(alias: string): string {
  const value = alias.trim().toLowerCase();
  if (!value) return "";
  if (value.includes("anthropic") || value.includes("claude")) return "anthropic";
  if (value.includes("deepseek")) return "deepseek";
  if (value.includes("gemini") || value.includes("google")) return "gemini";
  if (value.includes("kimi") || value.includes("moonshot")) return "moonshot";
  if (value.includes("ollama")) return "ollama";
  if (value.includes("qwen") || value.includes("tongyi") || value.includes("dashscope")) return "qwen";
  if (value.includes("zai") || value.includes("zhipu") || value.includes("glm")) return "zai";
  if (value.includes("openrouter")) return "openrouter";
  if (value.includes("openai") || value.includes("chatgpt") || value.includes("codex")) return "openai";
  return "";
}
