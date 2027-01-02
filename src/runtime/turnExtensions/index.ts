import type { TurnExtension, TurnExtensionHost } from "../../agent/turnExtension.js";
import { CompanionExtension } from "./companion.js";
import { ConversationRoleExtension } from "./conversationRole.js";
import { RecipeExtension } from "./recipes.js";

/** Biny 自带的回合扩展。 */
export function createTurnExtensions(host: TurnExtensionHost): TurnExtension[] {
  return [new CompanionExtension(host), new ConversationRoleExtension(host), new RecipeExtension(host)];
}
