import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import type { ReviewSnapshot } from "@presenter-garage/core/lib/review-data";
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
    <I18nProvider lang="en">
      <ReviewPage base={location.pathname.replace(/\/?$/, "/")} snapshot={snapshot} />
    </I18nProvider>
  </StrictMode>
);
