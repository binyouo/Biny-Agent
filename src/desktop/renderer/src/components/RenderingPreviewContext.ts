import { createContext, type ReactNode } from "react";

export interface RenderingPreview {
  id: string;
  title: string;
  source: string;
  language: string;
  filename: string;
  renderPreview(): ReactNode;
}

export const RenderingPreviewContext = createContext<((preview: RenderingPreview) => void) | undefined>(undefined);
