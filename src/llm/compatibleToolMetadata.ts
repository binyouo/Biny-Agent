import { wrapLanguageModel } from "ai";
import type { LanguageModelV4, LanguageModelV4Prompt } from "@ai-sdk/provider";

export function withCompatibleToolMetadata(model: LanguageModelV4): LanguageModelV4 {
  return wrapLanguageModel({
    model,
    middleware: {
      specificationVersion: "v4",
      transformParams: ({ params }) => Promise.resolve({ ...params, prompt: projectCompatibleToolMetadata(params.prompt) })
    }
  });
}

export function projectCompatibleToolMetadata(prompt: LanguageModelV4Prompt): LanguageModelV4Prompt {
  let changed = false;
  const projected = prompt.map((message) => {
    if (message.role !== "assistant") return message;
    let messageChanged = false;
    const content = message.content.map((part) => {
      if (part.type !== "tool-call" || !part.providerOptions) return part;
      const options = part.providerOptions;
      if (options.google && Object.hasOwn(options.google, "thoughtSignature")) return part;
      const signatures = new Set(Object.values(options)
        .map((metadata) => metadata.thoughtSignature)
        .filter((value): value is string => typeof value === "string" && value.length > 0));
      if (signatures.size !== 1) return part;
      const [thoughtSignature] = signatures;
      if (thoughtSignature === undefined) return part;
      changed = messageChanged = true;
      return { ...part, providerOptions: { ...options, google: { ...options.google, thoughtSignature } } };
    });
    return messageChanged ? { ...message, content } : message;
  });
  return changed ? projected : prompt;
}
