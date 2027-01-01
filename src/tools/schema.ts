export type JsonSchema =
  | JsonObjectSchema
  | JsonStringSchema
  | JsonNumberSchema
  | JsonBooleanSchema
  | JsonArraySchema
  | JsonAnyOfSchema;

export interface JsonAnyOfSchema {
  anyOf: JsonSchema[];
  description?: string;
}

export interface JsonObjectSchema {
  type: "object";
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean;
  description?: string;
  anyOf?: JsonSchema[];
}

export interface JsonStringSchema {
  type: "string";
  description?: string;
  minLength?: number;
  maxLength?: number;
  enum?: string[];
  const?: string;
}

export interface JsonNumberSchema {
  type: "number" | "integer";
  description?: string;
  minimum?: number;
  maximum?: number;
}

export interface JsonBooleanSchema {
  type: "boolean";
  description?: string;
}

export interface JsonArraySchema {
  type: "array";
  description?: string;
  items?: JsonSchema;
  minItems?: number;
  maxItems?: number;
}

export interface JsonSchemaValidationResult {
  ok: boolean;
  errors: string[];
}

export function normalizeToolParameters(toolName: string, parameters: JsonSchema): JsonObjectSchema {
  if (typeof parameters !== "object" || parameters === null || Array.isArray(parameters) || !("type" in parameters) || parameters.type !== "object") {
    throw new Error(`Tool ${toolName} has invalid JSON Schema at parameters.type: expected object.`);
  }
  return normalizeSchemaNode(parameters, toolName, "parameters", new WeakSet<object>()) as JsonObjectSchema;
}

export function openAiCompatibleToolParameters(toolName: string, parameters: JsonSchema): JsonObjectSchema {
  return omitEmptyRequired(normalizeToolParameters(toolName, parameters)) as JsonObjectSchema;
}

function normalizeSchemaNode(value: unknown, toolName: string, path: string, ancestors: WeakSet<object>): unknown {
  if (typeof value !== "object" || value === null) return value;
  if (ancestors.has(value)) throw new Error(`Tool ${toolName} has a cyclic JSON Schema at ${path}.`);

  ancestors.add(value);
  try {
    const source = value as Record<string, unknown>;
    const normalized: Record<string, unknown> = { ...source };
    if (source.type === "object") {
      const required = source.required;
      if (required !== undefined && (!Array.isArray(required) || required.some((item) => typeof item !== "string"))) {
        throw new Error(`Tool ${toolName} has invalid JSON Schema at ${path}.required: expected string[].`);
      }
      normalized.required = required === undefined ? [] : [...required];
    }
    if (typeof source.properties === "object" && source.properties !== null && !Array.isArray(source.properties)) {
      normalized.properties = Object.fromEntries(Object.entries(source.properties)
        .map(([key, schema]) => [key, normalizeSchemaNode(schema, toolName, `${path}.properties.${key}`, ancestors)]));
    }
    if (source.items !== undefined) {
      normalized.items = normalizeSchemaNode(source.items, toolName, `${path}.items`, ancestors);
    }
    for (const key of ["anyOf", "oneOf", "allOf"] as const) {
      const alternatives = source[key];
      if (Array.isArray(alternatives)) {
        normalized[key] = alternatives.map((schema, index) => normalizeSchemaNode(schema, toolName, `${path}.${key}[${String(index)}]`, ancestors));
      }
    }
    return normalized;
  } finally {
    ancestors.delete(value);
  }
}

function omitEmptyRequired(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => omitEmptyRequired(item));
  if (typeof value !== "object" || value === null) return value;
  const source = value as Record<string, unknown>;
  return Object.fromEntries(Object.entries(source)
    .filter(([key, child]) => key !== "required" || !Array.isArray(child) || child.length > 0)
    .map(([key, child]) => [key, omitEmptyRequired(child)]));
}

export function validateJsonSchema(schema: JsonSchema, value: unknown, path = "arguments"): JsonSchemaValidationResult {
  const errors: string[] = [];
  validateValue(schema, value, path, errors);
  return { ok: errors.length === 0, errors };
}

/** 参数错误说明：除了指出哪里不对，也给出可用的参数名，让模型下一次就能改对。 */
export function toolArgumentsError(toolName: string, schema: JsonSchema, value: unknown, errors: readonly string[]): string {
  const message = `Invalid tool arguments for ${toolName}: ${errors.join("; ")}`;
  const hints: string[] = [];
  const branches = "anyOf" in schema ? schema.anyOf ?? [] : [];
  if (branches.length) {
    const closest = branches.map(branch => validateJsonSchema(branch, value).errors)
      .reduce((best, candidate) => candidate.length < best.length ? candidate : best);
    if (closest.length) hints.push(`Closest accepted form: ${closest.join("; ")}.`);
  }
  const names = "type" in schema && schema.type === "object" ? Object.keys(schema.properties ?? {}) : [];
  if (names.length && errors.some(error => error.endsWith(" is not allowed") || error.endsWith(" is required"))) {
    const shown = names.slice(0, maxListedParameters);
    hints.push(`Accepted parameters: ${shown.join(", ")}${names.length > shown.length ? ", ..." : ""}.`);
  }
  return hints.length ? `${message}. ${hints.join(" ")}` : message;
}

const maxListedParameters = 30;

function validateValue(schema: JsonSchema, value: unknown, path: string, errors: string[]): void {
  if ("anyOf" in schema && schema.anyOf !== undefined) {
    const matched = schema.anyOf.some(branch => {
      const branchErrors: string[] = [];
      validateValue(branch, value, path, branchErrors);
      return branchErrors.length === 0;
    });
    if (!matched) errors.push(`${path} must match one of the allowed types`);
  }
  if (!("type" in schema)) return;
  switch (schema.type) {
    case "object":
      validateObject(schema, value, path, errors);
      return;
    case "string":
      validateString(schema, value, path, errors);
      return;
    case "number":
    case "integer":
      validateNumber(schema, value, path, errors);
      return;
    case "boolean":
      if (typeof value !== "boolean") errors.push(`${path} must be a boolean`);
      return;
    case "array":
      validateArray(schema, value, path, errors);
      return;
  }
}

function validateObject(schema: JsonObjectSchema, value: unknown, path: string, errors: string[]): void {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    errors.push(`${path} must be an object`);
    return;
  }

  const record = value as Record<string, unknown>;
  const properties = schema.properties ?? {};
  for (const key of schema.required ?? []) {
    if (!Object.hasOwn(record, key)) errors.push(`${path}.${key} is required`);
  }

  for (const [key, field] of Object.entries(record)) {
    const propertySchema = Object.hasOwn(properties, key) ? properties[key] : undefined;
    if (!propertySchema) {
      if (schema.additionalProperties === false) errors.push(`${path}.${key} is not allowed`);
      continue;
    }
    validateValue(propertySchema, field, `${path}.${key}`, errors);
  }
}

function validateString(schema: JsonStringSchema, value: unknown, path: string, errors: string[]): void {
  if (typeof value !== "string") {
    errors.push(`${path} must be a string`);
    return;
  }
  if (schema.minLength !== undefined && value.length < schema.minLength) {
    errors.push(`${path} must contain at least ${String(schema.minLength)} character(s)`);
  }
  if (schema.maxLength !== undefined && value.length > schema.maxLength) {
    errors.push(`${path} must contain at most ${String(schema.maxLength)} character(s)`);
  }
  if (schema.enum !== undefined && !schema.enum.includes(value)) {
    errors.push(`${path} must be one of: ${schema.enum.join(", ")}`);
  }
  if (schema.const !== undefined && value !== schema.const) errors.push(`${path} must be ${schema.const}`);
}

function validateNumber(schema: JsonNumberSchema, value: unknown, path: string, errors: string[]): void {
  if (typeof value !== "number" || Number.isNaN(value)) {
    errors.push(`${path} must be a ${schema.type}`);
    return;
  }
  if (schema.type === "integer" && !Number.isInteger(value)) errors.push(`${path} must be an integer`);
  if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${path} must be >= ${String(schema.minimum)}`);
  if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${path} must be <= ${String(schema.maximum)}`);
}

function validateArray(schema: JsonArraySchema, value: unknown, path: string, errors: string[]): void {
  if (!Array.isArray(value)) {
    errors.push(`${path} must be an array`);
    return;
  }
  if (schema.minItems !== undefined && value.length < schema.minItems) {
    errors.push(`${path} must contain at least ${String(schema.minItems)} item(s)`);
  }
  if (schema.maxItems !== undefined && value.length > schema.maxItems) {
    errors.push(`${path} must contain at most ${String(schema.maxItems)} item(s)`);
  }
  if (!schema.items) return;
  value.forEach((item, index) => validateValue(schema.items as JsonSchema, item, `${path}[${String(index)}]`, errors));
}
