import type { ReviewConnection } from "./ReviewView";

/** Why a request failed, in the server's own words: they are written for the person. */
export const failure = async (response: Response) => new Error(await response.text());

/** The server that served the page, at `base`: the review's own path, holding its token. */
export function fetchConnection(base: string): ReviewConnection {
  return {
    async saveChoices(body, keepalive) {
      const response = await fetch(`${base}choices`, { method: "PUT", headers: { "Content-Type": "application/json" }, body, keepalive });
      if (!response.ok) throw await failure(response);
    },
    async saveSnapshot() {
      const response = await fetch(`${base}snapshot`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      if (!response.ok) throw await failure(response);
      return ((await response.json()) as { file: string }).file;
    },
  };
}
