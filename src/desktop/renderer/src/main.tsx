import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ThreadBriefProvider } from "./threadBrief/ThreadBriefProvider.js";
import { App } from "./App.js";
import "./styles/layers.css";
import "katex/dist/katex.min.css";

document.documentElement.dataset.platform = navigator.userAgent.includes("Mac OS") ? "darwin" : "other";

const root = document.getElementById("root");
if (!root) throw new Error("Biny renderer root is missing.");

createRoot(root).render(
  <StrictMode>
    <ThreadBriefProvider><App /></ThreadBriefProvider>
  </StrictMode>
);
