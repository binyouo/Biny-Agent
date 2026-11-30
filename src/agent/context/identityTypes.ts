export const identityDocumentKinds = ["user"] as const;
export type IdentityDocumentKind = (typeof identityDocumentKinds)[number];

export interface IdentityDocument {
  kind: IdentityDocumentKind;
  content: string;
  revision: number;
  updatedAt: string;
  contentHash: string;
}
