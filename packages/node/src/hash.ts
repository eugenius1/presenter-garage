import { createHash } from "node:crypto";

/** A file's bytes as SHA-256, in hex: how a file read is told from the same file changed since. */
export function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}
