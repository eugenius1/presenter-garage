import { defineConfig } from "vite";

/** Only the tests: like core, this is never built on its own, only bundled into what uses it. */
export default defineConfig({
  // Never this computer's own Journals folder (`journals-setup.ts`).
  test: { name: "node", setupFiles: ["src/__tests__/journals-setup.ts"] },
});
