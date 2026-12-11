import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { I18nProvider } from "./i18n";
import "@presenter-garage/ui/styles.css";
import { installServedBridge } from "@presenter-garage/core/lib/served";

// Served by the MCP server, the page reads its workspace over HTTP, as the
// desktop app's does over IPC; before the first render, so every tool finds it.
installServedBridge();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <I18nProvider>
      <App />
    </I18nProvider>
  </StrictMode>
);
