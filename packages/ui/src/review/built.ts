/**
 * The review page, built into one HTML file with its script and style
 * inside it: what the MCP server serves and writes as `review.html`.
 *
 * This module is a stand-in. The plugin in `packages/ui/vite.page.ts`
 * replaces it with the built page wherever it is bundled or tested, as
 * `packages/mcp/vite.config.ts` does; imported any other way it throws,
 * rather than serve an empty page.
 *
 * Every `<script>` and `<style>` in it carries `PAGE_NONCE` as its nonce,
 * for the server to put its own in.
 */
export { PAGE_NONCE } from "./nonce";

const page: string = (() => {
  throw new Error("The review page is built only through packages/ui/vite.page.ts.");
})();
export default page;
