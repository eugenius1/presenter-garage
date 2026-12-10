import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

/**
 * Only the tests: ui is never built on its own. The web app bundles what it
 * imports from here, and the review page is built into one file by
 * `vite.page.ts`, through the MCP server's own build.
 */
export default defineConfig({
  plugins: [react()],
  test: {
    name: "ui",
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}"],
    setupFiles: ["src/__tests__/setup.ts"],
  },
});
