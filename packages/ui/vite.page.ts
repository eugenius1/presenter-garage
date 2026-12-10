import { fileURLToPath } from "node:url";
import { build, type Plugin, type Rollup } from "vite";
import react from "@vitejs/plugin-react";
import { PAGE_NONCE } from "./src/review/nonce.ts";

/**
 * The review page built into one HTML file, its script and style inside it,
 * for the MCP server to serve and to write into a review folder as
 * `review.html`, which opens from the disk with no server and can be sent
 * to someone.
 *
 * `reviewPage()` is a plugin for the server's own build and tests
 * (`packages/mcp/vite.config.ts`): it builds the page and puts it in place
 * of `src/review/built.ts`, so the server's bundle stays one file carrying
 * the page as a string, and the suite serves the page as shipped.
 */

const ROOT = fileURLToPath(new URL("./src/review/", import.meta.url));
const STAND_IN = fileURLToPath(new URL("./src/review/built.ts", import.meta.url));
const NONCE_MODULE = fileURLToPath(new URL("./src/review/nonce.ts", import.meta.url));

/**
 * Inline the entry's script and stylesheet into the HTML, and give every
 * script and style the nonce placeholder. Anything else left in the bundle
 * -- a split chunk, an asset -- fails the build: the page must be one file.
 */
function singleFile(): Plugin {
  return {
    name: "presenter-garage:single-file",
    enforce: "post",
    generateBundle(_, bundle) {
      const html = bundle["index.html"];
      if (html?.type !== "asset") throw new Error("single-file: no index.html was built");
      let page = String(html.source);
      // Nothing inlined may close the element it sits in.
      const closeSafe = (code: string, tag: string) => code.replace(new RegExp(`</(${tag})`, "gi"), "<\\/$1");
      const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      // The page's own tags, before anything is inlined, so no `<script` inside the code is touched.
      page = page.replace(/<(script|style)\b/g, `<$1 nonce="${PAGE_NONCE}"`);
      for (const [name, item] of Object.entries(bundle)) {
        if (name === "index.html") continue;
        if (item.type === "chunk" && item.isEntry) {
          const tag = new RegExp(`<script nonce="${PAGE_NONCE}" type="module" crossorigin src="[^"]*${literal(name)}"></script>\\s*`);
          if (!tag.test(page)) throw new Error(`single-file: no script tag for ${name}`);
          page = page.replace(tag, "");
          // At the end of the body: the snapshot's data goes at its start, before any code that could hold `<body>`.
          const at = page.lastIndexOf("</body>");
          page = `${page.slice(0, at)}<script nonce="${PAGE_NONCE}" type="module">${closeSafe(item.code, "script")}</script>\n${page.slice(at)}`;
        } else if (item.type === "asset" && name.endsWith(".css")) {
          const tag = new RegExp(`<link rel="stylesheet" crossorigin href="[^"]*${literal(name)}">`);
          if (!tag.test(page)) throw new Error(`single-file: no stylesheet link for ${name}`);
          page = page.replace(tag, () => `<style nonce="${PAGE_NONCE}">${closeSafe(String((item as Rollup.OutputAsset).source), "style")}</style>`);
        } else {
          throw new Error(`single-file: ${name} would be a second file`);
        }
        delete bundle[name];
      }
      html.source = page;
    },
  };
}

/**
 * Build the page whose `index.html` is in `root` into one file, answering
 * its HTML. Its own Vite config is not read: the page gets React and the
 * build settings below, and nothing in its `public` folder, which would be
 * a second file.
 */
export async function buildSingleFile(root: string): Promise<string> {
  const output = (await build({
    configFile: false,
    root,
    publicDir: false,
    logLevel: "warn",
    plugins: [react(), singleFile()],
    // React's development build otherwise, wherever NODE_ENV is set to something else, as the suite sets it.
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    build: {
      write: false,
      target: "es2022",
      cssCodeSplit: false,
      assetsInlineLimit: Number.MAX_SAFE_INTEGER,
      modulePreload: false,
      rolldownOptions: { output: { codeSplitting: false } },
    },
  })) as Rollup.RollupOutput | Rollup.RollupOutput[];
  const [result] = Array.isArray(output) ? output : [output];
  const html = result.output.find((item) => item.fileName === "index.html");
  if (html?.type !== "asset") throw new Error(`${root} was not built.`);
  return String(html.source);
}

/**
 * Put the page built from `root` in place of the module `standIn`, built
 * once for the whole run: the module answers the HTML, and `PAGE_NONCE`,
 * the placeholder each script and style carries for the server's nonce.
 */
export function singleFilePage(name: string, standIn: string, root: string): Plugin {
  let page: Promise<string> | undefined;
  // Vite gives the load hook ids with forward slashes, Windows included.
  const wanted = standIn.replace(/\\/g, "/");
  return {
    name: `presenter-garage:${name}`,
    async load(id) {
      if (id.split("?")[0] !== wanted) return;
      const html = await (page ??= buildSingleFile(root));
      return `export { PAGE_NONCE } from ${JSON.stringify(NONCE_MODULE)};\nexport default ${JSON.stringify(html)};\n`;
    },
  };
}

/** The review page in place of `src/review/built.ts`. */
export const reviewPage = (): Plugin => singleFilePage("review-page", STAND_IN, ROOT);
