#if DEBUG
import SwiftUI

/// The model sheet with no pairing (BINY_DEV_SCREEN=models): a fixed list
/// of models, the sheet open over an empty page.
/// BINY_DEV_MODELS_EFFORT=1: on the thinking-level page.
/// BINY_DEV_MODELS_MANY=1: three dozen more, so the list outgrows the sheet.
struct DevModelsSurface: View {
    @AppEnvironment private var app
    @State private var open = false

    var body: some View {
        Theme.Personal.page.ignoresSafeArea()
            .sheet(isPresented: $open) { ModelPickerView() }
            .onAppear {
                var m: [JSONValue] = [
                    ["providerId": "anthropic", "providerName": "Anthropic", "id": "claude-opus-5-5", "name": "Claude Opus 5.5",
                     "capabilities": ["reasoning": true, "vision": true, "reasoningLevels": ["low", "medium", "high", "xhigh", "max"], "serviceTiers": ["default", "priority"]]],
                    ["providerId": "anthropic", "providerName": "Anthropic", "id": "claude-sonnet-5-5", "name": "Claude Sonnet 5.5",
                     "capabilities": ["reasoning": true, "vision": true]],
                    ["providerId": "anthropic", "providerName": "Anthropic", "id": "claude-haiku-5-5", "name": "Claude Haiku 5.5",
                     "capabilities": ["vision": true]],
                    ["providerId": "openai", "providerName": "OpenAI", "id": "gpt-5.5", "name": "GPT-5.5",
                     "capabilities": ["reasoning": true, "vision": true]],
                    ["providerId": "openai", "providerName": "OpenAI", "id": "gpt-5.5-mini", "name": "GPT-5.5 mini",
                     "capabilities": ["reasoning": true]],
                    ["providerId": "google", "providerName": "Google", "id": "gemini-3-pro", "name": "Gemini 3 Pro",
                     "capabilities": ["reasoning": true, "vision": true]],
                ]
                if ProcessInfo.processInfo.environment["BINY_DEV_MODELS_MANY"] == "1" {
                    for p in ["Grok", "Z.AI", "Moonshot", "DeepSeek"] {
                        for i in 1...9 {
                            m.append(["providerId": .string(p.lowercased()), "providerName": .string(p), "id": .string("\(p.lowercased())-\(i)"), "name": .string("\(p) \(i)")])
                        }
                    }
                }
                // BINY_DEV_MODELS_ROUTER=1: a router (Magpie) listing one
                // model from several sources, and two of one name (X: @iamforu_).
                if ProcessInfo.processInfo.environment["BINY_DEV_MODELS_ROUTER"] == "1" {
                    for (id, name) in [("openai/gpt-5.5", "GPT-5.5 · OpenAI"), ("openrouter/gpt-5.5", "GPT-5.5 · OpenRouter"),
                                       ("deepseek/deepseek-v4-flash", "DeepSeek V4 Flash · DeepSeek"),
                                       ("siliconflow/deepseek-v4-flash", "DeepSeek V4 Flash · SiliconFlow (Pro, long context)"),
                                       ("moonshot/kimi-k2.6", "Kimi K2.6"), ("openrouter/kimi-k2.6", "Kimi K2.6")] {
                        m.append(["providerId": "magpie", "providerName": "Magpie", "id": .string(id), "name": .string(name)])
                    }
                }
                app.devSeedModels(m.compactMap(ModelInfo.init), selected: "anthropic:claude-opus-5-5", effort: "medium")
                open = true
            }
    }
}
#endif
