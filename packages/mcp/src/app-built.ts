/**
 * The web app, built into one HTML file with its script and style inside
 * it: what the MCP server serves at `/a/<token>/` (`app-server.ts`).
 *
 * This module is a stand-in. `packages/mcp/vite.config.ts` replaces it with
 * the built app wherever the server is bundled or tested, through
 * `singleFilePage()` in `packages/ui/vite.page.ts`; imported any other way
 * it throws, rather than serve an empty page.
 *
 * Every `<script>` and `<style>` in it carries `PAGE_NONCE` as its nonce,
 * for the server to put its own in.
 */
export { PAGE_NONCE } from "@presenter-garage/ui/review/built";

const page: string = (() => {
  throw new Error("The served app is built only through packages/mcp/vite.config.ts.");
})();
export default page;
