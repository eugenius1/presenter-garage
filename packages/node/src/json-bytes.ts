/**
 * JSON with bytes in it. A database's document id, and a style a restyle
 * carries, are bytes, which JSON has no word for: a plan kept in a review
 * folder, and a journal kept in a backup folder, write them as
 * `{ $bytes: <base64> }` and read them back as bytes.
 */

/**
 * Read from the holder rather than as handed in: a `Buffer`, which
 * protobuf.js encodes into under Node, has said itself as `{ type, data }` by
 * then, which nothing reads back as bytes.
 */
export function bytesReplacer(this: Record<string, unknown>, key: string, value: unknown): unknown {
  const raw = this[key];
  return raw instanceof Uint8Array ? { $bytes: Buffer.from(raw).toString("base64") } : value;
}

export const bytesReviver = (_key: string, value: unknown) => {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const bytes = (value as { $bytes?: unknown }).$bytes;
    if (typeof bytes === "string" && Object.keys(value).length === 1) return new Uint8Array(Buffer.from(bytes, "base64"));
  }
  return value;
};
