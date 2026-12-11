import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import type { ReviewSnapshot } from "@presenter-garage/core/lib/review-data";
import { detectLanguage } from "@presenter-garage/core/i18n/core";
import { I18nProvider } from "../i18n";
import { applyTheme, watchSystemTheme } from "../theme";
import { ReviewPage } from "./page";
import "../styles.css";

// No switcher here: the page follows the system, and keeps following it.
applyTheme("system");
watchSystemTheme(() => applyTheme("system"));

/** Inside `review.html`, the snapshot, with every `<` escaped so nothing in it closes the element it sits in. */
const embedded = document.getElementById("data");
const snapshot = embedded ? (JSON.parse(embedded.textContent ?? "") as ReviewSnapshot) : undefined;

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {/* The browser's language, as the web app starts in; nothing to switch, and nothing stored. */}
    <I18nProvider lang={detectLanguage()}>
      <ReviewPage base={location.pathname.replace(/\/?$/, "/")} snapshot={snapshot} />
    </I18nProvider>
  </StrictMode>
);
