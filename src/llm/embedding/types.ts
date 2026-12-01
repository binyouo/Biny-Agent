export type EmbeddingInputType = "query" | "passage";

export const localEmbeddingModelIds = ["multilingual-e5-small", "all-MiniLM-L6-v2"] as const;
export type LocalEmbeddingModelId = typeof localEmbeddingModelIds[number];

export type EmbeddingModelRef =
  | { kind: "auto" }
  | { kind: "local"; model: LocalEmbeddingModelId }
  | { kind: "provider"; provider: string; model: string };

export const defaultLocalEmbeddingModel: LocalEmbeddingModelId = "multilingual-e5-small";
export const defaultEmbeddingModelRef: EmbeddingModelRef = { kind: "local", model: defaultLocalEmbeddingModel };

export interface EmbeddingModelDescriptor {
  ref: EmbeddingModelRef;
  fingerprint: string;
  displayName: string;
  description?: string;
  dimensions?: number;
  recommendedThreshold: number;
  source: "local" | "provider";
  providerType?: string;
  endpoint?: string;
  privacyEndpointHash?: string;
  available?: boolean;
  installed?: boolean;
  modelSizeBytes?: number;
}

export interface EmbeddingRequest {
  texts: readonly string[];
  inputType: EmbeddingInputType;
  signal?: AbortSignal;
}

export interface EmbeddingResult {
  embeddings: Float32Array[];
  dimensions: number;
  fingerprint: string;
  model: EmbeddingModelRef;
}

export interface EmbeddingModelRuntime {
  readonly descriptor: EmbeddingModelDescriptor;
  readonly fingerprint: string;
  embed(request: EmbeddingRequest): Promise<EmbeddingResult>;
}

export interface LocalEmbeddingDownloadProgress {
  model: LocalEmbeddingModelId;
  status: "checking" | "downloading" | "ready";
  progress?: number;
  loadedBytes?: number;
  totalBytes?: number;
  file?: string;
}

export interface LocalEmbeddingModelStatus {
  descriptor: EmbeddingModelDescriptor;
  installed: boolean;
}

export function embeddingModelRefKey(ref: EmbeddingModelRef): string {
  return ref.kind === "auto" ? "auto" : ref.kind === "local"
    ? `local:${ref.model}`
    : `provider:${ref.provider}:${ref.model}`;
}
