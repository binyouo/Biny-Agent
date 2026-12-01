import type { JsonObjectSchema } from "./schema.js";

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: JsonObjectSchema;
}
