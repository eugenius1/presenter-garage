import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { LibraryError } from "@presenter-garage/node/library";

/**
 * What the MCP server's pages share: a server listening on 127.0.0.1 only,
 * started when the first page is opened, that answers nothing but a request
 * naming it by that address.
 *
 * Each page is reached at a path holding a random token. With the `Host`
 * check, that keeps other websites open in the same browser from reading a
 * page or posting to the port: a page elsewhere cannot guess the token, and
 * a DNS name rebound to 127.0.0.1 arrives with its own name in `Host`. What
 * a page sends must also be JSON, which a cross-site form cannot send
 * without a preflight this server never answers. None of it is meant to
 * stop the model, which is handed the URL: see
 * docs/design/guard3-review-file.md and docs/design/mcp-served-app.md.
 */

const SECURITY = {
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "no-store",
  // The token is in the path: no page this one links to may learn it.
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
};

export type Send = (status: number, body: string | Uint8Array, type?: string, headers?: Record<string, string>) => void;

export interface Request {
  request: http.IncomingMessage;
  send: Send;
  /** The path's segments after its first `/`. */
  segments: string[];
  /** Whether it came from a page this server served, as JSON; answered with the refusal when not. */
  fromPage(): boolean;
}

export interface Loopback {
  /** The URL's start, `http://127.0.0.1:<port>`, once it is listening. */
  origin(): Promise<string>;
  close(): Promise<void>;
}

/** A new random token, for a page's path. */
export const newToken = () => randomBytes(24).toString("base64url");

/** Serve `html`, a page built by `singleFilePage()`, its scripts and styles let in by a nonce of their own. */
export function servePage(send: Send, page: (nonce: string) => string, { evalScripts = false } = {}): void {
  const nonce = randomBytes(16).toString("base64");
  const script = `script-src 'nonce-${nonce}'${evalScripts ? " 'unsafe-eval'" : ""}`;
  send(200, page(nonce), "text/html; charset=utf-8", {
    "Content-Security-Policy": `default-src 'none'; ${script}; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  });
}

/** Read a JSON body of at most `max` bytes; undefined once refused, the refusal sent. */
export async function readJson(request: http.IncomingMessage, send: Send, max: number): Promise<{ value: unknown } | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > max) {
      send(413, "Too much was sent.");
      return undefined;
    }
    chunks.push(chunk as Buffer);
  }
  try {
    return { value: JSON.parse(Buffer.concat(chunks).toString("utf8")) };
  } catch {
    send(400, "What was sent is not JSON.");
    return undefined;
  }
}

/**
 * A loopback server answering each request with `handle`, once its `Host`
 * names it. A `LibraryError` thrown from `handle` is a refusal, sent as 409
 * (Conflict) for the person to read; anything else says only `failed`.
 */
export function loopback(handle: (request: Request) => Promise<void>, failed: string): Loopback {
  let listening: Promise<number> | undefined;
  let server: http.Server | undefined;

  const answer = async (request: http.IncomingMessage, response: http.ServerResponse, port: number) => {
    const send: Send = (status, body, type = "text/plain; charset=utf-8", headers = {}) => {
      response.writeHead(status, { ...SECURITY, "Content-Type": type, ...headers });
      response.end(body);
    };
    const origin = `127.0.0.1:${port}`;
    // Another name for this address -- a DNS name rebound to it -- is another site, whatever it resolves to.
    if (request.headers.host !== origin) return send(403, "This page is served to 127.0.0.1 only.");
    const fromPage = () => {
      const sentFrom = request.headers.origin;
      if (sentFrom !== undefined && sentFrom !== `http://${origin}`) {
        send(403, "Taken only from the page this server served.");
        return false;
      }
      if (!request.headers["content-type"]?.startsWith("application/json")) {
        send(415, "Sent only as JSON.");
        return false;
      }
      return true;
    };
    const segments = (request.url ?? "").split("?")[0].split("/").slice(1);
    await handle({ request, send, segments, fromPage });
  };

  const start = () =>
    (listening ??= new Promise<number>((resolve, reject) => {
      server = http.createServer((request, response) => {
        const port = (server!.address() as AddressInfo).port;
        answer(request, response, port).catch((e) => {
          if (response.headersSent) return response.destroy();
          // A refusal is the person's to read; anything else says only that it failed.
          response.writeHead(e instanceof LibraryError ? 409 : 500, { ...SECURITY, "Content-Type": "text/plain; charset=utf-8" });
          response.end(e instanceof LibraryError ? e.message : failed);
        });
      });
      server.on("error", reject);
      // Loopback only: nothing on the network can reach it, and Windows asks no firewall question for it.
      server.listen(0, "127.0.0.1", () => resolve((server!.address() as AddressInfo).port));
      // The MCP server's stdio keeps the process alive; a page alone must not.
      server.unref();
    }));

  return {
    origin: async () => `http://127.0.0.1:${await start()}`,
    async close() {
      if (!server) return;
      const closing = new Promise<void>((resolve) => server!.close(() => resolve()));
      server.closeAllConnections();
      await closing;
    },
  };
}

/**
 * Open a URL in the system's browser; false when it could not be started.
 * Only ever one of this server's own pages: a review (`/r/`) or the app (`/a/`).
 */
export function openInBrowser(url: string): Promise<boolean> {
  if (!/^http:\/\/127\.0\.0\.1:\d+\/[ra]\/[\w-]+\/$/.test(url)) return Promise.resolve(false);
  const [command, args] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? // `start` is cmd's own; its first quoted argument is a window title. The URL holds no character cmd treats specially.
          ["cmd", ["/c", "start", "", url]]
        : ["xdg-open", [url]];
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: "ignore", detached: true, windowsHide: true });
    child.once("error", () => resolve(false));
    child.once("spawn", () => {
      child.unref();
      resolve(true);
    });
  });
}
